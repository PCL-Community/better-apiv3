use super::{
    Result, approval, conflict, decode,
    github::{Git, Purpose},
    invalid, missing,
    model::{self, Approval, Baseline, Snapshot},
    settings,
};
use crate::{
    access::Access,
    config::WorkerConfig,
    http::ApiError,
    identity::Session,
    jobs::{self, Lease, Outcome, Priority, Task},
};
use base64::{Engine, engine::general_purpose::STANDARD};
use chrono::{DateTime, TimeDelta, Utc};
use deadpool_postgres::Pool;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::BTreeMap;
use tokio_postgres::{GenericClient, Transaction};
use uuid::Uuid;

fn stale() -> ApiError {
    conflict("DRAFT_STALE", "草稿已修改或已发布，请刷新后重试")
}

pub fn revoked() -> ApiError {
    conflict("APPROVAL_REVOKED", "发布授权已撤销，请重新确认发布")
}

pub fn expired() -> ApiError {
    conflict("APPROVAL_EXPIRED", "发布授权已过期，请重新确认发布")
}

#[derive(Debug, Clone, Deserialize, Serialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Draft {
    pub id: Uuid,
    pub revision: i64,
    pub version: String,
    pub version_code: Option<i32>,
    pub channel_id: Uuid,
    pub translations: BTreeMap<String, String>,
    pub locales: Vec<String>,
}

pub async fn save(tx: &Transaction<'_>, project: Uuid, user: Uuid, d: &Draft) -> Result<i64> {
    let row = tx
        .query_opt(
            "SELECT p.locales FROM projects p
             JOIN channels c ON p.id = c.project_id
             WHERE p.id = $1 AND c.id = $2
             FOR NO KEY UPDATE OF p",
            &[&project, &d.channel_id],
        )
        .await?
        .ok_or_else(missing)?;
    let locales: Vec<String> = row.get(0);

    let mut translations = json!(d.translations);
    if d.revision > 0 {
        let prior = tx
            .query_opt(
                "SELECT translations FROM release_drafts
                 WHERE project_id = $1 AND id = $2 AND revision = $3
                 FOR UPDATE",
                &[&project, &d.id, &d.revision],
            )
            .await?
            .ok_or_else(stale)?;
        let stored: BTreeMap<String, String> = decode(prior.get(0))?;

        for (language, text) in stored {
            if !locales.contains(&language) {
                translations[language] = Value::String(text);
            }
        }
    }

    if locales != d.locales
        || d.translations.iter().any(|(k, v)| {
            !locales.contains(k) || v.encode_utf16().count() > 32768 || v.contains('\0')
        })
        || d.version.trim().len() > 64
        || d.version.contains(char::is_control)
        || d.version_code.is_some_and(|v| v < 1)
        || translations.to_string().encode_utf16().count() > 80000
    {
        return Err(conflict("DRAFT_INVALID", "请检查版本号和更新说明的语言"));
    }

    if d.revision == 0 {
        tx.query_opt(
            "INSERT INTO release_drafts (
                 id, project_id, channel_id, version, version_code, translations, creator
             )
             SELECT $1, $2, $3, $4, $5, $6, $7
             WHERE NOT EXISTS (SELECT FROM release_plans WHERE draft_id = $1)
             ON CONFLICT DO NOTHING
             RETURNING revision",
            &[
                &d.id,
                &project,
                &d.channel_id,
                &d.version.trim(),
                &d.version_code,
                &translations,
                &user,
            ],
        )
        .await?
        .ok_or_else(stale)?;

        Ok(1)
    } else {
        let row = tx
            .query_opt(
                "UPDATE release_drafts
                 SET
                     channel_id = $3,
                     version = $4,
                     version_code = $5,
                     translations = $6,
                     revision = revision + 1,
                     updated_at = clock_timestamp()
                 WHERE id = $1 AND project_id = $2 AND revision = $7
                 RETURNING revision",
                &[
                    &d.id,
                    &project,
                    &d.channel_id,
                    &d.version.trim(),
                    &d.version_code,
                    &translations,
                    &d.revision,
                ],
            )
            .await?
            .ok_or_else(stale)?;

        tx.execute(
            "DELETE FROM release_proposals WHERE draft_id = $1",
            &[&d.id],
        )
        .await?;

        Ok(row.get(0))
    }
}

