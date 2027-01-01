mod common;

use apiv3::{
    access::{self, Role, Target},
    http::ApiError,
    identity::Session,
};
use deadpool_postgres::Pool;
use uuid::Uuid;

fn refused<T>(result: Result<T, ApiError>, code: &str) {
    assert_eq!(result.err().expect("expected denial").code(), code);
}

async fn user(pool: &Pool, id: i64) -> Session {
    let db = pool.get().await.unwrap();
    let login = format!("person{id}");

    let identity_id = db
        .query_one(
            "INSERT INTO identities (github_id, login) VALUES ($1, $2) RETURNING id",
            &[&id, &login],
        )
        .await
        .unwrap()
        .get(0);

    let session = db
        .query_one(
            "INSERT INTO sessions (identity_id) VALUES ($1) RETURNING id",
            &[&identity_id],
        )
        .await
        .unwrap()
        .get(0);

    Session {
        id: session,
        identity_id,
        login,
        github_id: id,
    }
}

struct Fixture {
    pool: Pool,
    owner: Session,
    org: Uuid,
    subject: Session,
}

impl Fixture {
    async fn new() -> Self {
        let (_, pool) = common::setup().await;
        let owner = user(&pool, 10).await;
        let subject = user(&pool, 20).await;
        let org = access::bootstrap_owner(&pool, 10, "sample", "Sample")
            .await
            .unwrap();

        Self {
            pool,
            owner,
            org,
            subject,
        }
    }

    async fn check(&self, session: &Session, role: Role) -> Result<access::Access, ApiError> {
        let mut db = self.pool.get().await?;
        let tx = db.transaction().await?;
        let access = access::require(&tx, session, self.org, role).await;
        tx.commit().await?;

        access
    }

    async fn policy(&self) -> i64 {
        self.check(&self.owner, Role::Owner)
            .await
            .unwrap()
            .policy_version
    }

    async fn rule(&self, target: Target, role: Role) -> Uuid {
        let version = self.policy().await;
        let mut db = self.pool.get().await.unwrap();
        let tx = db.transaction().await.unwrap();
        let id = access::manage(&tx, &self.owner, self.org, version)
            .await
            .unwrap()
            .create_rule(target, role)
            .await
            .unwrap();

        tx.commit().await.unwrap();

        id
    }

    async fn login(
        &self,
        session: &Session,
        active: &[Target],
        allowlisted: bool,
        all: bool,
    ) -> bool {
        let mut db = self.pool.get().await.unwrap();
        let snapshot = access::snapshot(&db, session.identity_id, None)
            .await
            .unwrap();

        let tx = db.transaction().await.unwrap();
        let allowed = access::apply(&tx, &snapshot, session.github_id, active, allowlisted, all)
            .await
            .unwrap();
        tx.commit().await.unwrap();

        allowed
    }

    async fn set(&self, role: Role, disabled: bool) {
        let version = self.policy().await;
        let mut db = self.pool.get().await.unwrap();
        let tx = db.transaction().await.unwrap();

        access::manage(&tx, &self.owner, self.org, version)
            .await
            .unwrap()
            .set_member(self.subject.identity_id, Some(role), disabled)
            .await
            .unwrap();

        tx.commit().await.unwrap();
    }
}

fn team() -> Target {
    Target::Team("Acme".into(), "Publish".into())
}

