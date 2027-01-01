mod common;

use apiv3::{
    http::ApiError,
    identity::Session,
    passkeys::{Command, Passkeys, Step, issue_enrollment},
};
use deadpool_postgres::Pool;
use url::Url;
use uuid::Uuid;
use webauthn_authenticator_rs::{WebauthnAuthenticator, softpasskey::SoftPasskey};
use webauthn_rs::prelude::{PublicKeyCredential, RegisterPublicKeyCredential};

fn origin() -> Url {
    Url::parse("https://console.example.test").unwrap()
}

fn token() -> SoftPasskey {
    SoftPasskey::new(true)
}

fn ready<T>(step: Step<T>) -> T {
    let Step::Ready(result) = step else {
        panic!("unexpected confirmation")
    };
    result
}

fn proof<T>(token: &mut SoftPasskey, step: Step<T>) -> PublicKeyCredential {
    let Step::Confirm(options) = step else {
        panic!("missing confirmation")
    };

    assert_eq!(
        serde_json::to_value(&options).unwrap()["publicKey"]["userVerification"],
        "required"
    );

    token.do_authentication(origin(), options).unwrap()
}

fn error<T>(value: Result<T, ApiError>, code: &str) {
    assert_eq!(value.err().expect("expected failure").code(), code);
}

struct Test {
    keys: Passkeys,
    pool: Pool,
    owner: Session,
    org: Uuid,
}

impl Test {
    async fn new() -> Self {
        let (app, pool) = common::setup().await;
        drop(app);
        let client = pool.get().await.unwrap();

        client
            .batch_execute(
                "
                    INSERT INTO identities (github_id, login)
                    VALUES (1234, 'owner'), (5678, 'viewer');

                    INSERT INTO sessions (identity_id) SELECT id FROM identities;

                    INSERT INTO organizations (slug) VALUES ('lab');

                    INSERT INTO memberships (organization_id, identity_id, role)
                    SELECT o.id, i.id, 'owner'
                    FROM organizations o
                    CROSS JOIN identities i
                    WHERE i.github_id = 1234;",
            )
            .await
            .unwrap();

        let owner = Self::session(&pool, 1234).await;
        let org = client
            .query_one("SELECT id FROM organizations", &[])
            .await
            .unwrap()
            .get(0);

        Self {
            keys: Passkeys::new(&origin(), false).unwrap(),
            pool,
            owner,
            org,
        }
    }

    async fn session(pool: &Pool, github_id: i64) -> Session {
        let row = pool
            .get()
            .await
            .unwrap()
            .query_one(
                "SELECT s.id, identity_id, login
                 FROM sessions s
                 JOIN identities i ON s.identity_id = i.id
                 WHERE github_id = $1",
                &[&github_id],
            )
            .await
            .unwrap();

        Session {
            id: row.get("id"),
            identity_id: row.get("identity_id"),
            login: row.get("login"),
            github_id,
        }
    }

    fn command(&self) -> Command<'static> {
        Command {
            organization: self.org,
            action: "set_member",
            target: self.owner.identity_id,
            payload: br#"{"role":"editor"}"#,
            if_match: Some("7"),
        }
    }

    async fn enroll(&self, device: &mut SoftPasskey) -> Uuid {
        let code = issue_enrollment(&self.pool, 1234, false).await.unwrap();
        let response = self.registration(device, &code).await;

        self.keys
            .finish_registration(&self.pool, &self.owner, "Laptop", &response)
            .await
            .unwrap()
    }

    async fn registration(
        &self,
        device: &mut SoftPasskey,
        code: &str,
    ) -> RegisterPublicKeyCredential {
        let step = self
            .keys
            .start_registration(&self.pool, &self.owner, "Laptop", Some(code), None)
            .await
            .unwrap();
        let options = ready(step);

        assert_eq!(
            serde_json::to_value(&options).unwrap()["publicKey"]["authenticatorSelection"]["userVerification"],
            "required"
        );

        device.do_registration(origin(), options).unwrap()
    }

    async fn assertion(&self, device: &mut SoftPasskey) -> PublicKeyCredential {
        let step = self
            .keys
            .authorize(&self.pool, &self.owner, &self.command(), None)
            .await
            .unwrap();

        proof(device, step)
    }
}