pub async fn discard(tx: &Transaction<'_>, project: Uuid, id: Uuid, revision: i64) -> Result<()> {
    if tx
        .execute(
            "DELETE FROM release_drafts WHERE project_id = $1 AND id = $2 AND revision = $3",
            &[&project, &id, &revision],
        )
        .await?
        != 1
    {
        return Err(stale());
    }

    Ok(())
}

pub async fn draft(db: &impl GenericClient, project: Uuid, id: Uuid) -> Result<Draft> {
    let r = db
        .query_opt(
            "SELECT d.*, p.locales FROM release_drafts d
             JOIN projects p ON p.id = d.project_id
             WHERE d.project_id = $1 AND d.id = $2",
            &[&project, &id],
        )
        .await?
        .ok_or_else(stale)?;
    let locales: Vec<String> = r.get("locales");
    let mut translations: BTreeMap<String, String> = decode(r.get("translations"))?;

    translations.retain(|language, _| locales.contains(language));

    Ok(Draft {
        id,
        revision: r.get("revision"),
        version: r.get("version"),
        version_code: r.get("version_code"),
        channel_id: r.get("channel_id"),
        translations,
        locales,
    })
}

async fn counters(
    db: &impl GenericClient,
    project: Uuid,
    s: &Snapshot,
) -> Result<(i32, Option<i32>)> {
    let row = db
        .query_one(
            "SELECT
                 greatest(
                     $2::int,
                     coalesce(
                         (SELECT manual_code FROM release_counters WHERE project_id = $1), 0
                     ),
                     coalesce(
                         (
                             SELECT max(d.version_code) FROM release_descriptions d
                             WHERE d.project_id = $1
                               AND NOT EXISTS (
                                   SELECT FROM release_plans p
                                   WHERE p.release_id = d.id AND p.scheduled
                               )
                         ),
                         0
                     )
                 ),
                 greatest(
                     $2::int, 10000,
                     coalesce((SELECT mac_build FROM release_counters WHERE project_id = $1), 0)
                 )",
            &[&project, &s.source.baseline.code],
        )
        .await?;

    let overflow = || invalid("versionCode");
    let next = row.get::<_, i32>(0).checked_add(1).ok_or_else(overflow)?;

    let mac = if s.policy.sparkle {
        Some(row.get::<_, i32>(1).checked_add(1).ok_or_else(overflow)?)
    } else {
        None
    };

    Ok((next, mac))
}

pub fn head_payload(envelope: &[u8]) -> Result<Value> {
    let err = || conflict("BASELINE_UNAVAILABLE", "当前版本的签名声明无效");
    let head: Value = serde_json::from_slice(envelope).map_err(|_| err())?;
    let payload = STANDARD
        .decode(head["payload"].as_str().ok_or_else(err)?)
        .map_err(|_| err())?;

    serde_json::from_slice(&payload).map_err(|_| err())
}

