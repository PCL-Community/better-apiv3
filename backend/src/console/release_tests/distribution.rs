use super::*;
use crate::{
    publication::pgp,
    signer::distribution::{Distributor, Signing},
    signer::{
        card::Card,
        ledger::Ledger,
        origin::Origin,
        packages::{self, PackageDevice},
        poll::{self, Device, Remote},
        verify::Scope,
    },
};
use std::collections::BTreeMap;
use tokio::sync::{Mutex, Semaphore};

pub(super) struct Distribution {
    pub tokens: BTreeMap<String, String>,
    pub archive: PKey<Private>,
    pub feeds: [PKey<Private>; 2],
    pub cards: BTreeMap<String, Card>,
}

impl Drop for Distribution {
    fn drop(&mut self) {
        for card in self.cards.values() {
            let _ = std::process::Command::new("gpgconf")
                .env("GNUPGHOME", &card.home)
                .args(["--kill", "gpg-agent"])
                .status();
        }
    }
}

impl Distribution {
    pub async fn setup(lab: &Lab, policy: &Value) -> Self {
        let mut d = Self {
            tokens: Default::default(),
            archive: PKey::generate_ed25519().unwrap(),
            feeds: keys(),
            cards: Default::default(),
        };

        let repo = json!({
            "enabled": true,
            "packageNames": ["sample-desktop"],
            "label": "Lab",
            "component": "main",
            "validHours": 48,
            "keepSnapshots": 3,
            "retainDays": 7,
        });
        let mut settings = json!({});
        let mut records = vec![];

        if policy["sparkle"] == true {
            settings["sparkle"] = json!({
                "enabled": true,
                "title": "Desktop",
                "language": "en-US",
                "link": "https://example.org",
                "description": "Desktop updates",
                "bundleIdentifier": "org.example.desktop",
                "criticalUpdate": false,
                "mirrors": false,
                "inlineNotes": false,
            });

            for key in keyset(&d.feeds) {
                records.push(("sparkle", key.algorithm.name(), key.spki_base64));
            }

            records.push((
                "archive",
                "ed25519",
                STANDARD.encode(d.archive.raw_public_key().unwrap()),
            ));
        }

        for kind in ["apt", "rpm", "rpm-package"] {
            let format = if kind == "rpm-package" { "rpm" } else { kind };

            if !policy["repositories"]
                .as_array()
                .unwrap()
                .iter()
                .any(|r| r == format)
            {
                continue;
            }

            settings[format] = repo.clone();
            let home = lab._root.path().join(kind);
            std::fs::create_dir(&home).unwrap();
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&home, std::fs::Permissions::from_mode(0o700)).unwrap();

            pgp::run(pgp::gpg(&home).args([
                "--pinentry-mode",
                "loopback",
                "--passphrase",
                "",
                "--quick-gen-key",
                "Local fixture <test@example.invalid>",
                "rsa4096",
                "sign",
                "1d",
            ]))
            .await
            .unwrap();

            let out = pgp::run(pgp::gpg(&home).args(["-a", "--export"]))
                .await
                .unwrap();
            let material = String::from_utf8(out.stdout).unwrap();
            let key = pgp::public(&material).await.unwrap();

            d.cards.insert(
                kind.into(),
                Card {
                    home,
                    fingerprint: key.fingerprint,
                    test: true,
                },
            );

            records.push((kind, "openpgp", material));
        }

        lab.post(
            "distribution",
            json!({
                "edit": {
                    "kind": "settings",
                    "revision": 0,
                    "settings": settings,
                },
            }),
            200,
        )
        .await;

        for (i, (usage, algorithm, material)) in records.into_iter().enumerate() {
            let token = sha(Uuid::new_v4().as_bytes());

            lab.post(
                "distribution",
                json!({
                    "edit": {
                        "kind": "key",
                        "revision": i + 1,
                        "key": {
                            "usage": usage,
                            "algorithm": algorithm,
                            "material": material,
                            "tokenDigest": sha(&token),
                        },
                    },
                }),
                200,
            )
            .await;

            d.tokens.insert(format!("{usage}:{algorithm}"), token);
        }

        let all = lab.get("distribution").await;
        assert_eq!(all["keys"].as_array().unwrap().len(), d.tokens.len());

        d
    }

    pub fn remote(&self, base: &str, usage: &str, algorithm: &str) -> Remote {
        Remote {
            client: poll::client().unwrap(),
            base_url: base.into(),
            token: self.tokens[&format!("{usage}:{algorithm}")].clone().into(),
        }
    }
}

