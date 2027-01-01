use crate::{
    http::ApiError,
    identity::{Session, lock_session},
};
use chrono::{DateTime, Utc};
use deadpool_postgres::Pool;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::BTreeSet;
use tokio_postgres::{Client, GenericClient, Row, Transaction};
use uuid::Uuid;

type Result<T> = std::result::Result<T, ApiError>;

#[derive(
    Clone, Copy, Debug, Eq, Ord, PartialOrd, PartialEq, Serialize, Deserialize, schemars::JsonSchema,
)]
#[serde(rename_all = "lowercase")]
pub enum Role {
    Viewer,
    Editor,
    Maintainer,
    Owner,
}

impl Role {
    pub(crate) fn as_str(self) -> &'static str {
        match self {
            Self::Viewer => "viewer",
            Self::Editor => "editor",
            Self::Maintainer => "maintainer",
            Self::Owner => "owner",
        }
    }

    fn parse(value: &str) -> Result<Self> {
        match value {
            "viewer" => Ok(Self::Viewer),
            "editor" => Ok(Self::Editor),
            "maintainer" => Ok(Self::Maintainer),
            "owner" => Ok(Self::Owner),
            _ => Err(ApiError::new(500, "INVALID_ROLE", "无法识别权限配置")),
        }
    }
}

#[derive(Clone, Copy, Debug, Serialize)]
pub struct Access {
    pub role: Role,
    pub policy_version: i64,
    pub access_version: i64,
    pub publish_revoked_at_version: i64,
}

#[derive(Debug, Serialize, schemars::JsonSchema)]
pub struct Organization {
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
    pub id: Uuid,
    pub slug: String,
    pub name: String,
    pub role: Role,
    pub policy_version: i64,
}

fn missing() -> ApiError {
    ApiError::new(404, "ORGANIZATION_NOT_FOUND", "组织不存在")
}

fn unknown_account() -> ApiError {
    ApiError::new(
        404,
        "GITHUB_ACCOUNT_NOT_FOUND",
        "该 GitHub 账号还没有登录过",
    )
}

fn last_owner() -> ApiError {
    ApiError::new(409, "LAST_OWNER", "请为组织保留至少一名所有者")
}

pub async fn list(db: &Client, identity: Uuid) -> Result<Vec<Organization>> {
    let rows = db
        .query(
            "SELECT
                 o.id, o.name, o.slug, o.policy_version, o.created_at, o.updated_at,
                 a.effective::text
             FROM organization_access a
             JOIN organizations o ON a.organization_id = o.id
             WHERE a.identity_id = $1 AND a.effective IS NOT NULL
             ORDER BY o.name, o.id",
            &[&identity],
        )
        .await?;

    rows.iter()
        .map(|row| {
            Ok(Organization {
                created_at: row.try_get("created_at")?,
                updated_at: row.try_get("updated_at")?,
                id: row.try_get("id")?,
                name: row.try_get("name")?,
                slug: row.try_get("slug")?,
                role: Role::parse(row.try_get("effective")?)?,
                policy_version: row.try_get("policy_version")?,
            })
        })
        .collect()
}

async fn locked(
    tx: &Transaction<'_>,
    session: &Session,
    organization: Uuid,
    required: Role,
    exclusive: bool,
) -> Result<Access> {
    let sql = if exclusive {
        "SELECT policy_version FROM organizations WHERE id = $1 FOR UPDATE"
    } else {
        "SELECT policy_version FROM organizations WHERE id = $1 FOR SHARE"
    };

    let policy_version = tx
        .query_opt(sql, &[&organization])
        .await?
        .ok_or_else(missing)?
        .try_get(0)?;

    lock_session(tx, session).await?;
    let row = tx
        .query_opt(
            "SELECT effective::text, stale::text, version, publish_revoked_at_version
             FROM organization_access
             WHERE organization_id = $1 AND identity_id = $2",
            &[&organization, &session.identity_id],
        )
        .await?
        .ok_or_else(missing)?;

    let effective = row
        .try_get::<_, Option<&str>>("effective")?
        .map(Role::parse)
        .transpose()?;
    let stale = row
        .try_get::<_, Option<&str>>("stale")?
        .map(Role::parse)
        .transpose()?;

    if effective < Some(required) {
        if stale >= Some(required) {
            return Err(ApiError::new(
                503,
                "GRANT_REFRESH_REQUIRED",
                "需要重新验证 GitHub 组织权限，请重试",
            ));
        }

        if effective.is_none() {
            return Err(missing());
        }

        return Err(ApiError::new(
            403,
            "INSUFFICIENT_ROLE",
            "当前角色无法执行此操作",
        ));
    }

    Ok(Access {
        role: effective.ok_or_else(missing)?,
        policy_version,
        access_version: row.try_get("version")?,
        publish_revoked_at_version: row.try_get("publish_revoked_at_version")?,
    })
}