async fn baseline(
    db: &impl GenericClient,
    project: Uuid,
    channel: Uuid,
    repo: i64,
) -> Result<Option<(Uuid, Baseline)>> {
    let Some(row) = db
        .query_opt(
            "SELECT
                 d.id, d.version, d.version_code, h.action, h.envelope, h.delegation_digest,
                 (
                     SELECT digest FROM delegations
                     WHERE project_id = $1
                     ORDER BY revision DESC LIMIT 1
                 ) AS latest
             FROM channel_heads h
             JOIN release_descriptions d ON d.id = h.release_id
             JOIN release_plans p ON p.id = d.id
             WHERE h.project_id = $1
               AND h.channel_id <> $2
               AND p.repository_id = $3
               AND NOT p.scheduled
               AND p.published_at IS NOT NULL
               AND d.version ~ '^[0-9]+[.][0-9]+[.][0-9]+$'
             ORDER BY d.version_code DESC LIMIT 1",
            &[&project, &channel, &repo],
        )
        .await?
    else {
        return Ok(None);
    };

    let payload = head_payload(row.get("envelope"))?;
    if row.get::<_, &str>("action") == "pause"
        || payload["expiresAt"]
            .as_str()
            .and_then(|v| v.parse::<DateTime<Utc>>().ok())
            .is_none_or(|t| t <= Utc::now())
    {
        return Err(conflict("BASELINE_UNAVAILABLE", "正式版已暂停或签名已过期"));
    }

    if row.get::<_, Option<&str>>("delegation_digest") != row.get::<_, Option<&str>>("latest") {
        return Err(conflict("BASELINE_ROTATING", "正式版的授权正在切换"));
    }

    Ok(Some((
        row.get("id"),
        Baseline {
            base: row.get("version"),
            code: row.get("version_code"),
        },
    )))
}

fn order(v: &str) -> Option<(u32, u32, u32, u64)> {
    let (v, beta) = match v.split_once("-beta.") {
        Some((v, b)) => (v, b.parse().ok()?),
        None => (v, u64::MAX),
    };
    let mut parts = v.split('.');

    Some((
        parts.next()?.parse().ok()?,
        parts.next()?.parse().ok()?,
        parts.next()?.parse().ok()?,
        beta,
    ))
}

struct Proposal<'a> {
    project: Uuid,
    channel: Uuid,
    actor: Option<Uuid>,
    draft: Option<&'a Draft>,
    source_version: Option<Baseline>,
    snapshot: Snapshot,
    commit: String,
}

