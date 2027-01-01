use super::{
    App, Reply,
    overview::{OrganizationSummary, ProjectCard, ProjectOverview, ProjectStatistics},
};
use crate::{
    access::{self, Manager, MemberState, Role, Target},
    http::ApiError,
    identity::Session,
    passkeys::{Command, Level, Step},
};
use axum::{
    Extension, Json, Router,
    extract::{Path, Query, State},
    routing::get,
};
use serde::{Deserialize, Serialize};
use serde_json::json;
use tokio_postgres::types::Json as DbJson;
use uuid::Uuid;
use webauthn_rs::prelude::PublicKeyCredential;

pub(super) fn routes() -> Router<App> {
    Router::new()
        .route("/control/organizations/{id}", get(organization))
        .route(
            "/control/organizations/{id}/access",
            get(members).post(change_access),
        )
        .route("/control/organizations/{id}/audit", get(audit))
        .route("/control/projects/{id}", get(project))
}

const PAGE_SIZE: usize = 50;

fn page_end<T>(items: &mut Vec<T>, offset: u32) -> Option<u32> {
    if items.len() <= PAGE_SIZE {
        return None;
    }
    items.truncate(PAGE_SIZE);
    offset.checked_add(PAGE_SIZE as u32)
}

async fn project_cards(
    tx: &tokio_postgres::Transaction<'_>,
    org: Uuid,
    search: &str,
    offset: u32,
    limit: i64,
) -> Result<Vec<ProjectCard>, ApiError> {
    let rows = tx
        .query(
            "SELECT id, slug, name, default_locale, cardinality(locales), updated_at
         FROM projects
         WHERE organization_id = $1 AND (
             $2 = '' OR strpos(lower(name), lower($2)) > 0 OR strpos(lower(slug), lower($2)) > 0
         )
         ORDER BY name, id LIMIT $3 OFFSET $4",
            &[&org, &search, &limit, &i64::from(offset)],
        )
        .await?;

    rows.iter()
        .map(|row| {
            Ok(ProjectCard {
                id: row.try_get(0)?,
                slug: row.try_get(1)?,
                name: row.try_get(2)?,
                default_locale: row.try_get(3)?,
                locale_count: row.try_get(4)?,
                updated_at: row.try_get(5)?,
            })
        })
        .collect()
}

#[derive(Deserialize, Default)]
#[serde(default)]
pub(super) struct ProjectFilter {
    q: String,
    offset: u32,
}

#[derive(Serialize, schemars::JsonSchema)]
pub(super) struct ProjectList {
    items: Vec<ProjectCard>,
    next_offset: Option<u32>,
}

pub(super) async fn list(
    State(c): State<App>,
    Extension(s): Extension<Session>,
    Path(id): Path<Uuid>,
    Query(filter): Query<ProjectFilter>,
) -> Reply<ProjectList> {
    let mut db = c.db.get().await?;
    let tx = db.transaction().await?;
    access::require(&tx, &s, id, Role::Viewer).await?;
    let mut items = project_cards(
        &tx,
        id,
        filter.q.trim(),
        filter.offset,
        PAGE_SIZE as i64 + 1,
    )
    .await?;
    let next_offset = page_end(&mut items, filter.offset);
    tx.commit().await?;
    Ok(Json(ProjectList { items, next_offset }))
}

async fn organization(
    State(c): State<App>,
    Extension(s): Extension<Session>,
    Path(id): Path<Uuid>,
) -> Reply<OrganizationSummary> {
    let mut db = c.db.get().await?;
    let tx = db.transaction().await?;
    let access = access::require(&tx, &s, id, Role::Viewer).await?;

    let row = tx.query_one(
        "SELECT name, slug,
            (SELECT count(*) FROM projects WHERE organization_id=$1),
            (SELECT count(*) FROM organization_access a
             WHERE a.organization_id=$1 AND (a.effective IS NOT NULL OR a.disabled)),
            CASE WHEN $2 THEN (SELECT count(*) FROM access_rules WHERE organization_id=$1 AND enabled)
                 ELSE 0 END
         FROM organizations WHERE id=$1",
        &[&id, &(access.role == Role::Owner)],
    ).await?;

    let projects = project_cards(&tx, id, "", 0, 5).await?;
    tx.commit().await?;

    Ok(Json(OrganizationSummary {
        id,
        name: row.try_get(0)?,
        slug: row.try_get(1)?,
        role: access.role,
        policy_version: access.policy_version,
        project_count: row.try_get(2)?,
        member_count: row.try_get(3)?,
        rule_count: row.try_get(4)?,
        projects,
    }))
}