pub async fn require(
    tx: &Transaction<'_>,
    session: &Session,
    organization: Uuid,
    required: Role,
) -> Result<Access> {
    locked(tx, session, organization, required, false).await
}

pub struct Manager<'a, 'db> {
    pub access: Access,
    tx: &'a Transaction<'db>,
    actor: Uuid,
    organization: Uuid,
}

pub async fn manage<'a, 'db>(
    tx: &'a Transaction<'db>,
    session: &Session,
    organization: Uuid,
    expected_policy_version: i64,
) -> Result<Manager<'a, 'db>> {
    let access = locked(tx, session, organization, Role::Owner, true).await?;
    if access.policy_version != expected_policy_version {
        return Err(ApiError::new(
            409,
            "POLICY_CHANGED",
            "组织权限已变更，请刷新后重试",
        ));
    }

    Ok(Manager {
        access,
        tx,
        actor: session.identity_id,
        organization,
    })
}

async fn audit(
    tx: &Transaction<'_>,
    actor: Option<Uuid>,
    organization: Uuid,
    action: &str,
    target: Uuid,
    details: Value,
) -> Result<()> {
    tx.execute(
        "INSERT INTO audit_events (actor_id, organization_id, action, target_id, details)
         VALUES ($1, $2, $3, $4, $5)",
        &[&actor, &organization, &action, &target, &details],
    )
    .await?;

    Ok(())
}

async fn changed(tx: &Transaction<'_>, org: Uuid, affected: &[Uuid]) -> Result<()> {
    tx.execute(
        "UPDATE organizations SET policy_version = policy_version + 1 WHERE id = $1",
        &[&org],
    )
    .await?;

    if !affected.is_empty() {
        tx.execute(
            "UPDATE memberships m
             SET
                 version = m.version + 1,
                 publish_revoked_at_version = CASE
                     WHEN a.effective >= 'maintainer' THEN m.publish_revoked_at_version
                     ELSE m.version + 1
                 END
             FROM organization_access a
             WHERE m.organization_id = $1
               AND m.identity_id = ANY($2)
               AND a.organization_id = m.organization_id
               AND a.identity_id = m.identity_id",
            &[&org, &affected],
        )
        .await?;

        crate::passkeys::sudo::revoke_access(tx, org, affected).await?;
    }

    tx.query_one("SELECT pg_notify('apiv3_access', $1)", &[&org.to_string()])
        .await?;

    Ok(())
}

async fn revoke_orphans(tx: &Transaction<'_>, affected: &[Uuid]) -> Result<()> {
    if affected.is_empty() {
        return Ok(());
    }

    tx.query(
        "SELECT pg_advisory_xact_lock(hashtextextended(id::text, 63815)) FROM identities
         WHERE id = ANY($1)
         ORDER BY id",
        &[&affected],
    )
    .await?;

    tx.execute(
        "DELETE FROM sessions s
         WHERE s.identity_id = ANY($1)
           AND NOT EXISTS (
               SELECT 1 FROM organization_access a
               WHERE a.identity_id = s.identity_id AND a.effective IS NOT NULL
           )",
        &[&affected],
    )
    .await?;

    Ok(())
}

async fn account(tx: &Transaction<'_>, github_id: i64) -> Result<Uuid> {
    let row = tx
        .query_opt(
            "SELECT id FROM identities WHERE github_id = $1",
            &[&github_id],
        )
        .await?
        .ok_or_else(unknown_account)?;

    Ok(row.try_get(0)?)
}

pub async fn bootstrap_owner(
    db: &Pool,
    github_id: i64,
    org_slug: &str,
    name: &str,
) -> Result<Uuid> {
    let name = name.trim();
    if !(1..=63).contains(&org_slug.len())
        || org_slug.starts_with('-')
        || org_slug.ends_with('-')
        || !org_slug
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
        || !(1..=100).contains(&name.encode_utf16().count())
        || name.contains('\0')
    {
        return Err(ApiError::invalid("organization"));
    }

    let mut client = db.get().await?;
    let tx = client.transaction().await?;
    let identity = account(&tx, github_id).await?;

    let org: Uuid = tx
        .query_one(
            "INSERT INTO organizations (slug, name)
             VALUES ($1, $2)
             ON CONFLICT (slug) DO UPDATE SET name = EXCLUDED.name
             RETURNING id",
            &[&org_slug, &name],
        )
        .await?
        .try_get(0)?;

    tx.execute(
        "INSERT INTO memberships (organization_id, identity_id, role)
         VALUES ($1, $2, 'owner')
         ON CONFLICT (organization_id, identity_id) DO UPDATE
         SET role = 'owner', disabled = false",
        &[&org, &identity],
    )
    .await?;

    changed(&tx, org, &[identity]).await?;
    audit(
        &tx,
        Some(identity),
        org,
        "organization.bootstrap_owner",
        org,
        json!({"githubId": github_id, "organizationSlug": org_slug}),
    )
    .await?;

    tx.commit().await?;
    Ok(org)
}