async fn propose(tx: &Transaction<'_>, args: Proposal<'_>) -> Result<Approval> {
    let Proposal {
        project,
        channel,
        actor,
        draft,
        source_version,
        snapshot,
        commit,
    } = args;

    settings::editable(tx, project, Some(channel)).await?;
    let row = tx
        .query_one(
            "SELECT
                 p.slug, p.organization_id, o.slug AS organization, c.slug AS channel,
                 p.default_locale, p.locales, cp.version_rule
             FROM projects p
             JOIN organizations o ON o.id = p.organization_id
             JOIN channels c ON c.project_id = p.id
             JOIN channel_policies cp ON cp.channel_id = c.id
             WHERE p.id = $1 AND c.id = $2",
            &[&project, &channel],
        )
        .await?;
    let slug: &str = row.get("channel");

    let policy = &snapshot.policy;
    let source = &snapshot.source;
    settings::ready(tx, project, channel, policy, actor).await?;

    let (next, mac_build_number) = counters(tx, project, &snapshot).await?;
    let (version, version_code, translations, changes, baseline_release) =
        match (draft, &policy.schedule) {
            (Some(draft), None) => {
                let rule = source
                    .descriptor
                    .channels
                    .get(slug)
                    .map(String::as_str)
                    .unwrap_or_else(|| match row.get::<_, &str>("version_rule") {
                        "semver" => "stable",
                        rule => rule,
                    });
                let code = draft.version_code.unwrap_or(next);

                if code < next || !model::valid_version(&draft.version, rule) {
                    return Err(conflict("DRAFT_INVALID", "请检查版本名称和递增的版本码"));
                }

                let default: &str = row.get("default_locale");
                let locales: Vec<String> = row.get("locales");

                if draft.translations.keys().any(|k| !locales.contains(k))
                    || draft
                        .translations
                        .get(default)
                        .is_none_or(|v| v.trim().is_empty())
                {
                    return Err(conflict("DRAFT_INVALID", "请填写默认语言的更新说明"));
                }

                if !policy.repositories.is_empty()
                    && let Some(p) = tx
                        .query_opt(
                            "SELECT d.version FROM channel_heads h
                             JOIN release_descriptions d ON d.id = h.release_id
                             WHERE h.channel_id = $1",
                            &[&channel],
                        )
                        .await?
                    && let (Some(before), Some(after)) = (order(p.get(0)), order(&draft.version))
                    && before >= after
                {
                    return Err(conflict("REPOSITORY_VERSION_ORDER", "软件源版本必须递增"));
                }

                (
                    draft.version.clone(),
                    code,
                    draft.translations.clone(),
                    draft.translations[default].clone(),
                    None,
                )
            }
            (None, Some(schedule)) => {
                let stable = baseline(tx, project, channel, source.repository_id).await?;
                let release = stable.as_ref().map(|v| v.0);
                let version = stable
                    .map(|v| v.1)
                    .or(source_version)
                    .ok_or_else(|| conflict("BASELINE_ROTATING", "版本基准已变更"))?;
                let changes = format!("Commit {commit}");

                (
                    format!("{}-{}.{}", version.base, schedule.suffix, &commit[..12]),
                    version.code,
                    BTreeMap::from([(row.get("default_locale"), changes.clone())]),
                    changes,
                    release,
                )
            }
            _ => return Err(invalid("channel")),
        };

    let issued_at = Utc::now();

    Ok(Approval {
        id: Uuid::new_v4(),
        org_id: row.get("organization_id"),
        organization: row.get("organization"),
        project_id: project,
        project: row.get("slug"),
        channel_id: channel,
        channel: slug.into(),
        repository_id: source.repository_id,
        repository: source.repository.clone(),
        branch: source.branch.clone(),
        workflow: source.descriptor.build.workflow.clone(),
        commit,
        version,
        version_code,
        mac_build_number,
        baseline_release,
        translations,
        draft_revision: draft.map(|d| d.revision),
        changes,
        snapshot,
        issued_at,
        expires_at: issued_at + TimeDelta::hours(2),
    })
}

pub async fn prepare(
    pool: &Pool,
    git: &Git,
    session: &Session,
    project: Uuid,
    id: Uuid,
    revision: i64,
) -> Result<String> {
    let d = draft(&**pool.get().await?, project, id).await?;
    if d.revision != revision {
        return Err(stale());
    }

    let snap = settings::snapshot(&**pool.get().await?, project, d.channel_id).await?;
    let commit = git.head(&snap.source).await?;
    git.verify_workflows(&snap.source, &commit).await?;

    let mut c = pool.get().await?;
    let tx = c.transaction().await?;
    let org = tx
        .query_one(
            "SELECT organization_id FROM projects WHERE id = $1",
            &[&project],
        )
        .await?
        .get(0);

    crate::access::require(&tx, session, org, crate::access::Role::Maintainer).await?;
    tx.query_one(
        "SELECT id FROM projects WHERE id = $1 FOR NO KEY UPDATE",
        &[&project],
    )
    .await?;

    if snapshot_changed(&tx, project, d.channel_id, &snap).await?
        || draft(&*tx, project, id).await?.revision != revision
    {
        return Err(stale());
    }

    let proposal = propose(
        &tx,
        Proposal {
            project,
            channel: d.channel_id,
            actor: Some(session.identity_id),
            draft: Some(&d),
            source_version: None,
            snapshot: snap,
            commit,
        },
    )
    .await?;

    let body = serde_json::to_string(&proposal).map_err(|_| invalid("approval"))?;
    tx.execute(
        "INSERT INTO release_proposals (
             id, project_id, draft_id, revision, actor, body, expires_at
         )
         VALUES ($1, $2, $3, $4, $5, $6, clock_timestamp() + interval '10 minutes')
         ON CONFLICT (draft_id, revision, actor) DO UPDATE
         SET id = $1, body = $6, expires_at = excluded.expires_at",
        &[
            &proposal.id,
            &project,
            &id,
            &revision,
            &session.identity_id,
            &body.as_bytes(),
        ],
    )
    .await?;

    tx.commit().await?;
    Ok(body)
}

