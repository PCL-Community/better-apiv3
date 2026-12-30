use super::*;
use crate::{
    dsse,
    publication::wire::*,
    signer::{
        ledger::Ledger,
        origin::Origin,
        poll::{self, Device, Poller, Remote},
        verify::Scope,
    },
};
use std::os::unix::fs::PermissionsExt;
use tokio::net::TcpListener;

impl Lab {
    pub(super) async fn public_server(&self) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        let app = crate::router(
            crate::AppState::new(self.worker.db.clone(), (*self.worker.config).clone(), None)
                .unwrap(),
        );
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });

        url
    }

    pub(super) async fn signer(&self, a: &Approval, base: &str, n: usize) -> Poller {
        let key_id = keyset(&self.signing)[n].keyid.clone();
        let data = self.get(&format!("signer-scope/{}", a.channel_id)).await;
        let file = self._root.path().join(format!("scope-{key_id}.json"));
        std::fs::write(&file, serde_json::to_vec(&data).unwrap()).unwrap();
        let scope: Scope = crate::signer::device::yaml(&file).unwrap();
        scope.validate().unwrap();
        assert_eq!(scope.delivery, a.snapshot.delivery);
        assert_eq!(scope.source, a.snapshot.source);
        assert_eq!(scope.policy, a.snapshot.policy);

        let path = self._root.path().join(format!("ledger-{key_id}.db"));
        std::fs::set_permissions(self._root.path(), std::fs::Permissions::from_mode(0o700))
            .unwrap();
        let ledger = Ledger::open(&path, &key_id, &scope.series(), !path.exists()).unwrap();
        let client = poll::client().unwrap();
        let remote = Remote {
            client: client.clone(),
            base_url: base.into(),
            token: self.signer_tokens[n].clone().into(),
        };

        Poller {
            remote,
            origin: Origin::fixture(client, &self.git.api),
            scope,
            ledger,
            key_id,
            device: Device::Test(self.signing[n].clone()),
            now: Utc::now,
            min_interval_hours: 6,
        }
    }

    pub(super) async fn assert_state(&self, id: Uuid, expected: &str) {
        let row = self
            .worker
            .db
            .get()
            .await
            .unwrap()
            .query_one(
                "SELECT state, error_code FROM release_plans WHERE id = $1",
                &[&id],
            )
            .await
            .unwrap();

        assert_eq!(
            row.get::<_, &str>(0),
            expected,
            "{:?}",
            row.get::<_, Option<String>>(1)
        );
    }

    pub(super) async fn ready_to_sign(&self, version: &str, run: i64, content: &[u8]) -> Approval {
        let a = self.publish(version).await;
        assert_eq!(self.tick().await, "release");

        self.put(&a, run, exe(content), content, 204).await;
        self.server.lock().unwrap().complete(run, true);
        assert_eq!(self.tick().await, "release");
        self.assert_state(a.id, "preparing").await;
        assert_eq!(self.tick().await, "publication");
        self.assert_state(a.id, "signing").await;

        a
    }
}