impl Lab {
    async fn distributors(&self, a: &Approval, base: &str) -> Vec<Distributor> {
        let d = self.distribution.as_ref().unwrap();
        let scope: Scope =
            serde_json::from_value(self.get(&format!("signer-scope/{}", a.channel_id)).await)
                .unwrap();
        let mut list = vec![];

        for key in &a.snapshot.delivery.keys {
            let signing = match key.usage.as_str() {
                "sparkle" => Signing::Feed(Device::Test(
                    d.feeds[usize::from(key.algorithm.starts_with("rsa"))].clone(),
                )),
                "apt" | "rpm" => Signing::Repository(d.cards[&key.usage].clone()),
                _ => continue,
            };

            let path = self._root.path().join(format!("{}.db", key.key_id));
            let ledger = Ledger::open(&path, &key.key_id, "distribution", !path.exists()).unwrap();
            let origin = Origin::fixture(poll::client().unwrap(), &self.git.api);

            list.push(Distributor {
                signing,
                origin,
                ledger,
                key_id: key.key_id.clone(),
                scopes: vec![scope.clone()],
                remote: d.remote(base, &key.usage, &key.algorithm),
            });
        }

        list
    }

    pub(super) async fn package_server(&self, a: &Approval, base: &str) -> Router {
        let d = self.distribution.as_ref().unwrap();
        let mut identities = vec![];

        for key in &a.snapshot.delivery.keys {
            let device = match key.usage.as_str() {
                "archive" => PackageDevice::Archive(Device::Test(d.archive.clone())),
                "rpm-package" => PackageDevice::Rpm(d.cards["rpm-package"].clone()),
                _ => continue,
            };

            let remote = d.remote(base, &key.usage, &key.algorithm);
            let path = self._root.path().join(format!("{}.db", key.usage));

            std::fs::set_permissions(
                self._root.path(),
                std::os::unix::fs::PermissionsExt::from_mode(0o700),
            )
            .unwrap();

            let ledger = Ledger::open(&path, &key.key_id, "package", !path.exists()).unwrap();

            identities.push(packages::Identity {
                key_id: key.key_id.clone(),
                device,
                ledger: Mutex::new(ledger),
                remote,
            });
        }

        let scope: Scope =
            serde_json::from_value(self.get(&format!("signer-scope/{}", a.channel_id)).await)
                .unwrap();

        let app = packages::Server {
            scopes: vec![scope],
            origin: Origin::fixture(poll::client().unwrap(), &self.git.api),
            identities,
            slots: Semaphore::new(2),
        };

        app.routes()
    }
}

impl Lab {
    async fn activate(&self, id: Uuid, a: &Approval, base: &str, op: &str) {
        let mut first = self.signer(a, base, 0).await;
        let mut second = self.signer(a, base, 1).await;
        let mut signers = self.distributors(a, base).await;
        assert_eq!(signers.len(), 4);

        let prefix = format!("{base}/v3/test/desktop");
        let client = reqwest::Client::new();

        let read = || async {
            let mut observed = vec![];

            for path in [
                "deb/dists/stable/InRelease",
                "rpm/stable/x86_64/repodata/repomd.xml",
                "sparkle/stable/appcast.xml?arch=arm64",
                "channels/stable/head",
            ] {
                let path = path.replace("stable", &a.channel);
                let res = client.get(format!("{prefix}/{path}")).send().await.unwrap();

                if res.status() == 200 {
                    observed.push(sha(res.bytes().await.unwrap()))
                } else {
                    assert!(res.status().is_client_error());
                }
            }

            observed
        };

        let before = read().await;
        self.tick().await;
        self.assert_state(id, "distributing").await;

        if op == "publish" {
            if a.scheduled() && a.commit.starts_with("111111") {
                let task = first.remote.task().await.unwrap().unwrap();

                assert!(
                    first
                        .sign(&task)
                        .await
                        .unwrap_err()
                        .to_string()
                        .contains("too close")
                );

                first.min_interval_hours = 0;
                second.min_interval_hours = 0;
            }

            assert!(first.once().await.unwrap());
            assert!(second.once().await.unwrap());
        }

        self.tick().await;
        self.assert_state(id, "distributing").await;

        for (i, signer) in signers.iter_mut().enumerate() {
            if i == 3 {
                self.tick().await;
                self.assert_state(id, "distributing").await;
                assert_eq!(read().await, before);

                let mut wrong = signer.remote.task().await.unwrap().unwrap();
                wrong.body = STANDARD.encode(b"Other documents");
                wrong.digest = sha(b"Other documents");
                assert!(signer.sign(&wrong).await.is_err());
            }

            assert!(signer.once().await.unwrap());

            while signer.once().await.unwrap() {}
        }

        self.tick().await;
        self.assert_state(id, "releasing").await;

        self.tick().await;
        self.assert_state(id, "signing").await;

        if op == "renew" {
            first.now = || chrono::Utc::now() + chrono::TimeDelta::hours(36);
            second.now = first.now;
        }

        assert!(first.once().await.unwrap());
        assert!(second.once().await.unwrap());

        self.tick().await;
        self.assert_state(id, "activating").await;
        assert_eq!(read().await, before);

        self.tick().await;
        self.assert_state(id, "published").await;

        let current = read().await;
        assert_eq!(current.len(), 4);
        assert_ne!(before, current);
    }
}