#[derive(
    Clone, Debug, Hash, Eq, PartialEq, Ord, PartialOrd, Serialize, Deserialize, schemars::JsonSchema,
)]
#[serde(rename_all = "snake_case")]
#[schemars(rename = "AccessTarget")]
pub enum Target {
    User(i64),
    Organization(String),
    Team(String, String),
}

impl Target {
    fn read(row: &Row) -> Result<Self> {
        match row.try_get::<_, &str>("kind")? {
            "github_user" => Ok(Self::User(row.try_get("github_id")?)),
            "github_org" => Ok(Self::Organization(row.try_get("org_slug")?)),
            "github_team" => Ok(Self::Team(
                row.try_get("org_slug")?,
                row.try_get("team_slug")?,
            )),
            _ => Err(ApiError::new(500, "INVALID_RULE", "无法识别登录规则")),
        }
    }

    fn matches(&self, github: i64, active: &[Target]) -> bool {
        match self {
            Self::User(id) => github == *id,
            Self::Organization(org) => active.iter().any(|target| {
                matches!(target, Self::Organization(value) if value.eq_ignore_ascii_case(org))
            }),
            Self::Team(org, team) => active.iter().any(|target| {
                matches!(
                    target,
                    Self::Team(o, t) if o.eq_ignore_ascii_case(org) && t.eq_ignore_ascii_case(team)
                )
            }),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, schemars::JsonSchema)]
pub struct Rule {
    pub id: Uuid,
    pub organization_id: Option<Uuid>,
    pub target: Target,
    pub role: Option<Role>,
    pub created_at: DateTime<Utc>,
}

impl Rule {
    fn read(row: &Row) -> Result<Self> {
        Ok(Self {
            id: row.try_get("id")?,
            organization_id: row.try_get("organization_id")?,
            target: Target::read(row)?,
            created_at: row.try_get("created_at")?,
            role: row
                .try_get::<_, Option<&str>>("role")?
                .map(Role::parse)
                .transpose()?,
        })
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct Observation {
    rule: Rule,
    policy: Option<i64>,
    version: Option<i64>,
    verified: Option<DateTime<Utc>>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Snapshot {
    identity: Uuid,
    pub scope: Option<Uuid>,
    rules: Vec<Observation>,
}

impl Snapshot {
    pub fn targets(&self) -> Vec<Target> {
        self.rules
            .iter()
            .map(|item| item.rule.target.clone())
            .collect::<BTreeSet<_>>()
            .into_iter()
            .collect()
    }
}

async fn observe(db: &impl GenericClient, identity: Uuid, scope: Option<Uuid>) -> Result<Snapshot> {
    let rows = db
        .query(
            "SELECT
                 r.id, r.organization_id, r.kind, r.github_id, r.org_slug, r.team_slug,
                 r.role::text, r.created_at, o.policy_version, m.version, g.verified_at
             FROM access_rules r
             LEFT JOIN organizations o ON r.organization_id = o.id
             LEFT JOIN memberships m ON m.organization_id = r.organization_id
               AND m.identity_id = $1
             LEFT JOIN access_grants g ON g.organization_id = r.organization_id
               AND g.identity_id = $1
               AND g.rule_id = r.id
             WHERE r.enabled
               AND ($2::uuid IS NULL OR (r.organization_id = $2 AND g.rule_id IS NOT NULL))
             ORDER BY r.id",
            &[&identity, &scope],
        )
        .await?;

    let mut rules = Vec::with_capacity(rows.len());
    for row in rows {
        rules.push(Observation {
            rule: Rule::read(&row)?,
            policy: row.try_get("policy_version")?,
            version: row.try_get("version")?,
            verified: row.try_get("verified_at")?,
        });
    }

    Ok(Snapshot {
        identity,
        scope,
        rules,
    })
}

pub async fn snapshot(db: &Client, identity: Uuid, scope: Option<Uuid>) -> Result<Snapshot> {
    observe(db, identity, scope).await
}

pub async fn due_for_refresh(db: &Client, identity: Uuid) -> Result<Vec<Snapshot>> {
    let rows = db
        .query(
            "SELECT DISTINCT g.organization_id
             FROM access_grants g
             JOIN access_rules r ON r.id = g.rule_id AND r.organization_id = g.organization_id
             JOIN memberships m ON m.organization_id = g.organization_id AND m.identity_id = g.identity_id
             WHERE g.identity_id = $1 AND r.enabled AND NOT m.disabled
               AND r.kind <> 'github_user'
               AND g.verified_at <= statement_timestamp() - interval '4 minutes'
             ORDER BY g.organization_id",
            &[&identity],
        )
        .await?;

    let mut snapshots = Vec::with_capacity(rows.len());
    for row in rows {
        snapshots.push(snapshot(db, identity, Some(row.try_get(0)?)).await?);
    }

    Ok(snapshots)
}

pub(crate) async fn refresh_failed(tx: &Transaction<'_>, session: &Session) -> Result<()> {
    lock_session(tx, session).await?;

    let affected = tx
        .query(
            "SELECT organization_id FROM organization_access
             WHERE identity_id = $1 AND stale IS NOT NULL
               AND (effective IS NULL OR stale > effective)",
            &[&session.identity_id],
        )
        .await?;

    for row in affected {
        crate::passkeys::sudo::revoke_access(tx, row.get(0), &[session.identity_id]).await?;
    }

    Ok(())
}

/// Persist the result of a successful GitHub membership lookup. On a lookup
/// failure keep the previous observation and let its verified time age out.
pub async fn apply(
    tx: &Transaction<'_>,
    before: &Snapshot,
    github_id: i64,
    active: &[Target],
    allowlisted: bool,
    all: bool,
) -> Result<bool> {
    let identity = before.identity;
    let mut organizations: BTreeSet<Uuid> = before
        .rules
        .iter()
        .filter_map(|r| r.rule.organization_id)
        .collect();

    if let Some(org) = before.scope {
        organizations.insert(org);
    } else {
        for row in tx
            .query(
                "SELECT DISTINCT organization_id FROM access_grants WHERE identity_id = $1",
                &[&identity],
            )
            .await?
        {
            organizations.insert(row.try_get("organization_id")?);
        }
    }

    let ids: Vec<_> = organizations.into_iter().collect();
    tx.query(
        "SELECT id FROM organizations WHERE id = ANY($1) ORDER BY id FOR UPDATE",
        &[&ids],
    )
    .await?;

    let user = tx
        .query_opt(
            "SELECT github_id FROM identities WHERE id = $1 FOR UPDATE",
            &[&identity],
        )
        .await?
        .ok_or_else(unknown_account)?;

    if &observe(tx, identity, before.scope).await? != before {
        return Err(ApiError::new(
            503,
            "ACCESS_RULES_CHANGED",
            "登录规则已变更，请重试",
        ));
    }

    let matched: Vec<_> = before
        .rules
        .iter()
        .map(|r| &r.rule)
        .filter(|r| r.target.matches(github_id, active))
        .collect();
    let same_user = user.try_get::<_, i64>("github_id")? == github_id;

    let eligible = same_user
        && (before.scope.is_some()
            || allowlisted
            || (!matched.is_empty() && (!all || matched.len() == before.rules.len())));
    let mut removed = false;

    for org in ids {
        let desired: Vec<_> = matched
            .iter()
            .filter(|r| eligible && r.organization_id == Some(org))
            .map(|r| r.id)
            .collect();

        let previous = tx
            .query(
                "SELECT rule_id FROM access_grants
                 WHERE organization_id = $1 AND identity_id = $2
                 ORDER BY rule_id",
                &[&org, &identity],
            )
            .await?
            .iter()
            .map(|row| row.try_get::<_, Uuid>(0))
            .collect::<std::result::Result<Vec<_>, _>>()?;

        if previous == desired {
            if !previous.is_empty() {
                // A successful refresh can bridge the read-only grace period, but not a fully expired grant.
                let expired: bool = tx
                    .query_one(
                        "WITH refreshed AS (
                             UPDATE access_grants SET verified_at = statement_timestamp()
                             WHERE organization_id = $1 AND identity_id = $2
                         )
                         SELECT EXISTS (
                             SELECT 1 FROM granted_roles g
                             JOIN organization_access a USING (organization_id, identity_id)
                             WHERE g.organization_id = $1 AND g.identity_id = $2
                               AND NOT a.disabled AND g.current_role_name IS NULL
                               AND (a.effective IS NULL OR g.stale_role > a.effective)
                         )",
                        &[&org, &identity],
                    )
                    .await?
                    .try_get(0)?;

                if expired {
                    crate::passkeys::sudo::revoke_access(tx, org, &[identity]).await?;
                }
            }

            continue;
        }

        removed |= previous.iter().any(|id| !desired.contains(id));

        tx.execute(
            "INSERT INTO memberships (organization_id, identity_id)
             VALUES ($1, $2)
             ON CONFLICT DO NOTHING",
            &[&org, &identity],
        )
        .await?;

        tx.execute(
            "DELETE FROM access_grants WHERE organization_id = $1 AND identity_id = $2",
            &[&org, &identity],
        )
        .await?;

        if !desired.is_empty() {
            tx.execute(
                "INSERT INTO access_grants (organization_id, identity_id, rule_id)
                 SELECT $1, $2, unnest($3::uuid[])",
                &[&org, &identity, &desired],
            )
            .await?;
        }

        changed(tx, org, &[identity]).await?;
        audit(
            tx,
            None,
            org,
            "organization.grants_synced",
            identity,
            json!({"previous": previous, "current": desired}),
        )
        .await?;
    }

    if removed {
        revoke_orphans(tx, &[identity]).await?;
    }

    if let Some(org) = before.scope {
        return Ok(same_user
            && tx
                .query_opt(
                    "SELECT 1 FROM organization_access
                     WHERE organization_id = $1 AND identity_id = $2 AND effective IS NOT NULL",
                    &[&org, &identity],
                )
                .await?
                .is_some());
    }

    Ok(eligible)
}

fn slug(raw: String) -> Result<String> {
    let value = raw.trim().to_ascii_lowercase();
    if !(1..=100).contains(&value.len())
        || !value
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b"_-.".contains(&b))
        || value == "."
        || value == ".."
    {
        return Err(ApiError::invalid("target"));
    }

    Ok(value)
}

#[derive(Default)]
pub(crate) struct MemberState {
    pub role: Option<Role>,
    pub disabled: bool,
    pub owner_grant: bool,
    effective: Option<Role>,
}

impl Manager<'_, '_> {
    pub async fn add_member(self, github_id: i64, role: Role) -> Result<Uuid> {
        let target = account(self.tx, github_id).await?;
        self.member(target, Some(role), false, true).await?;
        Ok(target)
    }