async fn snapshot_changed(
    tx: &Transaction<'_>,
    project: Uuid,
    channel: Uuid,
    snapshot: &Snapshot,
) -> Result<bool> {
    Ok(settings::snapshot(tx, project, channel).await? != *snapshot)
}

#[derive(Deserialize, Serialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Publish {
    pub proposal: Uuid,
    pub device: Uuid,
    pub signature: String,
}

struct Author {
    actor: Uuid,
    version: i64,
    device: Uuid,
    signature: Vec<u8>,
    draft: Uuid,
}

pub async fn publish(
    tx: &Transaction<'_>,
    cfg: &WorkerConfig,
    project: Uuid,
    actor: Uuid,
    access: Access,
    request: &Publish,
) -> Result<Uuid> {
    if let Some(r) = tx
        .query_opt(
            "SELECT id FROM release_plans
             WHERE project_id = $1 AND id = $2 AND approved_by = $3 AND device_id = $4",
            &[&project, &request.proposal, &actor, &request.device],
        )
        .await?
    {
        return Ok(r.get(0));
    }

    let row = tx
        .query_opt(
            "SELECT draft_id, revision, body FROM release_proposals
             WHERE id = $1 AND project_id = $2 AND actor = $3 AND expires_at > clock_timestamp()
             FOR UPDATE",
            &[&request.proposal, &project, &actor],
        )
        .await?
        .ok_or_else(stale)?;
    let body: &[u8] = row.get("body");
    let a = approval(body)?;

    if a.id != request.proposal
        || a.project_id != project
        || a.scheduled()
        || a.expires_at <= Utc::now()
    {
        return Err(expired());
    }

    let draft_id = row.get("draft_id");
    let d = draft(tx, project, draft_id).await?;

    if d.revision != row.get::<_, i64>("revision")
        || Some(d.revision) != a.draft_revision
        || d.channel_id != a.channel_id
        || snapshot_changed(tx, project, a.channel_id, &a.snapshot).await?
    {
        return Err(stale());
    }

    let device = tx
        .query_opt(
            "SELECT d.spki FROM release_devices d
             JOIN device_channels c ON c.device_id = d.id
             WHERE d.project_id = $1
               AND d.id = $2
               AND d.identity_id = $3
               AND c.channel_id = $4
               AND revoked_at IS NULL
             FOR SHARE OF d, c",
            &[&project, &request.device, &actor, &a.channel_id],
        )
        .await?
        .ok_or_else(revoked)?;

    let signature = STANDARD
        .decode(&request.signature)
        .map_err(|_| invalid("signature"))?;
    model::verify_device(device.get(0), body, &signature)?;
    settings::ready(tx, project, a.channel_id, &a.snapshot.policy, Some(actor)).await?;

    create(
        tx,
        cfg,
        &a,
        body,
        Some(Author {
            actor,
            version: access.access_version,
            device: request.device,
            signature,
            draft: draft_id,
        }),
    )
    .await?;

    discard(tx, project, draft_id, d.revision).await?;
    Ok(a.id)
}