#[tokio::test]
#[ignore = "PostgreSQL, Node.js, RPM, GPG and DEB tools"]
async fn signed_packages() {
    full_publication(false).await;
}

#[tokio::test]
#[ignore = "run node backend/interop/mirrors.mjs with package tools"]
async fn mirror_transfers_release() {
    full_publication(true).await;
}

async fn full_publication(required: bool) {
    let mut config = policy(false);
    config["sparkle"] = json!(true);
    config["github"] = json!(true);
    config["mirrors"] = json!(required);
    config["targets"] = matrix();
    config["repositories"] = json!(["apt", "rpm"]);

    let lab = Lab::new("stable", config).await;

    if required {
        let port = std::env::var("APIV3_TEST_SFTP").unwrap();
        let web = std::env::var("APIV3_TEST_HTTPS").unwrap();

        let settings = json!({
            "name": "Mandatory",
            "group": "global",
            "mode": "sftp",
            "required": true,
            "priority": 1,
            "enabled": true,
            "publicUrl": format!("https://mirror-fixture.test:{web}/sftp"),
            "endpoint": format!("sftp://mirror-fixture.test:{port}/sftp"),
            "hostKey": std::env::var("APIV3_TEST_FINGERPRINT").unwrap(),
            "username": "fixture",
            "password": std::env::var("APIV3_TEST_MIRROR_PASSWORD").unwrap(),
        });

        lab.post(
            "mirrors",
            json!({
                "edit": {
                    "kind": "save",
                    "id": Uuid::new_v4(),
                    "settings": settings,
                    "revision": 0,
                },
            }),
            200,
        )
        .await;
    }

    let base = lab.public_server().await;

    let db = lab.worker.db.get().await.unwrap();
    let mut old = None;

    for (version, run) in [("2.15.2", 1001), ("2.15.3", 1002)] {
        if run == 1002 {
            lab.server.lock().unwrap().head = "0123456789abffffffffffffffffffffffffffff".into()
        }

        let a = lab.publish(version).await;
        lab.tick().await;
        let service = lab.package_server(&a, &base).await;
        lab.actions(&a, run, service, false).await;

        lab.server.lock().unwrap().complete(run, true);
        lab.tick().await;

        if required {
            lab.assert_state(a.id, "mirroring").await;

            let q = "SELECT count(*)
                     FROM mirror_files f
                     JOIN jobs j ON j.id = f.job_id
                     WHERE j.state = 'queued'";
            let count: i64 = db.query_one(q, &[]).await.unwrap().get(0);

            let reused: i64 = db
                .query_one(
                    "SELECT count(DISTINCT f.object_id)
                     FROM mirror_files f
                     JOIN build_files b ON b.object_id = f.object_id
                     WHERE b.plan_id = $1 AND f.available_until > clock_timestamp()",
                    &[&a.id],
                )
                .await
                .unwrap()
                .get(0);

            assert!(
                count > 0 && count + reused >= 6,
                "{count} new and {reused} already verified"
            );

            if run == 1002 {
                assert!(reused > 0, "No identical files reused");
            }

            db.execute(
                "UPDATE jobs
                 SET available_at = CASE
                     WHEN kind = 'mirror' THEN now() + interval '1 hour'
                     ELSE now()
                 END
                 WHERE state IN ('queued', 'retrying')",
                &[],
            )
            .await
            .unwrap();

            let l = jobs::claim(&lab.worker.db, &lab.worker.config.worker, lab.worker.id)
                .await
                .unwrap();
            let lease = l.unwrap();
            assert_eq!(lease.kind, "release");

            lab.worker.execute(lease).await.unwrap();

            assert!(
                db.query_opt("SELECT FROM signing_rounds WHERE plan_id = $1", &[&a.id])
                    .await
                    .unwrap()
                    .is_none()
            );

            lab.assert_state(a.id, "mirroring").await;

            db.execute(
                "UPDATE jobs
                 SET available_at = CASE
                     WHEN kind = 'mirror' THEN now()
                     ELSE now() + interval '1 hour'
                 END
                 WHERE state IN ('queued', 'retrying')",
                &[],
            )
            .await
            .unwrap();

            for _ in 0..count {
                let lease = jobs::claim(&lab.worker.db, &lab.worker.config.worker, lab.worker.id)
                    .await
                    .unwrap()
                    .unwrap();
                assert_eq!(lease.kind, "mirror");

                lab.worker.execute(lease).await.unwrap();
            }

            let failures = db
                .query(
                    "SELECT id, state, error_code
                     FROM jobs
                     WHERE kind = 'mirror' AND state <> 'succeeded'",
                    &[],
                )
                .await
                .unwrap();

            assert!(failures.is_empty(), "{} failed transfers", failures.len());

            lab.tick().await;
        }

        lab.assert_state(a.id, "preparing").await;

        assert_eq!(
            db.query_one(
                "SELECT count(*) FROM package_receipts WHERE plan_id = $1",
                &[&a.id]
            )
            .await
            .unwrap()
            .get::<_, i64>(0),
            4
        );

        lab.activate(a.id, &a, &base, "publish").await;

        if required {
            let current = crate::publication::round::previous(&**db, lab.channel)
                .await
                .unwrap()
                .unwrap();
            let (_, ix) = current
                .verify(&current.delegation.pins(), lab.channel)
                .unwrap();
            assert_eq!(ix.targets.len(), 6);

            assert!(
                ix.targets
                    .iter()
                    .all(|t| t.mirrors.len() == 1 && t.mirrors[0].ends_with(&t.sha256))
            );
        }

        let client = reqwest::Client::new();

        let prefix = format!("{base}/v3/test/desktop");
        let path = "deb/dists/stable/main/binary-amd64";

        let list = client
            .get(format!("{prefix}/{path}/Packages"))
            .send()
            .await
            .unwrap()
            .error_for_status()
            .unwrap()
            .text()
            .await
            .unwrap();

        assert!(list.contains(&format!("Version: {version}-1")));

        if let Some(first) = &old {
            assert!(list.contains("Version: 2.15.2-1"));

            let old = client
                .get(format!("{prefix}/{path}/by-hash/SHA256/{}", sha(first)))
                .send()
                .await
                .unwrap()
                .text()
                .await
                .unwrap();

            assert_eq!(&old, first);
        }

        old = Some(list);

        if std::env::var_os("APIV3_TEST_APT").is_some() {
            let key = sha(a.snapshot.delivery.keyring("apt").unwrap().1);

            assert!(
                tokio::process::Command::new("bash")
                    .args(["interop/packages/install.sh", &prefix, version, &key])
                    .status()
                    .await
                    .unwrap()
                    .success()
            );
        }

        if run == 1002 {
            db.execute(
                "UPDATE channel_maintenance SET renewal_at = now() - interval '1 minute'",
                &[],
            )
            .await
            .unwrap();

            assert_eq!(
                crate::publication::maintenance::due(&lab.worker.db, &lab.worker.config.worker)
                    .await
                    .unwrap(),
                1
            );

            let renewal = db
                .query_one(
                    "SELECT id FROM release_plans WHERE state = 'preparing'",
                    &[],
                )
                .await
                .unwrap()
                .get(0);

            lab.activate(renewal, &a, &base, "renew").await;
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

            lab.activate(
                serde_json::from_value(result["id"].clone()).unwrap(),
                &a,
                &base,
                "pause",
            )
            .await;

            let text = client
                .get(format!("{prefix}/{path}/Packages"))
                .send()
                .await
                .unwrap()
                .text()
                .await
                .unwrap();

            assert!(!text.contains("Version: 2.15.3-1") && text.contains("Version: 2.15.2-1"));

            let xml = client
                .get(format!("{prefix}/sparkle/stable/appcast.xml?arch=x64"))
                .send()
                .await
                .unwrap()
                .text()
                .await
                .unwrap();

            assert!(xml.contains("kind=\"pause\"") && !xml.contains("<item>"));
        }
    }

    let git = lab.server.lock().unwrap();
    assert_eq!(git.releases.len(), 2);
    assert_eq!(git.runs.len(), 2);

    assert!(
        git.releases
            .values()
            .all(|v| v["draft"] == false && v["assets"].as_array().unwrap().len() > 6)
    );
}