#[tokio::test]
#[ignore = "requires APIV3_TEST_DATABASE_URL"]
async fn explicit_access_is_separate_from_login_and_a_later_restoration_does_not_revive_approval() {
    let f = Fixture::new().await;
    let mut db = f.pool.get().await.unwrap();
    refused(
        access::bootstrap_owner(&f.pool, 99, "missing", "Missing").await,
        "GITHUB_ACCOUNT_NOT_FOUND",
    );
    let policy = f.policy().await;

    let tx = db.transaction().await.unwrap();

    refused(
        access::manage(&tx, &f.owner, f.org, policy)
            .await
            .unwrap()
            .set_member(f.owner.identity_id, Some(Role::Viewer), false)
            .await,
        "LAST_OWNER",
    );

    let id = access::manage(&tx, &f.owner, f.org, policy)
        .await
        .unwrap()
        .add_member(20, Role::Maintainer)
        .await
        .unwrap();

    assert_eq!(id, f.subject.identity_id);
    tx.commit().await.unwrap();

    let tx = db.transaction().await.unwrap();
    refused(
        access::manage(&tx, &f.owner, f.org, policy).await,
        "POLICY_CHANGED",
    );

    refused(
        access::manage(&tx, &f.subject, f.org, policy).await,
        "INSUFFICIENT_ROLE",
    );
    let members = access::members(&tx, &f.owner, f.org, &Default::default(), 50)
        .await
        .unwrap();
    assert_eq!(members.len(), 2);

    assert!(
        members
            .iter()
            .any(|m| m.identity_id == id && m.role == Some(Role::Maintainer))
    );

    tx.commit().await.unwrap();

    assert!(!f.login(&f.subject, &[], false, false).await);
    assert!(f.login(&f.subject, &[], true, false).await);

    let other = access::bootstrap_owner(&f.pool, 20, "other", "Other")
        .await
        .unwrap();
    let old = f.check(&f.subject, Role::Maintainer).await.unwrap();
    f.set(Role::Maintainer, true).await;
    refused(
        f.check(&f.subject, Role::Viewer).await,
        "ORGANIZATION_NOT_FOUND",
    );
    let retained = access::list(&db, id).await.unwrap();
    assert_eq!(retained.len(), 1);
    assert_eq!(retained[0].id, other);

    f.set(Role::Maintainer, false).await;
    let fresh = f.check(&f.subject, Role::Maintainer).await.unwrap();
    assert!(fresh.policy_version > old.policy_version);
    assert!(fresh.publish_revoked_at_version > old.access_version);
    assert!(fresh.access_version > fresh.publish_revoked_at_version);
}

#[tokio::test]
#[ignore = "requires APIV3_TEST_DATABASE_URL"]
async fn grants_preserve_personal_rules_apply_any_and_all_and_age_only_dynamic_sources() {
    let f = Fixture::new().await;
    f.rule(team(), Role::Maintainer).await;
    f.rule(Target::Organization("Acme".into()), Role::Viewer)
        .await;
    f.rule(Target::User(20), Role::Editor).await;
    let mut db = f.pool.get().await.unwrap();
    let facts = [team(), Target::Organization("acme".into())];
    assert!(!f.login(&f.subject, &[team()], false, true).await);
    assert!(f.login(&f.subject, &facts, false, true).await);

    let initial = f.check(&f.subject, Role::Maintainer).await.unwrap();
    assert!(f.login(&f.subject, &facts, false, false).await);

    let unchanged = f.check(&f.subject, Role::Maintainer).await.unwrap();
    assert_eq!(initial.access_version, unchanged.access_version);
    assert_eq!(initial.policy_version, unchanged.policy_version);

    let tx = db.transaction().await.unwrap();
    let rules = access::rules(&tx, &f.owner, f.org, &Default::default(), 50)
        .await
        .unwrap();

    assert!(
        rules
            .iter()
            .any(|rule| rule.target == Target::Team("acme".into(), "publish".into()))
    );

    refused(
        access::rules(&tx, &f.subject, f.org, &Default::default(), 50).await,
        "INSUFFICIENT_ROLE",
    );
    tx.commit().await.unwrap();

    db.batch_execute("UPDATE access_grants SET verified_at = now() - interval '31 minutes'")
        .await
        .unwrap();

    assert_eq!(
        f.check(&f.subject, Role::Viewer).await.unwrap().role,
        Role::Editor
    );

    refused(
        f.check(&f.subject, Role::Maintainer).await,
        "GRANT_REFRESH_REQUIRED",
    );
    let pending = access::due_for_refresh(&db, f.subject.identity_id)
        .await
        .unwrap();
    assert_eq!(pending.len(), 1);

    let tx = db.transaction().await.unwrap();

    assert!(
        access::apply(&tx, &pending[0], 20, &[], false, false)
            .await
            .unwrap()
    );

    tx.commit().await.unwrap();

    refused(
        f.check(&f.subject, Role::Maintainer).await,
        "INSUFFICIENT_ROLE",
    );

    assert!(
        access::due_for_refresh(&db, f.subject.identity_id)
            .await
            .unwrap()
            .is_empty()
    );

    assert_eq!(
        access::snapshot(&db, f.subject.identity_id, Some(f.org))
            .await
            .unwrap()
            .targets(),
        vec![Target::User(20)]
    );

    assert_eq!(
        access::snapshot(&db, f.subject.identity_id, None)
            .await
            .unwrap()
            .targets()
            .len(),
        3
    );
}