    pub async fn set_member(
        self,
        identity: Uuid,
        role: Option<Role>,
        disabled: bool,
    ) -> Result<()> {
        self.member(identity, role, disabled, false).await
    }

    pub(crate) async fn github_member(&self, github_id: i64) -> Result<MemberState> {
        self.member_state(account(self.tx, github_id).await?, true)
            .await
    }

    pub(crate) async fn member_state(&self, id: Uuid, add: bool) -> Result<MemberState> {
        let previous = self
            .tx
            .query_opt(
                "SELECT role::text, disabled, effective::text,
                        EXISTS (
                            SELECT 1 FROM granted_roles g
                            WHERE g.organization_id = $1 AND g.identity_id = $2
                              AND (g.current_role_name = 'owner' OR g.stale_role = 'owner')
                        ) AS owner_grant
                 FROM organization_access a
                 WHERE organization_id = $1
                   AND identity_id = $2
                   AND (
                       role IS NOT NULL
                         OR disabled
                         OR EXISTS (
                             SELECT 1 FROM access_grants g
                             WHERE g.organization_id = $1 AND g.identity_id = $2
                         )
                   )",
                &[&self.organization, &id],
            )
            .await?;

        let Some(row) = previous else {
            if add {
                return Ok(MemberState::default());
            }

            return Err(ApiError::new(404, "USER_NOT_FOUND", "成员不属于当前组织"));
        };

        if add
            && (row.get::<_, bool>("disabled") || row.get::<_, Option<&str>>("effective").is_some())
        {
            return Err(ApiError::new(
                409,
                "MEMBER_ALREADY_EXISTS",
                "此账号已是组织成员，请在成员列表中修改角色或恢复访问",
            ));
        }

        Ok(MemberState {
            role: row
                .try_get::<_, Option<&str>>("role")?
                .map(Role::parse)
                .transpose()?,
            disabled: row.try_get("disabled")?,
            owner_grant: row.try_get("owner_grant")?,
            effective: row
                .try_get::<_, Option<&str>>("effective")?
                .map(Role::parse)
                .transpose()?,
        })
    }