#[tokio::test]
#[ignore = "requires APIV3_TEST_DATABASE_URL"]
async fn enrollment_requires_current_local_code_label_and_session() {
    let t = Test::new().await;
    let keys = &t.keys;
    let db = &t.pool;
    let session = &t.owner;
    let client = db.get().await.unwrap();
    let initial = keys.summary(db, session).await.unwrap();
    assert!(!initial.required && initial.keys.is_empty());
    assert_eq!(initial.setup_github_id.as_deref(), Some("1234"));

    error(
        keys.start_registration(db, session, "Laptop", None, None)
            .await,
        "ENROLLMENT_REQUIRED",
    );

    let code = issue_enrollment(db, 1234, false).await.unwrap();
    let mut device = token();
    let response = t.registration(&mut device, &code).await;
    let fresh = issue_enrollment(db, 1234, false).await.unwrap();

    error(
        keys.finish_registration(db, session, "Laptop", &response)
            .await,
        "CHALLENGE_CHANGED",
    );

    error(
        keys.start_registration(db, session, "Laptop", Some(&code), None)
            .await,
        "ENROLLMENT_REQUIRED",
    );

    let response = t.registration(&mut device, &fresh).await;

    error(
        keys.finish_registration(db, session, "Another label", &response)
            .await,
        "CHALLENGE_CHANGED",
    );

    error(
        keys.finish_registration(db, session, "Laptop", &response)
            .await,
        "CHALLENGE_CHANGED",
    );

    let response = t.registration(&mut device, &fresh).await;
    client
        .batch_execute("UPDATE passkey_enrollments SET expires_at = now()")
        .await
        .unwrap();

    error(
        keys.finish_registration(db, session, "Laptop", &response)
            .await,
        "ENROLLMENT_REQUIRED",
    );

    client
        .execute(
            "DELETE FROM passkey_enrollments WHERE expires_at <= now()",
            &[],
        )
        .await
        .unwrap();

    let pending = keys.summary(db, session).await.unwrap();
    assert!(pending.required);
    assert_eq!(pending.setup_github_id.as_deref(), Some("1234"));

    error(
        keys.authorize(db, session, &t.command(), None).await,
        "PASSKEY_REQUIRED",
    );

    let id = t.enroll(&mut device).await;
    let summary = keys.summary(db, session).await.unwrap();
    assert_eq!(summary.keys[0].id, id);
    assert_eq!(summary.setup_github_id, None);
    assert!(summary.required);

    error(issue_enrollment(db, 1234, false).await, "PASSKEY_EXISTS");
    error(keys.remove(db, session, id, None).await, "LAST_PASSKEY");
}

#[tokio::test]
#[ignore = "requires APIV3_TEST_DATABASE_URL"]
async fn second_key_and_recovery_revoke_only_affected_account() {
    let t = Test::new().await;
    let db = &t.pool;
    let device = &mut token();
    let old = t.enroll(device).await;

    let auth = proof(
        device,
        t.keys
            .start_registration(db, &t.owner, "Mobile", None, None)
            .await
            .unwrap(),
    );

    let register = ready(
        t.keys
            .start_registration(db, &t.owner, "Mobile", None, Some(&auth))
            .await
            .unwrap(),
    );

    let mut phone = token();
    let response = phone.do_registration(origin(), register).unwrap();
    let mobile = t
        .keys
        .finish_registration(db, &t.owner, "Mobile", &response)
        .await
        .unwrap();

    error(
        t.keys
            .finish_registration(db, &t.owner, "Mobile", &response)
            .await,
        "CHALLENGE_CHANGED",
    );

    let confirm = proof(
        device,
        t.keys.remove(db, &t.owner, old, None).await.unwrap(),
    );

    ready(
        t.keys
            .remove(db, &t.owner, old, Some(&confirm))
            .await
            .unwrap(),
    );

    let keys = t.keys.summary(db, &t.owner).await.unwrap().keys;
    assert_eq!(keys.len(), 1);
    assert_eq!(keys[0].id, mobile);

    let assertion = t.assertion(&mut phone).await;
    let code = issue_enrollment(db, 1234, true).await.unwrap();

    error(
        t.keys
            .authorize(db, &t.owner, &t.command(), Some(&assertion))
            .await,
        "UNAUTHENTICATED",
    );

    let client = db.get().await.unwrap();

    let row = client
        .query_one(
            "
                SELECT (SELECT count(*) FROM passkeys),
                       (SELECT count(*) FROM passkey_challenges),
                       (SELECT count(*) FROM sessions),
                       (SELECT jsonb_agg(details)::text FROM audit_events),
                       (
                           SELECT details FROM audit_events
                           WHERE action = 'security.recovery_started'
                       )",
            &[],
        )
        .await
        .unwrap();

    assert_eq!(row.get::<_, i64>(0), 0);
    assert_eq!(row.get::<_, i64>(1), 0);
    assert_eq!(row.get::<_, i64>(2), 1);
    assert!(!row.get::<_, String>(3).contains(&code));
    assert_eq!(row.get::<_, serde_json::Value>(4)["removed"], 1);

    let viewer = Test::session(db, 5678).await;
    t.keys.summary(db, &viewer).await.unwrap();

    client
        .batch_execute(
            "INSERT INTO sessions (identity_id) SELECT id FROM identities WHERE github_id = 1234",
        )
        .await
        .unwrap();

    let new = Test::session(db, 1234).await;
    let registration = ready(
        t.keys
            .start_registration(db, &new, "Recovered", Some(&code), None)
            .await
            .unwrap(),
    );

    let response = phone.do_registration(origin(), registration).unwrap();
    t.keys
        .finish_registration(db, &new, "Recovered", &response)
        .await
        .unwrap();
}

