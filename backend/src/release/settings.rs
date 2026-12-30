use super::{
    Result, conflict, decode, invalid, missing,
    model::{self, Policy, Snapshot, Source},
    sha,
};
use crate::{http::ApiError, storage::valid_digest};
use base64::{Engine, engine::general_purpose::STANDARD};
use chrono::Utc;
use openssl::pkey::{KeyType, PKey};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tokio_postgres::{GenericClient, Transaction};
use uuid::Uuid;

fn stale() -> ApiError {
    conflict("ROW_VERSION_CONFLICT", "发布设置已变更，请重新确认")
}

pub fn blocked() -> ApiError {
    conflict("PLAN_IN_PROGRESS", "此频道已有发布任务")
}

pub async fn editable(tx: &Transaction<'_>, project: Uuid, channel: Option<Uuid>) -> Result<()> {
    if tx
        .query_opt(
            "SELECT id FROM release_plans
             WHERE project_id = $1
               AND ($2::uuid IS NULL OR channel_id = $2)
               AND state NOT IN ('published', 'cancelled', 'failed')
             LIMIT 1",
            &[&project, &channel],
        )
        .await?
        .is_some()
    {
        return Err(blocked());
    }

    Ok(())
}

pub async fn source(db: &impl GenericClient, project: Uuid) -> Result<Source> {
    decode(
        db.query_opt(
            "SELECT profile FROM release_sources WHERE project_id = $1",
            &[&project],
        )
        .await?
        .ok_or_else(|| conflict("BUILD_SOURCE_REQUIRED", "请先关联代码仓库"))?
        .get(0),
    )
}

pub async fn bind(tx: &Transaction<'_>, project: Uuid, revision: i64, src: &Source) -> Result<()> {
    editable(tx, project, None).await?;
    let existing = tx
        .query_opt(
            "SELECT revision, repository_id FROM release_sources WHERE project_id = $1 FOR UPDATE",
            &[&project],
        )
        .await?;
    if existing.as_ref().map_or(0, |r| r.get::<_, i64>(0)) != revision {
        return Err(stale());
    }

    let changed = existing.is_some_and(|row| row.get::<_, i64>(1) != src.repository_id);
    if changed
        && tx
            .query_opt(
                "SELECT FROM active_heads WHERE project_id = $1 LIMIT 1",
                &[&project],
            )
            .await?
            .is_some()
    {
        return Err(conflict(
            "BUILD_PROFILE_INVALID",
            "已生效的项目不能更改仓库身份",
        ));
    }

    tx.execute(
        "INSERT INTO release_sources (project_id, repository_id, profile)
         VALUES ($1, $2, $3)
         ON CONFLICT (project_id) DO UPDATE
         SET
             profile = $3,
             revision = release_sources.revision + 1,
             repository_id = $2,
             updated_at = clock_timestamp()",
        &[&project, &src.repository_id, &json!(src)],
    )
    .await?;

    sync_targets(tx, project, &src.descriptor).await?;

    for (slug, rule) in &src.descriptor.channels {
        tx.execute(
            "INSERT INTO channels (project_id, slug, name)
             VALUES ($1, $2, $3)
             ON CONFLICT (project_id, slug) DO NOTHING",
            &[
                &project,
                &slug,
                &match rule.as_str() {
                    "stable" => "Release",
                    "beta" => "Beta",
                    _ => "Nightly",
                },
            ],
        )
        .await?;
    }

    tx.execute(
        "UPDATE channel_policies
         SET
             enabled = false,
             settings = jsonb_set(settings, '{enabled}', 'false'),
             next_at = NULL,
             revision = revision + 1
         WHERE project_id = $1",
        &[&project],
    )
    .await?;

    Ok(())
}

async fn sync_targets(
    tx: &Transaction<'_>,
    project: Uuid,
    descriptor: &model::Descriptor,
) -> Result<()> {
    let mut targets = descriptor.targets();

    if let Some(linux) = descriptor.platforms.get("linux") {
        for package in linux
            .packages
            .iter()
            .filter(|p| matches!(p.as_str(), "deb" | "rpm"))
        {
            targets.extend(linux.architectures.iter().map(|arch| model::Target {
                platform: "linux".into(),
                arch: arch.clone(),
                package_format: package.clone(),
            }));
        }
    }

    let ids = tx
        .query(
            r#"INSERT INTO project_targets (project_id, platform, arch, package_format, delivery)
           SELECT $1, platform, arch, "packageFormat",
                  CASE WHEN "packageFormat" IN ('rpm', 'deb') THEN 'package_repo' ELSE 'direct' END
           FROM jsonb_to_recordset($2) AS t(platform text, arch text, "packageFormat" text)
           ON CONFLICT (project_id, platform, arch, package_format)
           DO UPDATE SET delivery = EXCLUDED.delivery
           RETURNING id"#,
            &[&project, &json!(targets)],
        )
        .await?
        .into_iter()
        .map(|row| row.get::<_, Uuid>(0))
        .collect::<Vec<_>>();

    tx.execute(
        "DELETE FROM policy_targets WHERE project_id = $1 AND target_id <> ALL($2)",
        &[&project, &ids],
    )
    .await?;
    tx.execute(
        "DELETE FROM project_targets WHERE project_id = $1 AND id <> ALL($2)",
        &[&project, &ids],
    )
    .await?;

    Ok(())
}