    async fn member(self, id: Uuid, role: Option<Role>, disabled: bool, add: bool) -> Result<()> {
        let org = self.organization;
        let previous = self.member_state(id, add).await?;
        if previous.role == role && previous.disabled == disabled {
            return Ok(());
        }

        let old = previous.effective;
        if old == Some(Role::Owner) && (disabled || role != Some(Role::Owner)) {
            let retained = self
                .tx
                .query_opt(
                    "SELECT 1 FROM organization_access
                     WHERE organization_id = $1 AND identity_id <> $2 AND effective = 'owner'
                     UNION ALL
                     SELECT 1 FROM granted_roles
                     WHERE organization_id = $1
                       AND identity_id = $2
                       AND NOT $3
                       AND current_role_name = 'owner'
                     LIMIT 1",
                    &[&org, &id, &disabled],
                )
                .await?;

            if retained.is_none() {
                return Err(last_owner());
            }
        }

        self.tx
            .execute(
                "INSERT INTO memberships (organization_id, identity_id, role, disabled)
                 VALUES ($1, $2, $3::text::access_role, $4)
                 ON CONFLICT (organization_id, identity_id) DO UPDATE
                 SET role = EXCLUDED.role, disabled = EXCLUDED.disabled",
                &[&org, &id, &role.map(Role::as_str), &disabled],
            )
            .await?;

        changed(self.tx, org, &[id]).await?;
        let new: Option<String> = self
            .tx
            .query_one(
                "SELECT effective::text FROM organization_access
                 WHERE organization_id = $1 AND identity_id = $2",
                &[&org, &id],
            )
            .await?
            .try_get(0)?;

        if new.is_none() {
            revoke_orphans(self.tx, &[id]).await?;
        }

        let action = if add {
            "organization.member_added"
        } else {
            "organization.member_updated"
        };

        audit(
            self.tx,
            Some(self.actor),
            org,
            action,
            id,
            json!({
                "previousRole": old,
                "nextRole": new,
                "explicitRole": role,
                "disabled": disabled
            }),
        )
        .await
    }