#[tokio::test]
#[ignore = "PostgreSQL, Node.js, RPM, GPG and DEB tools"]
async fn scheduled_distribution_uses_same_project_and_preserves_release_code() {
    let mut config = policy(false);
    config["sparkle"] = json!(true);
    config["targets"] = matrix();
    config["repositories"] = json!(["apt", "rpm"]);
    let mut lab = Lab::new("stable", config.clone()).await;
    let base = lab.public_server().await;

    let db = lab.worker.db.get().await.unwrap();
    let stable = lab.publish("2.16.1").await;
    lab.tick().await;
    let service = lab.package_server(&stable, &base).await;
    lab.actions(&stable, 1001, service, false).await;

    lab.server.lock().unwrap().complete(1001, true);
    lab.tick().await;
    lab.activate(stable.id, &stable, &base, "publish").await;
    config["schedule"] = policy(true)["schedule"].clone();

    lab.channel = db
        .query_one(
            "SELECT id FROM channels WHERE project_id = $1 AND slug = 'nightly'",
            &[&lab.project],
        )
        .await
        .unwrap()
        .get(0);

    lab.signing = keys();
    lab.signer_tokens = std::array::from_fn(|_| sha(Uuid::new_v4().as_bytes()));

    lab.change(json!({
        "kind": "policy",
        "channel": lab.channel,
        "revision": 0,
        "policy": config,
    }))
    .await;

    let mut signers = public(&lab.signing);

    for (n, t) in lab.signer_tokens.iter().enumerate() {
        signers[n]["tokenDigest"] = json!(sha(t))
    }

    lab.change(json!({
        "kind": "keys",
        "channel": lab.channel,
        "epoch": 1,
        "keys": signers,
    }))
    .await;

    lab.delegate().await;

    let first = Utc::now() + chrono::TimeDelta::days(1);

    for n in 0..3 {
        let hash = if n == 2 {
            "1111112222223333334444445555556666667777"
        } else {
            "fedcba1234567890aaaabbbbccccddddeeeeffff"
        };

        lab.server.lock().unwrap().head = hash.into();
        let time = first + chrono::TimeDelta::days(n);

        assert_eq!(
            release::plans::due(&lab.worker.db, &lab.worker.config.worker, time)
                .await
                .unwrap(),
            1
        );

        assert_eq!(lab.tick().await, "nightly");

        if n == 1 {
            assert_eq!(lab.server.lock().unwrap().inputs.len(), 2);

            assert!(
                db.query_opt("SELECT FROM release_plans WHERE state = 'queued'", &[])
                    .await
                    .unwrap()
                    .is_none()
            );

            continue;
        }

        let row = db
            .query_one(
                "SELECT approval FROM release_plans WHERE state = 'queued'",
                &[],
            )
            .await
            .unwrap();
        let a = release::approval(row.get(0)).unwrap();
        assert_eq!(a.baseline_release, Some(stable.id));
        assert_eq!(a.version, format!("2.16.1-nightly.{}", &hash[..12]));
        assert_eq!(a.version_code, stable.version_code);
        assert_eq!(
            a.mac_build_number.unwrap(),
            stable.mac_build_number.unwrap() + 1 + i32::from(n == 2)
        );
        lab.tick().await;
        let run = if n == 0 { 1002 } else { 1003 };
        let service = lab.package_server(&a, &base).await;
        lab.actions(&a, run, service, false).await;

        lab.server.lock().unwrap().complete(run, true);
        lab.tick().await;
        lab.assert_state(a.id, "preparing").await;

        lab.activate(a.id, &a, &base, "publish").await;
    }

    assert!(lab.server.lock().unwrap().releases.is_empty());

    assert_eq!(
        db.query_one(
            "SELECT count(*) FROM channel_heads WHERE project_id = $1",
            &[&lab.project]
        )
        .await
        .unwrap()
        .get::<_, i64>(0),
        2
    );
}