async fn create(
    tx: &Transaction<'_>,
    cfg: &WorkerConfig,
    a: &Approval,
    body: &[u8],
    author: Option<Author>,
) -> Result<()> {
    let project = a.project_id;
    settings::editable(tx, project, Some(a.channel_id)).await?;
    let (next, mac) = counters(tx, project, &a.snapshot).await?;

    if (!a.scheduled() && a.version_code < next) || a.mac_build_number != mac {
        return Err(conflict(
            "DRAFT_STALE",
            "版本码或平台构建号已变更，请重新确认",
        ));
    }

    let code = if a.scheduled() { 0 } else { a.version_code };

    if !a.scheduled()
        && tx
            .query_opt(
                "SELECT FROM release_descriptions d
                 JOIN release_plans p ON p.id = d.id
                 WHERE d.project_id = $1 AND d.version = $2 AND p.state <> 'cancelled'
                 LIMIT 1",
                &[&project, &a.version],
            )
            .await?
            .is_some()
    {
        return Err(conflict("VERSION_EXISTS", "此版本已发布或正在发布"));
    }

    tx.execute(
        "INSERT INTO release_counters (project_id, manual_code, mac_build)
         VALUES ($1, $2, $3)
         ON CONFLICT (project_id) DO UPDATE
         SET
             manual_code = greatest(release_counters.manual_code, $2),
             mac_build = greatest(release_counters.mac_build, $3)",
        &[&project, &code, &mac.unwrap_or(0)],
    )
    .await?;

    tx.execute(
        "INSERT INTO release_descriptions (id, project_id, version, version_code)
         VALUES ($1, $2, $3, $4)",
        &[&a.id, &project, &a.version, &a.version_code],
    )
    .await?;

    for (lang, note) in &a.translations {
        if !note.trim().is_empty() {
            tx.execute(
                "INSERT INTO release_notes (release_id, locale, markdown) VALUES ($1, $2, $3)",
                &[&a.id, lang, note],
            )
            .await?;
        }
    }

    let job = queue(tx, cfg, project, a.id, 1).await?;
    let actor = author.as_ref().map(|u| u.actor);

    tx.execute(
        "INSERT INTO release_plans (
             id, project_id, channel_id, release_id, state, approval, approved_by, device_id,
             approval_sig, access_version, policy_revision, source_revision, config, draft_id,
             commit_sha, scheduled, repository_id, job_id
         )
         VALUES (
             $1, $2, $3, $1, 'queued', $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16
         )",
        &[
            &a.id,
            &project,
            &a.channel_id,
            &body,
            &actor,
            &author.as_ref().map(|u| u.device),
            &author.as_ref().map(|u| u.signature.as_slice()),
            &author.as_ref().map(|u| u.version),
            &a.snapshot.policy_revision,
            &a.snapshot.source_revision,
            &json!(a.snapshot),
            &author.as_ref().map(|u| u.draft),
            &a.commit,
            &a.scheduled(),
            &a.repository_id,
            &job,
        ],
    )
    .await?;

    tx.execute(
        "INSERT INTO build_attempts (plan_id, attempt) VALUES ($1, 1)",
        &[&a.id],
    )
    .await?;

    tx.execute(
        "INSERT INTO audit_events (actor_id, organization_id, action, target_id, details)
         VALUES ($1, $2, 'release.approved', $3, $4)",
        &[
            &actor,
            &a.org_id,
            &a.id,
            &json!({
                "commit": a.commit,
                "version": a.version,
                "channel": a.channel_id,
                "scheduled": a.scheduled()
            }),
        ],
    )
    .await?;

    Ok(())
}

pub async fn queue(
    tx: &Transaction<'_>,
    cfg: &WorkerConfig,
    project: Uuid,
    plan: Uuid,
    attempt: i32,
) -> Result<Uuid> {
    jobs::enqueue(
        tx,
        cfg,
        Task {
            project,
            kind: "release",
            key: &format!("{plan}:{attempt}"),
            payload: json!({"plan": plan, "attempt": attempt}),
            priority: Priority::Release,
            bytes: 0,
        },
    )
    .await
}