    pub async fn create_rule(self, target: Target, role: Role) -> Result<Uuid> {
        let (kind, user, org, team) = match target {
            Target::User(id) if id > 0 => ("github_user", Some(id), None, None),
            Target::User(_) => return Err(ApiError::invalid("github_id")),
            Target::Organization(o) => ("github_org", None, Some(slug(o)?), None),
            Target::Team(o, t) => ("github_team", None, Some(slug(o)?), Some(slug(t)?)),
        };

        let id = self
            .tx
            .query_one(
                "INSERT INTO access_rules (
                     organization_id, kind, github_id, org_slug, team_slug, role
                 )
                 VALUES ($1, $2, $3, $4, $5, $6::text::access_role)
                 RETURNING id",
                &[
                    &self.organization,
                    &kind,
                    &user,
                    &org,
                    &team,
                    &role.as_str(),
                ],
            )
            .await?
            .try_get("id")?;

        changed(self.tx, self.organization, &[]).await?;
        audit(
            self.tx,
            Some(self.actor),
            self.organization,
            "organization.access_rule_created",
            id,
            json!({
                "kind": kind,
                "githubId": user,
                "org": org,
                "team": team,
                "role": role
            }),
        )
        .await?;

        Ok(id)
    }

    pub(crate) async fn rule_removal(&self, id: Uuid, require_all: bool) -> Result<(Role, bool)> {
        let row = self
            .tx
            .query_opt(
                "SELECT r.role::text,
                        $3 AND r.enabled AND EXISTS (
                            SELECT 1 FROM access_rules other WHERE other.enabled AND other.id <> r.id
                        ) AND NOT EXISTS (
                            SELECT 1 FROM access_rules other
                            WHERE other.enabled AND other.id <> r.id AND other.kind = r.kind
                              AND other.github_id IS NOT DISTINCT FROM r.github_id
                              AND other.org_slug IS NOT DISTINCT FROM r.org_slug
                              AND other.team_slug IS NOT DISTINCT FROM r.team_slug
                        ) AS expands_login
                 FROM access_rules r WHERE r.id = $1 AND r.organization_id = $2",
                &[&id, &self.organization, &require_all],
            )
            .await?
            .ok_or_else(|| ApiError::new(404, "ACCESS_RULE_NOT_FOUND", "登录规则不存在"))?;

        Ok((
            Role::parse(row.try_get("role")?)?,
            row.try_get("expands_login")?,
        ))
    }

    pub async fn delete_rule(self, id: Uuid) -> Result<()> {
        let org = self.organization;
        let row = self
            .tx
            .query_opt(
                "SELECT kind FROM access_rules WHERE id = $1 AND organization_id = $2 FOR UPDATE",
                &[&id, &org],
            )
            .await?
            .ok_or_else(|| ApiError::new(404, "ACCESS_RULE_NOT_FOUND", "登录规则不存在"))?;
        let kind: &str = row.try_get("kind")?;

        if self
            .tx
            .query_opt(
                "SELECT 1 FROM memberships m
                 WHERE m.organization_id = $1
                   AND NOT m.disabled
                   AND (
                       m.role = 'owner'
                         OR EXISTS (
                             SELECT 1 FROM granted_roles g
                             WHERE g.organization_id = m.organization_id
                               AND g.identity_id = m.identity_id
                               AND g.rule_id <> $2
                               AND g.current_role_name = 'owner'
                         )
                   )
                 LIMIT 1",
                &[&org, &id],
            )
            .await?
            .is_none()
        {
            return Err(last_owner());
        }

        let affected = self
            .tx
            .query(
                "SELECT identity_id FROM access_grants
                 WHERE organization_id = $1 AND rule_id = $2
                 ORDER BY identity_id",
                &[&org, &id],
            )
            .await?
            .iter()
            .map(|row| row.try_get(0))
            .collect::<std::result::Result<Vec<Uuid>, _>>()?;

        self.tx
            .execute(
                "DELETE FROM access_rules WHERE organization_id = $1 AND id = $2",
                &[&org, &id],
            )
            .await?;

        changed(self.tx, org, &affected).await?;
        revoke_orphans(self.tx, &affected).await?;

        audit(
            self.tx,
            Some(self.actor),
            org,
            "organization.access_rule_deleted",
            id,
            json!({"kind": kind, "affected": affected.len()}),
        )
        .await
    }
}

#[derive(Debug, Serialize, schemars::JsonSchema)]
pub struct Member {
    pub display_name: String,
    pub email: Option<String>,
    pub avatar: Option<String>,
    pub created_at: DateTime<Utc>,
    pub disabled_at: Option<DateTime<Utc>>,
    pub identity_id: Uuid,
    pub login: String,
    pub explicit_role: Option<Role>,
    pub role: Option<Role>,
    pub grants: Vec<Role>,
    pub disabled: bool,
    pub last_verified_at: Option<DateTime<Utc>>,
}

#[derive(Default, Deserialize)]
#[serde(default)]
pub struct DirectoryFilter {
    pub list: Directory,
    pub q: String,
    pub offset: u32,
    pub role: Option<Role>,
    pub disabled: Option<bool>,
    pub kind: Option<String>,
}

#[derive(Default, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Directory {
    #[default]
    Members,
    Rules,
}