#[tokio::test]
#[ignore = "PostgreSQL and GitHub fixture"]
async fn direct_activation_independent_signers_and_lost_receipt() {
    let lab = Lab::new("stable", policy(false)).await;
    let server = lab.public_server().await;
    let content = b"MZ release build";
    let a = lab.ready_to_sign("2.15.2", 1001, content).await;

    let mut first = lab.signer(&a, &server, 0).await;
    let mut second = lab.signer(&a, &server, 1).await;
    let task = first.remote.task().await.unwrap().unwrap();
    let checked = first.scope.check(&task, Utc::now()).unwrap();

    let prefix = format!("{server}/v3/test/desktop");
    let head = format!("{prefix}/channels/stable/head");
    let index = format!("{prefix}/indexes/{}.json", checked.head.index.sha256);
    let file = format!("{prefix}/objects/{}/Desktop.exe", sha(content));
    let client = reqwest::Client::new();

    for url in [&head, &index, &file] {
        assert_eq!(client.get(url).send().await.unwrap().status(), 404, "{url}")
    }

    let mut changed = task.clone();
    changed.authorization.files[0].metadata = STANDARD.encode(b"{}");
    assert!(first.sign(&changed).await.is_err());

    let mut changed = task.clone();
    changed.authorization.device = Some(STANDARD.encode(device().public_key_to_der().unwrap()));
    assert!(first.sign(&changed).await.is_err());

    let original = lab.server.lock().unwrap().runs[&1001].clone();

    lab.server.lock().unwrap().runs.get_mut(&1001).unwrap()["run_started_at"] =
        json!(Utc::now() + chrono::TimeDelta::hours(2));
    assert!(first.sign(&task).await.is_err());

    lab.server.lock().unwrap().runs.insert(1001, original);

    let bytes = first.sign(&task).await.unwrap();
    first.ledger.submit(task.id).unwrap();

    first
        .remote
        .send(task.id, &task.digest, &bytes)
        .await
        .unwrap();

    drop(first);

    let mut first = lab.signer(&a, &server, 0).await;
    assert!(first.once().await.unwrap());
    assert!(first.ledger.pending().unwrap().is_empty());

    first
        .remote
        .send(task.id, &task.digest, &bytes)
        .await
        .unwrap();

    assert!(
        first
            .remote
            .send(task.id, &task.digest, b"wrong")
            .await
            .is_err()
    );

    lab.tick().await;
    lab.assert_state(a.id, "signing").await;
    assert_eq!(client.get(&head).send().await.unwrap().status(), 404);
    assert!(second.once().await.unwrap());

    lab.tick().await;
    lab.assert_state(a.id, "activating").await;
    assert_eq!(client.get(&index).send().await.unwrap().status(), 404);

    lab.tick().await;
    lab.assert_state(a.id, "published").await;

    let response = client.get(&head).send().await.unwrap();
    assert_eq!(response.status(), 200);

    let env: dsse::Envelope = response.json().await.unwrap();
    let verified = Head::verify(&env, &first.scope.authority).unwrap();
    assert_eq!(verified, checked.head);
    assert_eq!(verified.sequence, 1);

    let raw = client
        .get(&index)
        .send()
        .await
        .unwrap()
        .bytes()
        .await
        .unwrap();
    let i = Index::parse(&raw, &verified).unwrap();
    assert_eq!(i.version, "2.15.2");
    assert_eq!(i.targets[0].sha256, sha(content));

    let res = client.get(&file).send().await.unwrap();
    assert_eq!(res.status(), 200);
    assert_eq!(res.bytes().await.unwrap().as_ref(), content);

    let res = client
        .get(&file)
        .header("range", "bytes=3-9")
        .send()
        .await
        .unwrap();

    assert_eq!(res.status(), 206);
    assert_eq!(res.bytes().await.unwrap().as_ref(), b"release");

    assert_eq!(
        client
            .get(&file)
            .header("range", "bytes=100-")
            .send()
            .await
            .unwrap()
            .status(),
        416
    );

    assert_eq!(
        client.head(&file).send().await.unwrap().content_length(),
        Some(0)
    );
    assert!(!second.once().await.unwrap());
}