#[tokio::test]
#[ignore = "requires APIV3_TEST_DATABASE_URL"]
async fn confirmation_is_single_use_and_bound_to_request_and_authorization() {
    let t = Test::new().await;
    let db = &t.pool;
    let owner = &t.owner;
    let cmd = t.command();
    let mut device = token();
    t.enroll(&mut device).await;

    let mut client = db.get().await.unwrap();
    let changed = t.assertion(&mut device).await;
    let other = Command {
        payload: b"other",
        ..t.command()
    };

    error(
        t.keys.authorize(db, owner, &other, Some(&changed)).await,
        "CHALLENGE_CHANGED",
    );

    error(
        t.keys.authorize(db, owner, &cmd, Some(&changed)).await,
        "CHALLENGE_CHANGED",
    );

    let expired = t.assertion(&mut device).await;
    client
        .batch_execute("UPDATE passkey_challenges SET expires_at = now()")
        .await
        .unwrap();

    error(
        t.keys.authorize(db, owner, &cmd, Some(&expired)).await,
        "CHALLENGE_CHANGED",
    );

    let stale = t.assertion(&mut device).await;
    client
        .batch_execute("UPDATE memberships SET version = version + 1")
        .await
        .unwrap();

    error(
        t.keys.authorize(db, owner, &cmd, Some(&stale)).await,
        "CHALLENGE_CHANGED",
    );

    let latest = t.assertion(&mut device).await;
    let (a, b) = tokio::join!(
        t.keys.authorize(db, owner, &cmd, Some(&latest)),
        t.keys.authorize(db, owner, &cmd, Some(&latest))
    );

    let approval = match (a, b) {
        (Ok(Step::Ready(ok)), Err(err)) | (Err(err), Ok(Step::Ready(ok))) => {
            assert_eq!(err.code(), "CHALLENGE_CHANGED");
            ok
        }
        _ => panic!("one proof must approve exactly one request"),
    };

    let tx = client.transaction().await.unwrap();
    approval.consume(&tx, owner, &cmd).await.unwrap();
    tx.commit().await.unwrap();

    assert!(
        t.keys.summary(db, owner).await.unwrap().keys[0]
            .used_at
            .is_some()
    );

    let response = t.assertion(&mut device).await;
    let approval = ready(
        t.keys
            .authorize(db, owner, &cmd, Some(&response))
            .await
            .unwrap(),
    );

    client
        .batch_execute("UPDATE memberships SET version = version + 1")
        .await
        .unwrap();

    let tx = client.transaction().await.unwrap();
    error(approval.consume(&tx, owner, &cmd).await, "POLICY_CHANGED");
}

#[tokio::test]
#[ignore = "requires APIV3_TEST_DATABASE_URL"]
async fn normal_writes_need_only_the_role_but_sudo_and_critical_always_require_keys() {
    use apiv3::{access::Role, passkeys::Level};
    let t = Test::new().await;

    for required in [true, false] {
        let keys = Passkeys::new(&origin(), required).unwrap();
        let authorize = async |level| {
            keys.authorize_level(&t.pool, &t.owner, &t.command(), None, Role::Owner, level)
                .await
        };
        ready(authorize(Level::Normal).await.unwrap());
        error(authorize(Level::Critical).await, "PASSKEY_REQUIRED");
        error(authorize(Level::Sensitive).await, "PASSKEY_REQUIRED");
    }
}