#[tokio::test]
#[ignore = "requires APIV3_TEST_DATABASE_URL"]
async fn expired_team_grants_and_late_verification_do_not_survive_removal() {
    let f = Fixture::new().await;
    let rule = f.rule(team(), Role::Maintainer).await;
    let peer = user(&f.pool, 30).await;
    assert!(f.login(&f.subject, &[team()], false, false).await);
    assert!(f.login(&peer, &[team()], false, false).await);

    let mut db = f.pool.get().await.unwrap();
    db.batch_execute("UPDATE access_grants SET verified_at = now() - interval '5 minutes'")
        .await
        .unwrap();

    assert_eq!(
        f.check(&peer, Role::Viewer).await.unwrap().role,
        Role::Viewer
    );
    refused(f.check(&peer, Role::Editor).await, "GRANT_REFRESH_REQUIRED");
    db.batch_execute("UPDATE access_grants SET verified_at = now() - interval '30 minutes'")
        .await
        .unwrap();
    refused(f.check(&peer, Role::Viewer).await, "GRANT_REFRESH_REQUIRED");

    assert!(
        access::list(&db, peer.identity_id)
            .await
            .unwrap()
            .is_empty()
    );

    f.set(Role::Editor, false).await;
    let pending = access::snapshot(&db, peer.identity_id, Some(f.org))
        .await
        .unwrap();
    let login = access::snapshot(&db, peer.identity_id, None).await.unwrap();
    let policy = f.policy().await;

    let tx = db.transaction().await.unwrap();

    access::manage(&tx, &f.owner, f.org, policy)
        .await
        .unwrap()
        .delete_rule(rule)
        .await
        .unwrap();

    tx.commit().await.unwrap();

    let tx = db.transaction().await.unwrap();
    refused(
        access::apply(&tx, &login, peer.github_id, &[team()], false, false).await,
        "ACCESS_RULES_CHANGED",
    );

    refused(
        access::apply(&tx, &pending, peer.github_id, &[team()], false, false).await,
        "ACCESS_RULES_CHANGED",
    );
    tx.commit().await.unwrap();

    assert_eq!(
        f.check(&f.subject, Role::Viewer).await.unwrap().role,
        Role::Editor
    );
    refused(f.check(&peer, Role::Viewer).await, "UNAUTHENTICATED");

    assert_eq!(
        db.query_one("SELECT count(*) FROM access_grants", &[])
            .await
            .unwrap()
            .get::<_, i64>(0),
        0
    );
}

#[tokio::test]
#[ignore = "requires APIV3_TEST_DATABASE_URL"]
async fn policy_change_serializes_concurrent_edits_and_only_commits_one_audit_event() {
    let f = &Fixture::new().await;
    let policy = f.policy().await;

    let edit = |role| async move {
        let mut db = f.pool.get().await.unwrap();
        let tx = db.transaction().await.unwrap();
        let id = access::manage(&tx, &f.owner, f.org, policy)
            .await?
            .add_member(f.subject.github_id, role)
            .await?;
        tx.commit().await.unwrap();

        Ok::<_, ApiError>(id)
    };

    let (one, two) = tokio::join!(edit(Role::Editor), edit(Role::Viewer));
    let (ok, err) = if one.is_ok() { (one, two) } else { (two, one) };
    assert_eq!(ok.unwrap(), f.subject.identity_id);
    refused(err, "POLICY_CHANGED");
    let mut db = f.pool.get().await.unwrap();
    let tx = db.transaction().await.unwrap();

    let page = access::list_audit(
        &tx,
        &f.owner,
        f.org,
        &access::AuditQuery {
            actor: Some(f.owner.identity_id),
            ..Default::default()
        },
    )
    .await
    .unwrap();

    assert_eq!(
        page.items
            .iter()
            .filter(|event| event.target_id == Some(f.subject.identity_id))
            .count(),
        1
    );
}