async fn project(
    State(c): State<App>,
    Extension(s): Extension<Session>,
    Path(id): Path<Uuid>,
) -> Reply<ProjectOverview> {
    let mut db = c.db.get().await?;
    let tx = db.transaction().await?;
    let missing = || ApiError::new(404, "PROJECT_NOT_FOUND", "项目不存在");
    let org: Uuid = tx
        .query_opt("SELECT organization_id FROM projects WHERE id = $1", &[&id])
        .await?
        .ok_or_else(missing)?
        .try_get(0)?;
    let a = access::require(&tx, &s, org, Role::Viewer).await?;

    let row = tx
        .query_opt(
            include_str!("overview.sql"),
            &[&id, &org, &(a.role >= Role::Maintainer)],
        )
        .await?
        .ok_or_else(missing)?;
    let statistics = row.try_get::<_, DbJson<ProjectStatistics>>(0)?.0;
    let (_, lobby) = crate::content::lobby::health(&*tx, id).await?;

    tx.commit().await?;

    Ok(Json(ProjectOverview {
        statistics,
        role: a.role,
        lobby,
    }))
}

#[derive(Serialize, schemars::JsonSchema)]
pub(super) struct Memberships {
    members: Vec<access::Member>,
    rules: Option<Vec<access::Rule>>,
    policy_version: i64,
    next_offset: Option<u32>,
}

async fn members(
    State(c): State<App>,
    Extension(s): Extension<Session>,
    Path(id): Path<Uuid>,
    Query(filter): Query<access::DirectoryFilter>,
) -> Reply<Memberships> {
    let mut db = c.db.get().await?;
    let tx = db.transaction().await?;
    let role = access::require(&tx, &s, id, Role::Viewer).await?;

    let mut members = Vec::new();
    let mut rules = None;
    let limit = PAGE_SIZE as i64 + 1;
    let next_offset =
        match filter.list {
            access::Directory::Members => {
                members = access::members(&tx, &s, id, &filter, limit).await?;
                page_end(&mut members, filter.offset)
            }
            access::Directory::Rules if role.role == Role::Owner => {
                if filter.kind.as_deref().is_some_and(|kind| {
                    !matches!(kind, "github_user" | "github_team" | "github_org")
                }) {
                    return Err(ApiError::invalid("kind"));
                }
                let mut items = access::rules(&tx, &s, id, &filter, limit).await?;
                let next = page_end(&mut items, filter.offset);
                rules = Some(items);
                next
            }
            access::Directory::Rules => None,
        };
    tx.commit().await?;

    Ok(Json(Memberships {
        members,
        rules,
        policy_version: role.policy_version,
        next_offset,
    }))
}

#[derive(Serialize, Deserialize, schemars::JsonSchema)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
#[schemars(rename = "AccessEdit")]
enum Edit {
    AddMember {
        github_id: i64,
        role: Role,
    },
    SetMember {
        identity: Uuid,
        role: Option<Role>,
        disabled: bool,
    },
    AddRule {
        target: Target,
        role: Role,
    },
    DeleteRule {
        id: Uuid,
    },
}

fn member_level(before: &MemberState, role: Option<Role>, disabled: bool) -> Level {
    let status_changed = before.disabled != disabled;
    let owner = Some(Role::Owner);

    if (before.role == owner) != (role == owner)
        || (status_changed && (before.owner_grant || role == owner))
    {
        return Level::Critical;
    }

    if role > before.role || (before.disabled && !disabled) {
        return Level::Sensitive;
    }

    Level::Normal
}