pub async fn policy(
    tx: &Transaction<'_>,
    project: Uuid,
    channel: Uuid,
    revision: i64,
    value: &Policy,
) -> Result<()> {
    editable(tx, project, Some(channel)).await?;
    let source = source(tx, project).await?;

    let row = tx
        .query_opt(
            "SELECT c.slug, cp.revision, cp.settings FROM channels c
             LEFT JOIN channel_policies cp ON cp.channel_id = c.id
             WHERE c.project_id = $1 AND c.id = $2
             FOR UPDATE OF c",
            &[&project, &channel],
        )
        .await?
        .ok_or_else(missing)?;
    if row.get::<_, Option<i64>>(1).unwrap_or(0) != revision {
        return Err(stale());
    }

    let slug: &str = row.get(0);
    value.validate(&source, slug)?;

    if let Some(prev) = row.get::<_, Option<Value>>(2) {
        let prior: Policy = decode(prev)?;
        if value.epoch < prior.epoch
            || value.policy_version < prior.policy_version
            || (value.epoch > prior.epoch && value.policy_version <= prior.policy_version)
        {
            return Err(conflict("POLICY_CHANGED", "密钥代次和策略版本必须保持递增"));
        }
    }

    let next_at = if value.enabled {
        value
            .schedule
            .as_ref()
            .map(|s| s.next(Utc::now()))
            .transpose()?
    } else {
        None
    };

    tx.execute(
        "INSERT INTO channel_policies (
             channel_id, project_id, settings, enabled, scheduled, next_at
         )
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (channel_id) DO UPDATE
         SET
             settings = $3,
             enabled = $4,
             scheduled = $5,
             next_at = $6,
             revision = channel_policies.revision + 1,
             schedule_error = NULL",
        &[
            &channel,
            &project,
            &json!(value),
            &value.enabled,
            &value.schedule.is_some(),
            &next_at,
        ],
    )
    .await?;

    tx.execute(
        "DELETE FROM policy_targets WHERE channel_id = $1",
        &[&channel],
    )
    .await?;

    for t in &value.targets {
        let n = tx
            .execute(
                "INSERT INTO policy_targets (project_id, channel_id, target_id)
                 SELECT project_id, $2, id FROM project_targets
                 WHERE project_id = $1
                   AND platform = $3
                   AND arch = $4
                   AND package_format = $5
                   AND delivery = 'direct'",
                &[&project, &channel, &t.platform, &t.arch, &t.package_format],
            )
            .await?;

        if n != 1 {
            return Err(conflict(
                "BUILD_PROFILE_INVALID",
                "项目目标已变更，请重新关联仓库",
            ));
        }
    }

    Ok(())
}

pub async fn snapshot(db: &impl GenericClient, project: Uuid, channel: Uuid) -> Result<Snapshot> {
    let row = db
        .query_opt(
            "SELECT s.profile, s.revision, c.settings, c.revision, p.settings_revision, h.slug
             FROM release_sources s
             JOIN channel_policies c ON s.project_id = c.project_id
             JOIN projects p ON p.id = c.project_id
             JOIN channels h ON h.id = c.channel_id
             WHERE s.project_id = $1 AND c.channel_id = $2 AND c.enabled",
            &[&project, &channel],
        )
        .await?
        .ok_or_else(|| conflict("AUTOMATION_DISABLED", "请先为此频道配置并启用发布"))?;
    let policy: Policy = decode(row.get(2))?;

    let delivery = crate::publication::delivery::load(db, project)
        .await?
        .1
        .for_policy(&policy);
    delivery.ready(&policy)?;

    let s = Snapshot {
        delivery,
        source: decode(row.get(0))?,
        source_revision: row.get(1),
        policy,
        policy_revision: row.get(3),
        settings_revision: row.get(4),
    };

    s.policy.validate(&s.source, row.get(5))?;
    Ok(s)
}

#[derive(Deserialize, Serialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct SignerKey {
    pub algorithm: String,
    pub spki_base64: String,
    pub token_digest: String,
}