#[tokio::test]
#[ignore = "PostgreSQL and GitHub fixture"]
async fn rollback_retry_renew_pause_keep_current_until_both_signatures() {
    let lab = Lab::new("stable", policy(false)).await;
    let server = lab.public_server().await;
    let a = lab.ready_to_sign("2.15.2", 1001, b"MZ original").await;

    let mut s1 = lab.signer(&a, &server, 0).await;
    let mut s2 = lab.signer(&a, &server, 1).await;

    let db = lab.worker.db.get().await.unwrap();

    for (step, name) in ["publish", "renew", "pause", "pause"]
        .into_iter()
        .enumerate()
    {
        let id = if name == "publish" {
            a.id
        } else {
            let id = if name == "pause"
                && db
                    .query_one("SELECT NOT paused FROM channel_maintenance", &[])
                    .await
                    .unwrap()
                    .get::<_, bool>(0)
            {
                let rev = lab.detail(&a).await["revision"].clone();

                let result = lab
                    .post(
                        &format!("plans/{}", a.id),
                        json!({
                            "edit": {
                                "id": a.id,
                                "action": "pause",
                                "revision": rev,
                            },
                        }),
                        200,
                    )
                    .await;

                serde_json::from_value(result["id"].clone()).unwrap()
            } else {
                db.execute(
                    "UPDATE channel_maintenance
                     SET renewal_at = clock_timestamp() - interval '1 minute'",
                    &[],
                )
                .await
                .unwrap();

                let cfg = &lab.worker.config.worker;

                assert_eq!(
                    crate::publication::maintenance::due(&lab.worker.db, cfg)
                        .await
                        .unwrap(),
                    1
                );

                assert_eq!(
                    crate::publication::maintenance::due(&lab.worker.db, cfg)
                        .await
                        .unwrap(),
                    0
                );

                db.query_one(
                    "SELECT id FROM release_plans WHERE state = 'preparing'",
                    &[],
                )
                .await
                .unwrap()
                .get(0)
            };

            lab.tick().await;
            lab.assert_state(id, "signing").await;

            id
        };

        let before = db
            .query_opt("SELECT envelope FROM channel_heads", &[])
            .await
            .unwrap()
            .map(|r| r.get::<_, Vec<u8>>(0));

        if step == 1 || step == 3 {
            let task = s1.remote.task().await.unwrap().unwrap();

            assert!(
                s1.sign(&task)
                    .await
                    .unwrap_err()
                    .to_string()
                    .contains("renewal window")
            );

            s1.now = || Utc::now() + chrono::TimeDelta::hours(36);
            s2.now = s1.now;
        } else {
            s1.now = Utc::now;
            s2.now = Utc::now;
        }

        assert!(s1.once().await.unwrap());

        lab.tick().await;

        assert_eq!(
            db.query_opt("SELECT envelope FROM channel_heads", &[])
                .await
                .unwrap()
                .map(|r| r.get::<_, Vec<u8>>(0)),
            before
        );

        assert!(s2.once().await.unwrap());

        lab.tick().await;
        lab.assert_state(id, "activating").await;

        if name == "renew" {
            db.batch_execute(
                "ALTER TABLE channel_maintenance
                 ADD CONSTRAINT forced_rollback CHECK (false) NOT VALID",
            )
            .await
            .unwrap();

            lab.tick().await;
            lab.assert_state(id, "activating").await;

            assert_eq!(
                db.query_one("SELECT envelope FROM channel_heads", &[])
                    .await
                    .unwrap()
                    .get::<_, Vec<u8>>(0),
                before.unwrap()
            );

            db.batch_execute("ALTER TABLE channel_maintenance DROP CONSTRAINT forced_rollback")
                .await
                .unwrap();
        }

        lab.tick().await;
        lab.assert_state(id, "published").await;

        let current = crate::publication::round::previous(&**db, lab.channel)
            .await
            .unwrap()
            .unwrap();
        let (h, i) = current.verify(&s1.scope.roots, lab.channel).unwrap();
        assert_eq!(h.operation, name);
        assert_eq!(h.release_id, a.id);
        assert_eq!(i.version_code, 525);
    }

    assert_eq!(lab.server.lock().unwrap().inputs.len(), 1);

    assert_eq!(
        db.query_one("SELECT count(*) FROM signed_heads", &[])
            .await
            .unwrap()
            .get::<_, i64>(0),
        4
    );

    assert_eq!(
        db.query_one("SELECT count(*) FROM release_indexes", &[])
            .await
            .unwrap()
            .get::<_, i64>(0),
        1
    );
}