pub async fn members(
    tx: &Transaction<'_>,
    session: &Session,
    organization: Uuid,
    filter: &DirectoryFilter,
    limit: i64,
) -> Result<Vec<Member>> {
    require(tx, session, organization, Role::Viewer).await?;
    let rows = tx
        .query(
            "SELECT
                 a.identity_id, i.login, a.role::text, a.effective::text, a.disabled,
                 coalesce(nullif(i.display_name, ''), i.login) AS display_name, i.email,
                 i.avatar, m.created_at, m.disabled_at,
                 (
                     SELECT max(g.verified_at) FROM access_grants g
                     WHERE g.organization_id = a.organization_id
                       AND g.identity_id = a.identity_id
                 ) AS last_verified_at,
                 ARRAY (
                     SELECT g.current_role_name::text FROM granted_roles g
                     WHERE g.organization_id = a.organization_id
                       AND g.identity_id = a.identity_id
                       AND g.current_role_name IS NOT NULL
                     ORDER BY g.current_role_name DESC
                 ) AS grants
             FROM organization_access a
             JOIN identities i ON i.id = a.identity_id
             JOIN memberships m ON a.organization_id = m.organization_id AND i.id = m.identity_id
             WHERE a.organization_id = $1 AND (a.effective IS NOT NULL OR a.disabled)
             AND ($2 = ''
                 OR strpos(lower(coalesce(nullif(i.display_name,''), i.login)), lower($2))>0
                 OR strpos(lower(coalesce(nullif(i.email,''), '@'||i.login)), lower($2))>0)
             AND ($3::text IS NULL OR a.effective::text=$3)
             AND ($4::boolean IS NULL OR (m.disabled_at IS NOT NULL)=$4)
             ORDER BY a.effective DESC NULLS LAST, i.login, i.id
             LIMIT $5 OFFSET $6",
            &[
                &organization,
                &filter.q.trim(),
                &filter.role.map(Role::as_str),
                &filter.disabled,
                &limit,
                &i64::from(filter.offset),
            ],
        )
        .await?;

    rows.iter()
        .map(|row| {
            Ok(Member {
                display_name: row.try_get("display_name")?,
                email: row.try_get("email")?,
                avatar: row.try_get("avatar")?,
                created_at: row.try_get("created_at")?,
                disabled_at: row.try_get("disabled_at")?,
                identity_id: row.try_get("identity_id")?,
                login: row.try_get("login")?,
                explicit_role: row
                    .try_get::<_, Option<&str>>("role")?
                    .map(Role::parse)
                    .transpose()?,
                role: row
                    .try_get::<_, Option<&str>>("effective")?
                    .map(Role::parse)
                    .transpose()?,
                grants: row
                    .try_get::<_, Vec<&str>>("grants")?
                    .into_iter()
                    .map(Role::parse)
                    .collect::<Result<_>>()?,
                disabled: row.try_get("disabled")?,
                last_verified_at: row.try_get("last_verified_at")?,
            })
        })
        .collect()
}

pub async fn rules(
    tx: &Transaction<'_>,
    session: &Session,
    organization: Uuid,
    filter: &DirectoryFilter,
    limit: i64,
) -> Result<Vec<Rule>> {
    require(tx, session, organization, Role::Owner).await?;
    tx.query(
        "SELECT id, organization_id, kind, github_id, org_slug, team_slug, role::text, created_at
         FROM access_rules
         WHERE organization_id = $1 AND enabled
           AND ($2 = '' OR strpos(lower(coalesce(github_id::text, org_slug||'/'||team_slug, org_slug)), lower($2))>0)
           AND ($3::text IS NULL OR kind=$3)
         ORDER BY created_at, id LIMIT $4 OFFSET $5",
        &[&organization,&filter.q.trim(), &filter.kind, &limit, &i64::from(filter.offset)],
    )
    .await?
    .iter()
    .map(Rule::read)
    .collect()
}

