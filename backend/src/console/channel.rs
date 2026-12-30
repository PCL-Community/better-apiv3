use crate::{
    access::Role,
    release::{
        Result, conflict, invalid,
        model::Policy,
        settings::{self, SignerKey},
    },
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tokio_postgres::Transaction;
use uuid::Uuid;

#[derive(Deserialize, Serialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct ChannelEdit {
    pub channel: Uuid,
    revision: i64,
    project_revision: i64,
    version_rule: String,
    policy: Policy,
    keys: [SignerKey; 2],
    devices: Vec<Device>,
}

#[derive(Deserialize, Serialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Device {
    spki: String,
    github_id: i64,
}

impl ChannelEdit {
    pub(super) async fn save(self, tx: &Transaction<'_>, project: Uuid, org: Uuid) -> Result<Uuid> {
        let channel = self.channel;
        let current: i64 = tx
            .query_one(
                "SELECT settings_revision FROM projects WHERE id = $1",
                &[&project],
            )
            .await?
            .get(0);

        if current != self.project_revision {
            return Err(conflict(
                "ROW_VERSION_CONFLICT",
                "发布设置已变更，请重新确认",
            ));
        }

        if !matches!(self.version_rule.as_str(), "semver" | "beta" | "custom") {
            return Err(invalid("versionRule"));
        }
        if self.devices.len() > 64
            || self.policy.enabled && self.policy.schedule.is_none() && self.devices.is_empty()
        {
            return Err(invalid("devices"));
        }

        settings::policy(tx, project, channel, self.revision, &self.policy).await?;
        tx.execute(
            "UPDATE channel_policies SET version_rule = $2 WHERE channel_id = $1",
            &[&channel, &self.version_rule],
        )
        .await?;

        self.store_keys(tx, project).await?;
        self.assign_devices(tx, project, org).await?;

        Ok(channel)
    }

    async fn store_keys(&self, tx: &Transaction<'_>, project: Uuid) -> Result<()> {
        let epoch = self.policy.epoch;
        let current = tx
            .query(
                "SELECT algorithm, public_key, token_digest FROM signing_identities
                 WHERE project_id = $1 AND channel_id = $2 AND epoch = $3
                 FOR UPDATE",
                &[&project, &self.channel, &epoch],
            )
            .await?;
        if current.is_empty() {
            return settings::enroll_keys(tx, project, self.channel, epoch, &self.keys).await;
        }

        if self.keys[0].algorithm == self.keys[1].algorithm || current.len() != 2 {
            return Err(invalid("keys"));
        }

        for key in &self.keys {
            let public = key.verify()?;
            let row = current
                .iter()
                .find(|row| row.get::<_, Value>("public_key") == public)
                .ok_or_else(|| conflict("KEY_CONFLICT", "更换公钥时请提高密钥代次"))?;

            if row.get::<_, &str>("token_digest") == key.token_digest {
                continue;
            }

            let changed = tx
                .execute(
                    "UPDATE signing_identities SET token_digest = $4
                     WHERE channel_id = $1
                       AND epoch = $2
                       AND algorithm = $3
                       AND NOT EXISTS (SELECT FROM distribution_keys WHERE token_digest = $4)
                       AND NOT EXISTS (SELECT FROM signing_identities WHERE token_digest = $4)",
                    &[&self.channel, &epoch, &key.algorithm, &key.token_digest],
                )
                .await?;

            if changed != 1 {
                return Err(conflict("KEY_CONFLICT", "签名令牌已被使用"));
            }
        }

        Ok(())
    }

    async fn assign_devices(&self, tx: &Transaction<'_>, project: Uuid, org: Uuid) -> Result<()> {
        let mut assigned = Vec::<Uuid>::with_capacity(self.devices.len());

        for device in &self.devices {
            let user = tx
                .query_opt(
                    "SELECT i.id, i.login FROM identities i
                     JOIN organization_access a ON a.identity_id = i.id
                     WHERE i.github_id = $1
                       AND a.organization_id = $2
                       AND a.effective >= 'maintainer'",
                    &[&device.github_id, &org],
                )
                .await?
                .ok_or_else(|| invalid("githubId"))?;
            let actor: Uuid = user.get("id");

            let existing = tx
                .query_opt(
                    "SELECT id FROM release_devices
                     WHERE project_id = $1
                       AND identity_id = $2
                       AND spki = $3
                       AND revoked_at IS NULL",
                    &[&project, &actor, &device.spki],
                )
                .await?;

            let id = if let Some(row) = existing {
                let id: Uuid = row.get(0);
                tx.execute(
                    "INSERT INTO device_channels (project_id, channel_id, device_id)
                     VALUES ($1, $2, $3)
                     ON CONFLICT DO NOTHING",
                    &[&project, &self.channel, &id],
                )
                .await?;

                id
            } else {
                settings::add_device(
                    tx,
                    project,
                    actor,
                    user.get("login"),
                    &device.spki,
                    &[self.channel],
                )
                .await?
            };

            if assigned.contains(&id) {
                return Err(invalid("devices"));
            }

            assigned.push(id);
        }

        tx.execute(
            "DELETE FROM device_channels
             WHERE project_id = $1 AND channel_id = $2 AND NOT device_id = ANY($3)",
            &[&project, &self.channel, &assigned],
        )
        .await?;

        Ok(())
    }
}

pub(super) async fn describe(
    tx: &Transaction<'_>,
    project: Uuid,
    role: Role,
    data: &mut Value,
) -> Result<()> {
    let summary: Value = tx
        .query_one(
            include_str!("channel.sql"),
            &[&project, &(role == Role::Owner)],
        )
        .await?
        .get(0);

    for name in [
        "orgId",
        "organization",
        "project",
        "targets",
        "members",
        "heads",
    ] {
        data[name] = summary[name].clone();
    }

    if let Some(channels) = data["channels"].as_array_mut() {
        for channel in channels {
            let id = channel["id"].as_str().ok_or_else(|| invalid("channel"))?;
            let status = &summary["status"][id];

            for name in ["versionRule", "busy", "lastCommit", "hashes"] {
                channel[name] = status[name].clone();
            }
        }
    }

    if let Some(devices) = data["devices"].as_array_mut() {
        devices.retain(|d| d["channels"].is_array() && (role == Role::Owner || d["own"] == true));
        for device in devices {
            let id = device["id"].as_str().ok_or_else(|| invalid("device"))?;
            let detail = &summary["devices"][id];
            device["spki"] = detail["spki"].clone();
            device["githubId"] = detail["githubId"].clone();
        }
    }

    if role < Role::Maintainer {
        data["devices"] = json!([]);
    }

    Ok(())
}