impl Edit {
    async fn level(&self, manager: &Manager<'_, '_>, require_all: bool) -> Result<Level, ApiError> {
        Ok(match self {
            Self::AddMember { github_id, role } => {
                let before = manager.github_member(*github_id).await?;
                member_level(&before, Some(*role), false)
            }
            Self::SetMember {
                identity,
                role,
                disabled,
            } => {
                let before = manager.member_state(*identity, false).await?;
                member_level(&before, *role, *disabled)
            }
            Self::AddRule {
                role: Role::Owner, ..
            } => Level::Critical,
            Self::AddRule { .. } => Level::Sensitive,
            Self::DeleteRule { id } => match manager.rule_removal(*id, require_all).await? {
                (Role::Owner, _) => Level::Critical,
                (_, true) => Level::Sensitive,
                (_, false) => Level::Normal,
            },
        })
    }
}

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
#[schemars(rename = "ChangeAccess")]
pub(super) struct Change {
    edit: Edit,
    policy_version: i64,
    #[schemars(with = "Option<serde_json::Value>")]
    proof: Option<PublicKeyCredential>,
}

async fn change_access(
    State(c): State<App>,
    Extension(s): Extension<Session>,
    Path(id): Path<Uuid>,
    Json(d): Json<Change>,
) -> Reply {
    let require_all = c.options.require_all_rules;
    let level = {
        let mut db = c.db.get().await?;
        let tx = db.transaction().await?;
        let manager = access::manage(&tx, &s, id, d.policy_version).await?;
        let level = d.edit.level(&manager, require_all).await?;
        tx.commit().await?;
        level
    };

    let payload = serde_json::to_vec(&d.edit).map_err(|_| ApiError::invalid("edit"))?;
    let expected = d.policy_version.to_string();

    let command = Command {
        organization: id,
        action: "organization.access",
        target: id,
        payload: &payload,
        if_match: Some(&expected),
    };

    let approval = match c
        .passkeys
        .authorize_level(&c.db, &s, &command, d.proof.as_ref(), Role::Owner, level)
        .await?
    {
        Step::Confirm(options) => return super::actions::confirmation(options, level, &c),
        Step::Ready(approval) => approval,
    };

    let mut db = c.db.get().await?;
    let tx = db.transaction().await?;
    let manager = approval.consume(&tx, &s, &command).await?;

    if require_all && matches!(d.edit, Edit::DeleteRule { .. }) {
        // The login predicate includes enabled rules from other organizations.
        tx.batch_execute("LOCK TABLE access_rules IN SHARE ROW EXCLUSIVE MODE")
            .await?;
    }

    if manager.access.policy_version != d.policy_version
        || d.edit.level(&manager, require_all).await? != level
    {
        return Err(ApiError::new(
            409,
            "POLICY_CHANGED",
            "组织权限已变更，请刷新后重试",
        ));
    }

    let target = match d.edit {
        Edit::AddMember { github_id, role } => manager.add_member(github_id, role).await?,
        Edit::SetMember {
            identity,
            role,
            disabled,
        } => {
            manager.set_member(identity, role, disabled).await?;
            identity
        }
        Edit::AddRule { target, role } => manager.create_rule(target, role).await?,
        Edit::DeleteRule { id } => {
            manager.delete_rule(id).await?;
            id
        }
    };

    tx.commit().await?;

    Ok(Json(json!({"status": "ready", "id": target})))
}