const VISIBLE_EVENTS: &[(&str, &[&str])] = &[
    ("project.created", &["slug", "name"]),
    ("project.updated", &["slug", "name"]),
    ("project.channel_created", &["name"]),
    ("project.channel_updated", &["name"]),
    ("project.channel_deleted", &["name"]),
    ("project.target_created", &[]),
    ("project.target_updated", &[]),
    ("project.target_deleted", &[]),
    ("announcement.created", &[]),
    ("announcement.updated", &[]),
    ("announcement.translation_updated", &["locale"]),
    ("announcement.translation_copied", &["locale"]),
    ("announcement.translation_deleted", &["locale"]),
    ("announcement.published", &[]),
    ("announcement.archived", &[]),
    ("announcement.deleted", &[]),
    ("automation.queued", &["channelId", "version", "mode"]),
    ("automation.cancel", &[]),
    ("automation.pause", &[]),
    ("automation.activate", &["channelId"]),
    ("distribution.activated", &[]),
];

#[derive(Debug, Default, Deserialize)]
pub struct AuditQuery {
    #[serde(rename = "targetType")]
    pub target_type: Option<String>,
    pub actor: Option<Uuid>,
    pub action: Option<String>,
    pub from: Option<DateTime<Utc>>,
    pub to: Option<DateTime<Utc>>,
    pub limit: Option<u8>,
    pub cursor: Option<i64>,
}

#[derive(Debug, Serialize, schemars::JsonSchema)]
pub struct Event {
    pub target_type: Option<String>,
    pub actor_name: Option<String>,
    pub id: i64,
    pub created_at: DateTime<Utc>,
    pub actor_id: Option<Uuid>,
    pub target_id: Option<Uuid>,
    pub action: String,
    #[schemars(with = "std::collections::BTreeMap<String, Value>")]
    pub details: Value,
}

#[derive(Debug, Serialize, schemars::JsonSchema)]
pub struct AuditPage {
    pub items: Vec<Event>,
    pub next_cursor: Option<i64>,
}

pub async fn list_audit(
    tx: &Transaction<'_>,
    session: &Session,
    organization: Uuid,
    query: &AuditQuery,
) -> Result<AuditPage> {
    let limit = i64::from(query.limit.unwrap_or(50));
    if !(1..=100).contains(&limit) {
        return Err(ApiError::invalid("limit"));
    }

    let owner = require(tx, session, organization, Role::Viewer).await?.role == Role::Owner;
    let allowed = VISIBLE_EVENTS.iter().map(|v| v.0).collect::<Vec<_>>();

    let rows = tx
        .query(
            "SELECT
                 id, created_at, actor_id, target_id, action, details, target_type,
                 (
                     SELECT coalesce(nullif(display_name, ''), login) FROM identities
                     WHERE id = actor_id
                 ) AS actor_name
             FROM audit_events
             WHERE ($10::text IS NULL OR target_type = $10)
               AND organization_id = $1
               AND ($2 OR action = ANY($3))
               AND ($4::uuid IS NULL OR actor_id = $4)
               AND ($5::text IS NULL OR action = $5)
               AND ($6::timestamptz IS NULL OR created_at >= $6)
               AND ($7::timestamptz IS NULL OR created_at <= $7)
               AND (
                   $8::bigint IS NULL
                     OR (created_at, id) < (
                         SELECT c.created_at, c.id FROM audit_events c
                         WHERE c.id = $8
                           AND c.organization_id = $1
                           AND ($2 OR c.action = ANY($3))
                     )
               )
             ORDER BY created_at DESC, id DESC LIMIT $9",
            &[
                &organization,
                &owner,
                &allowed,
                &query.actor,
                &query.action,
                &query.from,
                &query.to,
                &query.cursor,
                &(limit + 1),
                &query.target_type,
            ],
        )
        .await?;

    let mut items = Vec::with_capacity(rows.len());
    for row in rows.iter().take(limit as usize) {
        let action: String = row.try_get("action")?;
        let mut details: Value = row.try_get("details")?;

        if !owner {
            let fields = VISIBLE_EVENTS
                .iter()
                .find(|v| v.0 == action)
                .map(|v| v.1)
                .unwrap_or_default();
            let mut visible = serde_json::Map::new();

            for key in fields {
                if let Some(value) = details.get(*key).filter(|v| v.is_string()) {
                    visible.insert((*key).to_owned(), value.clone());
                }
            }

            details = Value::Object(visible);
        }

        items.push(Event {
            actor_name: row.try_get("actor_name")?,
            target_type: row.try_get("target_type")?,
            id: row.try_get("id")?,
            created_at: row.try_get("created_at")?,
            actor_id: row.try_get("actor_id")?,
            target_id: row.try_get("target_id")?,
            action,
            details,
        });
    }

    let next_cursor = if rows.len() > items.len() {
        items.last().map(|item| item.id)
    } else {
        None
    };

    Ok(AuditPage { items, next_cursor })
}