#[tokio::test]
#[ignore = "PostgreSQL and GitHub fixture"]
async fn github_recovers_draft_asset_and_publication_receipts() {
    let mut config = policy(false);
    config["github"] = json!(true);
    config["followUps"] = json!({"after.yml": {}});

    let lab = Lab::new("stable", config).await;
    let server = lab.public_server().await;
    let a = lab.publish("2.15.2").await;
    lab.tick().await;

    let data = b"MZ test release";
    let mut meta = exe(data);
    meta["publish"] = json!(true);
    lab.put(&a, 1001, meta, data, 204).await;

    {
        let mut gh = lab.server.lock().unwrap();
        gh.complete(1001, true);

        gh.disconnect = vec![
            "POST /releases".into(),
            "POST /releases/1/assets".into(),
            "PATCH /releases/1".into(),
        ];
    }

    lab.tick().await;
    lab.tick().await;
    lab.assert_state(a.id, "distributing").await;

    let mut s1 = lab.signer(&a, &server, 0).await;
    let mut s2 = lab.signer(&a, &server, 1).await;
    assert!(s1.once().await.unwrap());

    lab.tick().await;
    assert!(lab.server.lock().unwrap().releases.is_empty());
    assert!(s2.once().await.unwrap());

    for name in [
        "distributing",
        "distributing",
        "releasing",
        "releasing",
        "signing",
    ] {
        lab.tick().await;
        lab.assert_state(a.id, name).await;
    }

    let row = lab
        .worker
        .db
        .get()
        .await
        .unwrap()
        .query_one(
            "SELECT github_published_at IS NOT NULL, published_at IS NULL,
                    (SELECT count(*) FROM channel_heads)
             FROM release_descriptions
             WHERE id = $1",
            &[&a.id],
        )
        .await
        .unwrap();

    assert!(row.get::<_, bool>(0) && row.get::<_, bool>(1));
    assert_eq!(row.get::<_, i64>(2), 0);

    {
        let gh = lab.server.lock().unwrap();
        assert_eq!(gh.releases.len(), 1);

        let item = &gh.releases[&1];
        assert_eq!(item["draft"], false);
        assert_eq!(item["assets"].as_array().unwrap().len(), 1);
        assert_eq!(
            item["body"],
            format!("## Details\n\n<!-- apiv3-{} -->", a.id)
        );
        assert!(gh.disconnect.is_empty());
        assert_eq!(gh.tags["v2.15.2"], a.commit);
    }

    assert!(s1.once().await.unwrap());
    assert!(s2.once().await.unwrap());

    lab.tick().await;
    lab.tick().await;
    lab.assert_state(a.id, "published").await;

    lab.server.lock().unwrap().lose_dispatch = true;
    assert_eq!(lab.tick().await, "follow_up");

    lab.tick().await;

    lab.server.lock().unwrap().complete(1002, false);
    lab.tick().await;
    let detail = lab.detail(&a).await;
    assert_eq!(detail["followUps"][0]["state"], "failed");

    lab.post(
        &format!("plans/{}", a.id),
        json!({
            "edit": {
                "id": a.id,
                "action": "retry-follow-ups",
                "revision": detail["revision"],
            },
        }),
        200,
    )
    .await;

    lab.tick().await;

    lab.server.lock().unwrap().complete(1003, true);
    lab.tick().await;
    assert_eq!(lab.detail(&a).await["followUps"][0]["state"], "succeeded");
    assert_eq!(lab.server.lock().unwrap().releases.len(), 1);
    assert_eq!(lab.server.lock().unwrap().inputs.len(), 3);
}

#[tokio::test]
#[ignore = "PostgreSQL and bsdiff"]
async fn verified_windows_deltas_from_last_release() {
    let lab = Lab::new("stable", policy(false)).await;
    let server = lab.public_server().await;
    let mut fixtures = vec![];
    let mut content = b"MZ".repeat(128 * 1024);

    for n in 0..2 {
        content[n + 8192] = 90 + n as u8;
        fixtures.push(content.clone());
        let version = format!("2.15.{}", 2 + n);
        let a = lab.ready_to_sign(&version, 1001 + n as i64, &content).await;

        for i in 0..2 {
            assert!(lab.signer(&a, &server, i).await.once().await.unwrap())
        }

        lab.tick().await;
        lab.tick().await;
        lab.assert_state(a.id, "published").await;
    }

    let db = lab.worker.db.get().await.unwrap();
    let current = crate::publication::round::previous(&**db, lab.channel)
        .await
        .unwrap()
        .unwrap();
    let (_, idx) = current
        .verify(&current.delegation.pins(), lab.channel)
        .unwrap();
    let patch = &idx.targets[0].patches[0];
    let bytes = reqwest::get(patch.urls[0].replace("https://updates.example.org", &server))
        .await
        .unwrap()
        .bytes()
        .await
        .unwrap();

    assert_eq!(sha(&bytes), patch.sha256);

    let tmp = tempfile::tempdir().unwrap();
    std::fs::write(tmp.path().join("old"), &fixtures[0]).unwrap();
    std::fs::write(tmp.path().join("patch"), bytes).unwrap();

    assert!(
        std::process::Command::new("bspatch")
            .args(["old", "updated", "patch"])
            .current_dir(tmp.path())
            .status()
            .unwrap()
            .success()
    );

    assert_eq!(
        std::fs::read(tmp.path().join("updated")).unwrap(),
        fixtures[1]
    );
}