pub async fn authorized(tx: &Transaction<'_>, id: Uuid) -> Result<Approval> {
    let data = tx
        .query_opt(
            "SELECT
                 p.approval, p.approved_by, p.device_id, p.approval_sig, p.access_version,
                 p.action, p.published_at,
                 p.policy_revision = cp.revision
                   AND p.source_revision = s.revision
                   AND cp.enabled AS valid
             FROM release_plans p
             JOIN channel_policies cp ON p.channel_id = cp.channel_id
             JOIN release_sources s ON p.project_id = s.project_id
             WHERE p.id = $1
             FOR SHARE OF cp, s",
            &[&id],
        )
        .await?
        .ok_or_else(missing)?;
    let body: &[u8] = data.get("approval");
    let a = approval(body)?;

    if !data.get::<_, bool>("valid") {
        return Err(revoked());
    }
    if data.get::<_, &str>("action") != "publish" {
        return Ok(a);
    }

    if data
        .get::<_, Option<DateTime<Utc>>>("published_at")
        .is_none()
        && a.expires_at <= Utc::now()
    {
        return Err(expired());
    }

    if !a.scheduled() {
        let user = data
            .get::<_, Option<Uuid>>("approved_by")
            .ok_or_else(revoked)?;
        let device = data
            .get::<_, Option<Uuid>>("device_id")
            .ok_or_else(revoked)?;

        let version = data
            .get::<_, Option<i64>>("access_version")
            .ok_or_else(revoked)?;

        let public = tx
            .query_opt(
                "SELECT d.spki FROM release_devices d
                 JOIN device_channels dc ON dc.device_id = d.id
                 JOIN memberships m ON m.identity_id = d.identity_id
                 WHERE m.organization_id = $1
                   AND d.identity_id = $2
                   AND d.id = $3
                   AND d.revoked_at IS NULL
                   AND dc.channel_id = $4
                   AND m.publish_revoked_at_version <= $5
                   AND m.version >= $5
                 FOR SHARE OF d, dc, m",
                &[&a.org_id, &user, &device, &a.channel_id, &version],
            )
            .await?
            .ok_or_else(revoked)?;

        if tx
            .query_opt(
                "SELECT FROM organization_access
                 WHERE organization_id = $1 AND identity_id = $2 AND effective >= 'maintainer'",
                &[&a.org_id, &user],
            )
            .await?
            .is_none()
        {
            return Err(revoked());
        }

        model::verify_device(
            public.get(0),
            body,
            data.get::<_, Option<&[u8]>>("approval_sig")
                .ok_or_else(revoked)?,
        )?;
    } else if data
        .get::<_, Option<DateTime<Utc>>>("published_at")
        .is_none()
    {
        let latest = baseline(tx, a.project_id, a.channel_id, a.repository_id).await?;
        if latest.map(|v| v.0) != a.baseline_release {
            return Err(conflict("BASELINE_ROTATING", "正式版基准已变化"));
        }
    }

    Ok(a)
}

pub async fn due(pool: &Pool, cfg: &WorkerConfig, at: DateTime<Utc>) -> Result<usize> {
    let mut count = 0;
    let mut c = pool.get().await?;
    let due = c
        .query(
            "SELECT project_id, channel_id FROM channel_policies
             WHERE next_at <= $1
             ORDER BY next_at LIMIT 30",
            &[&at],
        )
        .await?;

    for row in due {
        let project: Uuid = row.get(0);
        let channel: Uuid = row.get(1);

        let tx = c.transaction().await?;
        if tx
            .query_opt(
                "SELECT id FROM projects WHERE id = $1 FOR NO KEY UPDATE SKIP LOCKED",
                &[&project],
            )
            .await?
            .is_none()
        {
            continue;
        }

        let Some(r) = tx
            .query_opt(
                "SELECT settings, revision, next_at, last_slot FROM channel_policies
                 WHERE channel_id = $1 AND next_at <= $2
                 FOR UPDATE SKIP LOCKED",
                &[&channel, &at],
            )
            .await?
        else {
            continue;
        };
        let policy: model::Policy = decode(r.get(0))?;

        let schedule = policy.schedule.ok_or_else(missing)?;
        let slot = schedule.slot(r.get(2))?;
        let next = schedule.next(at)?;
        let revision: i64 = r.get(1);

        if r.get::<_, Option<&str>>(3) != Some(&slot) {
            jobs::enqueue(
                &tx,
                cfg,
                Task {
                    project,
                    kind: "nightly",
                    key: &format!("{channel}:{revision}:{slot}"),
                    priority: Priority::Release,
                    payload: json!({"channel": channel, "revision": revision}),
                    bytes: 0,
                },
            )
            .await?;

            count += 1;
        }

        tx.execute(
            "UPDATE channel_policies SET next_at = $2, last_slot = $3 WHERE channel_id = $1",
            &[&channel, &next, &slot],
        )
        .await?;

        tx.commit().await?;
    }

    Ok(count)
}