async fn audit(
    State(c): State<App>,
    Extension(s): Extension<Session>,
    Path(id): Path<Uuid>,
    Query(query): Query<access::AuditQuery>,
) -> Reply<access::AuditPage> {
    let mut db = c.db.get().await?;
    let tx = db.transaction().await?;
    let page = access::list_audit(&tx, &s, id, &query).await?;

    tx.commit().await?;

    Ok(Json(page))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::console::tests::console;

    #[test]
    fn member_changes_preserve_the_highest_required_level() {
        let mut before = MemberState::default();
        assert_eq!(
            member_level(&before, Some(Role::Viewer), false),
            Level::Sensitive
        );

        before.role = Some(Role::Editor);
        assert_eq!(
            member_level(&before, Some(Role::Viewer), false),
            Level::Normal
        );
        assert_eq!(member_level(&before, before.role, true), Level::Normal);
        assert_eq!(
            member_level(&before, Some(Role::Maintainer), true),
            Level::Sensitive
        );
        assert_eq!(
            member_level(&before, Some(Role::Owner), true),
            Level::Critical
        );

        before.disabled = true;
        assert_eq!(
            member_level(&before, Some(Role::Viewer), false),
            Level::Sensitive
        );

        before.owner_grant = true;
        assert_eq!(
            member_level(&before, Some(Role::Viewer), false),
            Level::Critical
        );
        assert_eq!(member_level(&before, before.role, true), Level::Normal);
    }

    async fn seed(tx: &tokio_postgres::Transaction<'_>) -> (Uuid, Uuid) {
        tx.batch_execute(
            "INSERT INTO identities (github_id, login) VALUES (71, 'manager'), (72, 'teammate');
             INSERT INTO sessions (identity_id) SELECT id FROM identities;
             INSERT INTO organizations (slug) VALUES ('lab');
             INSERT INTO memberships (organization_id, identity_id, role)
             SELECT o.id, i.id, CASE WHEN i.github_id = 71 THEN 'owner'::access_role ELSE 'editor' END
             FROM organizations o CROSS JOIN identities i;
             INSERT INTO access_rules (organization_id, kind, org_slug, role)
             SELECT id, 'github_org', 'team', 'owner' FROM organizations;
             INSERT INTO access_rules (organization_id, kind, github_id, role)
             SELECT id, 'github_user', 71, 'viewer' FROM organizations;
             INSERT INTO access_grants (organization_id, identity_id, rule_id)
             SELECT r.organization_id, i.id, r.id FROM access_rules r CROSS JOIN identities i
             WHERE r.role = 'owner' AND i.github_id = 72;",
        )
        .await
        .unwrap();

        let row = tx
            .query_one(
                "SELECT organization_id, identity_id FROM access_grants",
                &[],
            )
            .await
            .unwrap();
        (row.get(0), row.get(1))
    }

    #[tokio::test]
    #[ignore = "requires APIV3_TEST_DATABASE_URL"]
    async fn access_classification_resolves_existing_members_and_indirect_owners() {
        let (_, pool) = console(true).await;
        let mut db = pool.get().await.unwrap();
        let tx = db.transaction().await.unwrap();
        let (org, teammate) = seed(&tx).await;
        let actor = tx
            .query_one(
                "SELECT s.id, s.identity_id FROM sessions s JOIN identities i ON s.identity_id = i.id
                 WHERE i.github_id = 71",
                &[],
            )
            .await
            .unwrap();
        let session = Session {
            id: actor.get(0),
            identity_id: actor.get(1),
            login: "manager".into(),
            github_id: 71,
        };
        let owner_rule = tx
            .query_one("SELECT id FROM access_rules WHERE role = 'owner'", &[])
            .await
            .unwrap()
            .get(0);
        let viewer_rule = tx
            .query_one("SELECT id FROM access_rules WHERE role = 'viewer'", &[])
            .await
            .unwrap()
            .get(0);
        let manager = access::manage(&tx, &session, org, 1).await.unwrap();

        let existing = Edit::AddMember {
            github_id: 71,
            role: Role::Maintainer,
        };
        assert_eq!(
            existing.level(&manager, false).await.unwrap_err().code(),
            "MEMBER_ALREADY_EXISTS"
        );

        let demote = Edit::SetMember {
            identity: session.identity_id,
            role: Some(Role::Maintainer),
            disabled: false,
        };
        assert_eq!(
            demote.level(&manager, false).await.unwrap(),
            Level::Critical
        );

        let disable = Edit::SetMember {
            identity: teammate,
            role: Some(Role::Editor),
            disabled: true,
        };
        assert_eq!(
            disable.level(&manager, false).await.unwrap(),
            Level::Critical
        );

        let owner = Edit::DeleteRule { id: owner_rule };
        let viewer = Edit::DeleteRule { id: viewer_rule };
        assert_eq!(owner.level(&manager, false).await.unwrap(), Level::Critical);
        assert_eq!(viewer.level(&manager, false).await.unwrap(), Level::Normal);
        assert_eq!(
            viewer.level(&manager, true).await.unwrap(),
            Level::Sensitive
        );

        assert_eq!(
            manager
                .add_member(71, Role::Viewer)
                .await
                .unwrap_err()
                .code(),
            "MEMBER_ALREADY_EXISTS"
        );
        assert_eq!(
            access::require(&tx, &session, org, Role::Owner)
                .await
                .unwrap()
                .policy_version,
            1
        );
    }

    #[tokio::test]
    #[ignore = "requires APIV3_TEST_DATABASE_URL"]
    async fn github_refresh_preserves_sudo_until_access_changes_or_actually_lapses() {
        let (_, pool) = console(true).await;
        let mut db = pool.get().await.unwrap();

        for (age, failed, still_member, keep) in [
            (4, false, true, true),
            (4, true, true, true),
            (6, false, true, true),
            (6, true, true, false),
            (31, false, true, false),
            (4, false, false, false),
        ] {
            let tx = db.transaction().await.unwrap();
            let (org, teammate) = seed(&tx).await;

            tx.batch_execute(
                "INSERT INTO sudo_grants (
                     session_id, organization_id, access_version, effective_role, expires_at
                 )
                 SELECT s.id, a.organization_id, a.version, a.effective, now() + interval '15 minutes'
                 FROM sessions s JOIN organization_access a USING (identity_id)",
            )
            .await
            .unwrap();

            let actor = Session {
                id: tx
                    .query_one(
                        "SELECT id FROM sessions WHERE identity_id = $1",
                        &[&teammate],
                    )
                    .await
                    .unwrap()
                    .get(0),
                identity_id: teammate,
                github_id: 72,
                login: "teammate".into(),
            };

            let grants = async || {
                tx.query(
                    "SELECT grant_id, expires_at FROM sudo_grants ORDER BY grant_id",
                    &[],
                )
                .await
                .unwrap()
                .iter()
                .map(|r| {
                    (
                        r.get::<_, Uuid>(0),
                        r.get::<_, chrono::DateTime<chrono::Utc>>(1),
                    )
                })
                .collect::<Vec<_>>()
            };

            let original = grants().await;
            assert_eq!(original.len(), 2);
            assert!(
                access::due_for_refresh(tx.client(), teammate)
                    .await
                    .unwrap()
                    .is_empty()
            );

            tx.execute(
                "UPDATE access_grants SET verified_at = now() - $1::int * interval '1 minute'",
                &[&age],
            )
            .await
            .unwrap();

            let pending = access::due_for_refresh(tx.client(), teammate)
                .await
                .unwrap();
            assert_eq!(pending.len(), 1);
            assert_eq!(pending[0].scope, Some(org));

            if failed {
                access::refresh_failed(&tx, &actor).await.unwrap();
                assert_eq!(grants().await.len(), if keep { 2 } else { 1 });
            }

            let active = still_member.then(|| Target::Organization("team".into()));
            assert!(
                access::apply(&tx, &pending[0], 72, active.as_slice(), false, false)
                    .await
                    .unwrap()
            );

            if keep {
                assert_eq!(grants().await, original);
            } else {
                assert_eq!(grants().await.len(), 1);
                assert!(
                    tx.query_opt(
                        "SELECT 1 FROM sudo_grants WHERE session_id = $1",
                        &[&actor.id]
                    )
                    .await
                    .unwrap()
                    .is_none()
                );
            }
            tx.rollback().await.unwrap();
        }
    }
}