impl SignerKey {
    pub fn verify(&self) -> Result<Value> {
        let err = || invalid("spkiBase64");
        let bytes = STANDARD.decode(&self.spki_base64).map_err(|_| err())?;
        let key = PKey::public_key_from_der(&bytes).map_err(|_| err())?;

        if key.public_key_to_der().map_err(|_| err())? != bytes
            || !valid_digest(&self.token_digest)
            || !match self.algorithm.as_str() {
                "ml-dsa-87" => key.is_a(KeyType::ML_DSA_87),
                "rsa-4096-pss-sha512" => key.is_a(KeyType::RSA) && key.bits() == 4096,
                _ => false,
            }
        {
            return Err(err());
        }

        Ok(json!({
            "algorithm": self.algorithm,
            "spkiBase64": self.spki_base64,
            "keyid": sha(&bytes)
        }))
    }
}

pub async fn enroll_keys(
    tx: &Transaction<'_>,
    project: Uuid,
    channel: Uuid,
    epoch: i64,
    keys: &[SignerKey; 2],
) -> Result<()> {
    editable(tx, project, Some(channel)).await?;
    if epoch <= 0
        || keys[0].algorithm == keys[1].algorithm
        || keys[0].token_digest == keys[1].token_digest
    {
        return Err(invalid("keys"));
    }

    tx.query_opt(
        "SELECT id FROM channels WHERE project_id = $1 AND id = $2 FOR SHARE",
        &[&project, &channel],
    )
    .await?
    .ok_or_else(missing)?;

    for k in keys {
        let public = k.verify()?;
        let ok = tx
            .execute(
                "INSERT INTO signing_identities (
                     project_id, channel_id, epoch, algorithm, key_id, public_key, token_digest
                 )
                 SELECT $1, $2, $3, $4, $5, $6, $7
                 WHERE NOT EXISTS (
                     SELECT FROM signing_identities WHERE channel_id = $2 AND epoch > $3
                 )
                   AND NOT EXISTS (
                       SELECT FROM distribution_keys WHERE key_id = $5 OR token_digest = $7
                   )
                 ON CONFLICT DO NOTHING",
                &[
                    &project,
                    &channel,
                    &epoch,
                    &k.algorithm,
                    &public["keyid"].as_str().unwrap(),
                    &public,
                    &k.token_digest,
                ],
            )
            .await?;

        if ok != 1 {
            return Err(conflict("KEY_CONFLICT", "密钥、令牌或代次已被使用"));
        }
    }

    Ok(())
}

pub async fn add_device(
    tx: &Transaction<'_>,
    project: Uuid,
    identity: Uuid,
    label: &str,
    spki: &str,
    channels: &[Uuid],
) -> Result<Uuid> {
    if label.trim().is_empty()
        || label.len() > 80
        || channels.is_empty()
        || !model::unique(channels)
        || spki.len() > 256
    {
        return Err(invalid("device"));
    }

    let key = model::device_key(spki)?;
    let fingerprint = sha(key.public_key_to_der().map_err(|_| invalid("device"))?);

    let id: Uuid = tx
        .query_opt(
            "INSERT INTO release_devices (project_id, identity_id, label, spki, fingerprint)
             VALUES ($1, $2, $3, $4, $5)
             ON CONFLICT DO NOTHING
             RETURNING id",
            &[&project, &identity, &label.trim(), &spki, &fingerprint],
        )
        .await?
        .ok_or_else(|| conflict("KEY_CONFLICT", "设备已登记"))?
        .get(0);

    for c in channels {
        let n = tx
            .execute(
                "INSERT INTO device_channels (project_id, channel_id, device_id)
                 SELECT $1, id, $3 FROM channels
                 WHERE project_id = $1 AND id = $2",
                &[&project, c, &id],
            )
            .await?;

        if n != 1 {
            return Err(missing());
        }
    }

    Ok(id)
}