#[tokio::test]
#[ignore = "requires APIV3_TEST_DATABASE_URL"]
async fn audit_filters_visibility_before_keyset_pagination_and_limits_event_details() {
    let f = Fixture::new().await;
    f.rule(Target::User(20), Role::Viewer).await;
    assert!(f.login(&f.subject, &[], false, false).await);

    let mut db = f.pool.get().await.unwrap();
    let tx = db.transaction().await.unwrap();

    tx.execute(
        "INSERT INTO audit_events (organization_id, action, details)
         SELECT $1, v.action, jsonb_build_object('locale', 'en-US', 'other', 'private')
         FROM (VALUES
             ('announcement.archived'),
             ('organization.member_changed'),
             ('announcement.translation_updated'),
             ('private.event')
         ) v(action)",
        &[&f.org],
    )
    .await
    .unwrap();

    let mut query = access::AuditQuery {
        limit: Some(1),
        ..Default::default()
    };

    let owner = access::list_audit(&tx, &f.owner, f.org, &query)
        .await
        .unwrap();
    assert_eq!(owner.items[0].action, "private.event");
    assert_eq!(owner.items[0].details["other"], "private");

    let first = access::list_audit(&tx, &f.subject, f.org, &query)
        .await
        .unwrap();
    assert_eq!(first.items.len(), 1);
    assert_eq!(first.items[0].action, "announcement.translation_updated");
    assert_eq!(
        first.items[0].details,
        serde_json::json!({"locale": "en-US"})
    );

    query.cursor = Some(first.next_cursor.unwrap());
    let second = access::list_audit(&tx, &f.subject, f.org, &query)
        .await
        .unwrap();
    assert_eq!(second.items.len(), 1);
    assert_eq!(second.items[0].action, "announcement.archived");
    assert_eq!(second.items[0].details, serde_json::json!({}));
    assert!(second.next_cursor.is_none());

    query.cursor = None;
    query.action = Some("private.event".to_owned());
    let empty = access::list_audit(&tx, &f.subject, f.org, &query)
        .await
        .unwrap();
    assert!(empty.items.is_empty());
}

#[tokio::test]
#[ignore = "requires APIV3_TEST_DATABASE_URL"]
async fn removing_the_last_owner_rule_requires_another_effective_owner() {
    let f = Fixture::new().await;
    let rule = f.rule(Target::User(10), Role::Owner).await;
    assert!(f.login(&f.owner, &[], false, false).await);

    let mut db = f.pool.get().await.unwrap();
    let policy = f.policy().await;

    let tx = db.transaction().await.unwrap();

    access::manage(&tx, &f.owner, f.org, policy)
        .await
        .unwrap()
        .set_member(f.owner.identity_id, Some(Role::Viewer), false)
        .await
        .unwrap();

    tx.commit().await.unwrap();

    let policy = f.policy().await;

    let tx = db.transaction().await.unwrap();

    refused(
        access::manage(&tx, &f.owner, f.org, policy)
            .await
            .unwrap()
            .delete_rule(rule)
            .await,
        "LAST_OWNER",
    );

    access::manage(&tx, &f.owner, f.org, policy)
        .await
        .unwrap()
        .add_member(20, Role::Owner)
        .await
        .unwrap();

    tx.commit().await.unwrap();

    let policy = f.policy().await;

    let tx = db.transaction().await.unwrap();

    access::manage(&tx, &f.subject, f.org, policy)
        .await
        .unwrap()
        .delete_rule(rule)
        .await
        .unwrap();

    tx.commit().await.unwrap();

    assert_eq!(
        f.check(&f.owner, Role::Viewer).await.unwrap().role,
        Role::Viewer
    );
    refused(f.check(&f.owner, Role::Owner).await, "INSUFFICIENT_ROLE");
    assert!(f.check(&f.subject, Role::Owner).await.is_ok());
}