pub async fn nightly(pool: &Pool, cfg: &WorkerConfig, git: &Git, lease: &Lease) -> Result<()> {
    let project = lease.project;
    let channel: Uuid = decode(lease.payload["channel"].clone())?;

    let s = settings::snapshot(&**pool.get().await?, project, channel).await?;
    if s.policy.schedule.is_none() || lease.payload["revision"] != s.policy_revision {
        return Err(revoked());
    }

    let head = git.head(&s.source).await?;
    let repo = s.source.repository_id;

    let last = pool
        .get()
        .await?
        .query_opt(
            "SELECT commit_sha FROM release_plans
             WHERE channel_id = $1 AND repository_id = $2 AND scheduled AND action = 'publish'
             ORDER BY created_at DESC LIMIT 1",
            &[&channel, &repo],
        )
        .await?;

    if let Some(row) = last {
        let before: &str = row.get(0);
        if before == head {
            let mut c = pool.get().await?;
            let tx = c.transaction().await?;
            lease.finish(&*tx, Outcome::Done).await?;

            tx.execute(
                "UPDATE channel_policies SET schedule_error = NULL
                 WHERE channel_id = $1 AND revision = $2",
                &[&channel, &s.policy_revision],
            )
            .await?;

            tx.commit().await?;
            return Ok(());
        }

        let compare = git
            .request(
                &s.source,
                Purpose::Build,
                reqwest::Method::GET,
                &format!("/compare/{before}...{head}?per_page=1"),
                None,
            )
            .await?;

        if compare["status"] != "ahead" {
            return Err(conflict(
                "UNEXPECTED_COMMIT",
                "分支历史已变更，请检查构建来源",
            ));
        }
    }

    git.verify_workflows(&s.source, &head).await?;
    let source_version = if baseline(&**pool.get().await?, project, channel, repo)
        .await?
        .is_none()
    {
        Some(git.version(&s.source, &head).await?)
    } else {
        None
    };
    let mut c = pool.get().await?;
    let tx = c.transaction().await?;

    tx.query_one(
        "SELECT id FROM projects WHERE id = $1 FOR NO KEY UPDATE",
        &[&project],
    )
    .await?;
    lease.check(&tx).await?;

    if snapshot_changed(&tx, project, channel, &s).await? {
        return Err(revoked());
    }

    if tx
        .query_opt(
            "SELECT FROM release_plans
             WHERE channel_id = $1
               AND repository_id = $2
               AND commit_sha = $3
               AND scheduled
               AND action = 'publish'",
            &[&channel, &repo, &head],
        )
        .await?
        .is_none()
    {
        let a = propose(
            &tx,
            Proposal {
                project,
                channel,
                actor: None,
                draft: None,
                source_version,
                snapshot: s,
                commit: head,
            },
        )
        .await?;

        create(
            &tx,
            cfg,
            &a,
            &serde_json::to_vec(&a).map_err(|_| invalid("proposal"))?,
            None,
        )
        .await?;
    }

    tx.execute(
        "UPDATE channel_policies SET schedule_error = NULL WHERE channel_id = $1",
        &[&channel],
    )
    .await?;

    lease.finish(&*tx, Outcome::Done).await?;

    tx.commit().await?;
    Ok(())
}