pub async fn ready(
    db: &impl GenericClient,
    project: Uuid,
    channel: Uuid,
    policy: &Policy,
    actor: Option<Uuid>,
) -> Result<()> {
    let r = db
        .query_one(
            "SELECT
                 (SELECT count(*) FROM signing_identities WHERE channel_id = $2 AND epoch = $3),
                 EXISTS (
                     SELECT FROM device_channels dc
                     JOIN release_devices d ON d.id = dc.device_id
                     WHERE dc.channel_id = $2 AND d.identity_id = $4 AND d.revoked_at IS NULL
                 ),
                 EXISTS (SELECT FROM mirrors WHERE project_id = $1 AND enabled),
                 EXISTS (SELECT FROM mirrors WHERE project_id = $1 AND required AND NOT enabled),
                 EXISTS (SELECT FROM sparkle_feeds WHERE project_id = $1 AND enabled),
                 (
                     SELECT count(*) FROM package_repositories
                     WHERE project_id = $1 AND enabled AND format = ANY($5)
                 )",
            &[
                &project,
                &channel,
                &policy.epoch,
                &actor,
                &policy.repositories,
            ],
        )
        .await?;

    if r.get::<_, i64>(0) != 2 {
        return Err(conflict(
            "SIGNER_NOT_CONFIGURED",
            "请先登记此频道的两把签名公钥",
        ));
    }

    if policy.schedule.is_none() && !r.get::<_, bool>(1) {
        return Err(conflict("APPROVER_UNKNOWN", "请先授权本机发布设备"));
    }
    if policy.mirrors && (!r.get::<_, bool>(2) || r.get::<_, bool>(3)) {
        return Err(conflict("MIRROR_NOT_CONFIGURED", "请检查必需镜像是否启用"));
    }

    if policy.sparkle && !r.get::<_, bool>(4)
        || r.get::<_, i64>(5) != policy.repositories.len() as i64
    {
        return Err(conflict(
            "DISTRIBUTION_NOT_CONFIGURED",
            "请先配置所选的分发目标",
        ));
    }

    crate::publication::trust::current(db, project, channel).await?;
    Ok(())
}

pub async fn context(tx: &Transaction<'_>, project: Uuid, actor: Uuid) -> Result<Value> {
    let row = tx
        .query_one(
            "SELECT jsonb_build_object(
                 'revision', p.settings_revision,
                 'source', s.profile,
                 'sourceRevision', coalesce(s.revision, 0),
                 'channels', coalesce(
                     (
                         SELECT jsonb_agg(
                             jsonb_build_object(
                                 'id', c.id,
                                 'slug', c.slug,
                                 'name', c.name,
                                 'policy', cp.settings,
                                 'revision', coalesce(cp.revision, 0),
                                 'nextAt', cp.next_at,
                                 'scheduleError', cp.schedule_error,
                                 'keys', coalesce(
                                     (
                                         SELECT jsonb_agg(
                                             jsonb_build_object(
                                                 'epoch', si.epoch, 'key', si.public_key
                                             ) ORDER BY epoch DESC, algorithm
                                         )
                                         FROM signing_identities si
                                         WHERE si.channel_id = c.id
                                     ),
                                     '[]'
                                 )
                             ) ORDER BY c.slug
                         )
                         FROM channels c
                         LEFT JOIN channel_policies cp ON cp.channel_id = c.id
                         WHERE c.project_id = p.id
                     ),
                     '[]'
                 ),
                 'devices', coalesce(
                     (
                         SELECT jsonb_agg(
                             jsonb_build_object(
                                 'id', d.id,
                                 'name', d.label,
                                 'fingerprint', d.fingerprint,
                                 'login', u.login,
                                 'own', d.identity_id = $2,
                                 'channels', (
                                     SELECT jsonb_agg(dc.channel_id) FROM device_channels dc
                                     WHERE dc.device_id = d.id
                                 )
                             )
                         )
                         FROM release_devices d
                         JOIN identities u ON d.identity_id = u.id
                         WHERE d.project_id = p.id AND d.revoked_at IS NULL
                     ),
                     '[]'
                 ),
                 'mirrors', EXISTS (SELECT FROM mirrors WHERE project_id = p.id AND enabled)
                   AND NOT EXISTS (
                       SELECT FROM mirrors WHERE project_id = p.id AND required AND NOT enabled
                   ),
                 'repositories', coalesce(
                     (
                         SELECT jsonb_agg(format) FROM package_repositories
                         WHERE project_id = p.id AND enabled
                     ),
                     '[]'
                 ),
                 'sparkle', EXISTS (
                     SELECT FROM sparkle_feeds WHERE project_id = p.id AND enabled
                 ),
                 'counters', jsonb_build_object(
                     'manual', greatest(
                         coalesce(rc.manual_code, 0),
                         coalesce(
                             (
                                 SELECT max(d.version_code) FROM release_descriptions d
                                 WHERE d.project_id = $1
                                   AND NOT EXISTS (
                                       SELECT FROM release_plans rp
                                       WHERE rp.release_id = d.id AND rp.scheduled
                                   )
                             ),
                             0
                         )
                     ),
                     'mac', coalesce(rc.mac_build, 0)
                 )
             )
             FROM projects p
             LEFT JOIN release_sources s ON p.id = s.project_id
             LEFT JOIN release_counters rc ON p.id = rc.project_id
             WHERE p.id = $1",
            &[&project, &actor],
        )
        .await?;

    Ok(row.get(0))
}