#[tokio::test]
#[ignore = "requires APIV3_TEST_DATABASE_URL"]
async fn sudo_is_scoped_fixed_and_rechecked_when_consumed() {
    use apiv3::{
        access::Role,
        passkeys::{Level, sudo},
    };
    let t = Test::new().await;
    let mut key = token();
    t.enroll(&mut key).await;

    let mut conn = t.pool.get().await.unwrap();
    let session = conn
        .query_one(
            "INSERT INTO sessions(identity_id) VALUES ($1) RETURNING id",
            &[&t.owner.identity_id],
        )
        .await
        .unwrap()
        .get(0);
    let other = Session {
        id: session,
        ..t.owner.clone()
    };
    let other_org = apiv3::access::bootstrap_owner(&t.pool, 1234, "another", "Another")
        .await
        .unwrap();

    let authorize = async |actor: &Session, org, level, response: Option<&PublicKeyCredential>| {
        let command = Command {
            organization: org,
            ..t.command()
        };
        t.keys
            .authorize_level(&t.pool, actor, &command, response, Role::Owner, level)
            .await
    };
    let check = async |device: &mut SoftPasskey| {
        let start = authorize(&t.owner, t.org, Level::Sensitive, None)
            .await
            .unwrap();
        let response = proof(device, start);
        ready(
            authorize(&t.owner, t.org, Level::Sensitive, Some(&response))
                .await
                .unwrap(),
        )
    };
    let grant = async || {
        let row = conn.query_one("SELECT grant_id, expires_at, extract(epoch FROM expires_at - verified_at)::int FROM sudo_grants", &[]).await.unwrap();
        (
            row.get::<_, Uuid>(0),
            row.get::<_, chrono::DateTime<chrono::Utc>>(1),
            row.get::<_, i32>(2),
        )
    };

    check(&mut key).await;
    let initial = grant().await;
    assert_eq!(initial.2, 900);

    for (actor, org, level) in [
        (&other, t.org, Level::Sensitive),
        (&t.owner, other_org, Level::Sensitive),
        (&t.owner, t.org, Level::Critical),
    ] {
        assert!(matches!(
            authorize(actor, org, level, None).await.unwrap(),
            Step::Confirm(_)
        ));
    }

    let cmd = Command {
        payload: b"another edit",
        ..t.command()
    };
    let approval = ready(
        t.keys
            .authorize_level(&t.pool, &t.owner, &cmd, None, Role::Owner, Level::Sensitive)
            .await
            .unwrap(),
    );
    assert_eq!(grant().await, initial);

    let tx = conn.transaction().await.unwrap();
    let access = apiv3::access::require(&tx, &t.owner, t.org, Role::Owner)
        .await
        .unwrap();
    for timeout in [1, 720] {
        let status = sudo::status(&tx, &t.owner, t.org, &access, timeout)
            .await
            .unwrap();
        assert!((890..=900).contains(&status.remaining_seconds));
        assert_eq!(status.timeout_minutes, timeout);
    }

    sudo::end(&tx, &t.owner, t.org).await.unwrap();
    error(
        approval.consume(&tx, &t.owner, &cmd).await,
        "POLICY_CHANGED",
    );
    tx.commit().await.unwrap();

    let approval = check(&mut key).await;
    conn.batch_execute("UPDATE sudo_grants SET verified_at = now() - interval '16 minutes', expires_at = now() - interval '1 minute'").await.unwrap();
    let tx = conn.transaction().await.unwrap();
    error(
        approval.consume(&tx, &t.owner, &t.command()).await,
        "POLICY_CHANGED",
    );
    tx.commit().await.unwrap();

    conn.execute(
        "UPDATE sessions SET created_at = now() - interval '11 hours 58 minutes' WHERE id = $1",
        &[&t.owner.id],
    )
    .await
    .unwrap();
    check(&mut key).await;
    let limit = conn
        .query_one(
            "SELECT g.expires_at = s.created_at + interval '12 hours' FROM sudo_grants g
         JOIN sessions s ON s.id = g.session_id WHERE g.session_id = $1",
            &[&t.owner.id],
        )
        .await
        .unwrap();
    assert!(limit.get::<_, bool>(0));
    apiv3::identity::revoke_others(&t.pool, &t.owner, Some(session))
        .await
        .unwrap();
    check(&mut key).await;
    conn.batch_execute("UPDATE memberships SET version = version + 1")
        .await
        .unwrap();
    check(&mut key).await;

    let auth = proof(
        &mut key,
        t.keys
            .start_registration(&t.pool, &t.owner, "Second", None, None)
            .await
            .unwrap(),
    );
    let options = ready(
        t.keys
            .start_registration(&t.pool, &t.owner, "Second", None, Some(&auth))
            .await
            .unwrap(),
    );
    let response = token().do_registration(origin(), options).unwrap();
    t.keys
        .finish_registration(&t.pool, &t.owner, "Second", &response)
        .await
        .unwrap();
    assert!(matches!(
        authorize(&t.owner, t.org, Level::Sensitive, None)
            .await
            .unwrap(),
        Step::Confirm(_)
    ));
}
