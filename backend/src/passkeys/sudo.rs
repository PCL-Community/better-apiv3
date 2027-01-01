use super::{Result, changed};
use crate::{access::Access, identity::Session};
use serde::Serialize;
use tokio_postgres::Transaction;
use uuid::Uuid;

#[derive(Serialize, schemars::JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct SudoStatus {
    pub remaining_seconds: i32,
    pub timeout_minutes: u16,
}

pub(super) struct Grant {
    pub id: Uuid,
    remaining: i32,
}

pub(super) async fn active(
    tx: &Transaction<'_>,
    session: &Session,
    org: Uuid,
    access: &Access,
) -> Result<Option<Grant>> {
    let row = tx
        .query_opt(
            "SELECT g.grant_id, ceil(extract(epoch FROM
                 least(g.expires_at, s.created_at + interval '12 hours') - clock_timestamp()
             ))::int AS remaining
             FROM sudo_grants g JOIN sessions s ON s.id = g.session_id
             WHERE g.session_id = $1 AND g.organization_id = $2
               AND s.expires_at > clock_timestamp()
               AND g.access_version = $3 AND g.effective_role = $4::text::access_role",
            &[
                &session.id,
                &org,
                &access.access_version,
                &access.role.as_str(),
            ],
        )
        .await?;

    Ok(row
        .map(|r| Grant {
            id: r.get(0),
            remaining: r.get(1),
        })
        .filter(|g| g.remaining > 0))
}

pub async fn status(
    tx: &Transaction<'_>,
    session: &Session,
    org: Uuid,
    access: &Access,
    timeout_minutes: u16,
) -> Result<SudoStatus> {
    let grant = active(tx, session, org, access).await?;

    Ok(SudoStatus {
        remaining_seconds: grant.map_or(0, |g| g.remaining),
        timeout_minutes,
    })
}

async fn record(tx: &Transaction<'_>, session: &Session, org: Uuid, action: &str) -> Result<()> {
    tx.execute(
        "INSERT INTO audit_events (actor_id, organization_id, action, target_id)
         VALUES ($1, $2, $3, $2)",
        &[&session.identity_id, &org, &action],
    )
    .await?;

    Ok(())
}

pub(super) async fn begin(
    tx: &Transaction<'_>,
    session: &Session,
    org: Uuid,
    access: &Access,
    timeout: u16,
) -> Result<Uuid> {
    let id = tx.query_opt(
        "INSERT INTO sudo_grants (session_id, organization_id, access_version, effective_role, expires_at)
         SELECT id, $2, $3, $4::text::access_role,
                least(statement_timestamp() + $5::int * interval '1 minute', created_at + interval '12 hours')
         FROM sessions WHERE id = $1 AND expires_at > statement_timestamp()
           AND created_at + interval '12 hours' > statement_timestamp()
         ON CONFLICT (session_id, organization_id) DO UPDATE SET
             access_version = excluded.access_version, effective_role = excluded.effective_role,
             verified_at = excluded.verified_at, expires_at = excluded.expires_at, grant_id = excluded.grant_id
         WHERE sudo_grants.expires_at <= clock_timestamp()
            OR sudo_grants.access_version <> excluded.access_version
            OR sudo_grants.effective_role <> excluded.effective_role
         RETURNING grant_id",
        &[&session.id, &org, &access.access_version, &access.role.as_str(), &i32::from(timeout)],
    ).await?.ok_or_else(changed)?.try_get(0)?;

    record(tx, session, org, "security.sudo_started").await?;
    Ok(id)
}

pub async fn end(tx: &Transaction<'_>, session: &Session, org: Uuid) -> Result<()> {
    tx.execute(
        "DELETE FROM passkey_challenges WHERE session_id = $1 AND sudo_organization = $2",
        &[&session.id, &org],
    )
    .await?;

    let removed = tx
        .execute(
            "DELETE FROM sudo_grants WHERE session_id = $1 AND organization_id = $2",
            &[&session.id, &org],
        )
        .await?;

    if removed > 0 {
        record(tx, session, org, "security.sudo_ended").await?;
    }
    Ok(())
}

pub(crate) async fn revoke_access(
    tx: &Transaction<'_>,
    org: Uuid,
    affected: &[Uuid],
) -> Result<()> {
    tx.execute(
        "DELETE FROM sudo_grants WHERE organization_id = $1
         AND session_id IN (SELECT id FROM sessions WHERE identity_id = ANY($2))",
        &[&org, &affected],
    )
    .await?;

    tx.execute(
        "DELETE FROM passkey_challenges WHERE sudo_organization = $1
         AND session_id IN (SELECT id FROM sessions WHERE identity_id = ANY($2))",
        &[&org, &affected],
    )
    .await?;

    Ok(())
}

pub(crate) async fn security_changed(tx: &Transaction<'_>, identity: Uuid) -> Result<()> {
    tx.execute(
        "DELETE FROM sudo_grants WHERE session_id IN (SELECT id FROM sessions WHERE identity_id = $1)",
        &[&identity],
    ).await?;
    tx.execute(
        "DELETE FROM passkey_challenges WHERE session_id IN (SELECT id FROM sessions WHERE identity_id = $1)",
        &[&identity],
    ).await?;

    Ok(())
}
