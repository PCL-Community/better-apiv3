use crate::{
    access::Role,
    passkeys::{Level, sudo},
    publication::trust,
    release::{
        Result, conflict, decode, invalid, missing,
        model::Policy,
        settings::{self, SignerKey},
    },
};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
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

fn policy_change(current: &Policy, next: &Policy) -> Level {
    if current.epoch != next.epoch {
        return Level::Critical;
    }

    if current.enabled != next.enabled
        || current.schedule != next.schedule
        || current.policy_version != next.policy_version
        || current.lifetime_hours != next.lifetime_hours
        || current.renew_hours != next.renew_hours
        || current.sparkle != next.sparkle
        || current.github != next.github
        || current.follow_ups != next.follow_ups
    {
        return Level::Sensitive;
    }

    Level::Normal
}

pub(super) async fn policy_level(
    tx: &Transaction<'_>,
    project: Uuid,
    channel: Uuid,
    revision: i64,
    next: &Policy,
) -> Result<Level> {
    let row = tx
        .query_opt(
            "SELECT cp.revision, cp.settings
             FROM channels c
             LEFT JOIN channel_policies cp ON cp.channel_id = c.id
             WHERE c.project_id = $1 AND c.id = $2",
            &[&project, &channel],
        )
        .await?
        .ok_or_else(missing)?;

    if row.get::<_, Option<i64>>(0).unwrap_or(0) != revision {
        return Err(conflict(
            "ROW_VERSION_CONFLICT",
            "发布设置已变更，请重新确认",
        ));
    }

    let Some(settings) = row.get::<_, Option<Value>>(1) else {
        return Ok(Level::Sensitive);
    };
    let current: Policy = decode(settings)?;

    if current.sparkle != next.sparkle
        && let Some((_, _, delegated)) = trust::latest(tx, project).await?
        && let Ok(previous) = delegated.channel(channel)
        && previous.sparkle_keys.is_some() != next.sparkle
        && next.policy_version <= previous.policy_version
    {
        return Err(trust::sparkle_version_required());
    }

    Ok(policy_change(&current, next))
}

impl ChannelEdit {
    pub(super) async fn level(&self, tx: &Transaction<'_>, project: Uuid) -> Result<Level> {
        let policy = policy_level(tx, project, self.channel, self.revision, &self.policy).await?;
        let row = tx
            .query_one(
                "SELECT p.settings_revision,
                    coalesce((
                        SELECT jsonb_object_agg(algorithm,
                            jsonb_build_array(public_key->>'spkiBase64', token_digest))
                        FROM signing_identities
                        WHERE project_id = p.id AND channel_id = $2 AND epoch = $3
                    ), '{}'),
                    coalesce((
                        SELECT jsonb_object_agg(d.spki, i.github_id)
                        FROM device_channels dc
                        JOIN release_devices d ON dc.device_id = d.id
                        JOIN identities i ON d.identity_id = i.id
                        WHERE dc.project_id = p.id AND dc.channel_id = $2
                          AND d.revoked_at IS NULL
                    ), '{}')
                 FROM projects p WHERE p.id = $1",
                &[&project, &self.channel, &self.policy.epoch],
            )
            .await?;

        if row.get::<_, i64>(0) != self.project_revision {
            return Err(conflict(
                "ROW_VERSION_CONFLICT",
                "发布设置已变更，请重新确认",
            ));
        }

        Ok(self.combined_level(policy, row.get(1), row.get(2)))
    }

    fn combined_level(&self, policy: Level, keys: Value, devices: Value) -> Level {
        let requested_keys = self
            .keys
            .iter()
            .map(|k| (k.algorithm.clone(), json!([k.spki_base64, k.token_digest])))
            .collect::<Map<_, _>>();
        let requested_devices = self
            .devices
            .iter()
            .map(|d| (d.spki.clone(), json!(d.github_id)))
            .collect::<Map<_, _>>();

        if requested_keys.len() != self.keys.len()
            || requested_devices.len() != self.devices.len()
            || Value::Object(requested_keys) != keys
            || Value::Object(requested_devices) != devices
        {
            return Level::Critical;
        }

        policy
    }

    pub(super) async fn save(self, tx: &Transaction<'_>, project: Uuid, org: Uuid) -> Result<Uuid> {
        let channel = self.channel;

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
        let mut affected = Vec::new();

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
                let inserted = tx
                    .execute(
                        "INSERT INTO device_channels (project_id, channel_id, device_id)
                     VALUES ($1, $2, $3)
                     ON CONFLICT DO NOTHING",
                        &[&project, &self.channel, &id],
                    )
                    .await?;

                if inserted > 0 {
                    affected.push(actor);
                }

                id
            } else {
                affected.push(actor);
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

        let removed = tx
            .query(
                "DELETE FROM device_channels dc USING release_devices d
                 WHERE dc.project_id = $1 AND dc.channel_id = $2
                   AND dc.device_id = d.id AND NOT dc.device_id = ANY($3)
                 RETURNING d.identity_id, d.revoked_at IS NULL AS active",
                &[&project, &self.channel, &assigned],
            )
            .await?;

        for row in removed {
            if row.get("active") {
                affected.push(row.get("identity_id"));
            }
        }

        if !affected.is_empty() {
            sudo::revoke_access(tx, org, &affected).await?;
        }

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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::console::{
        release_tests::{Lab, keys, matrix, policy, public},
        tests::{body, request},
    };

    #[test]
    fn channel_policy_distinguishes_delivery_from_authorization() {
        let current: Policy = decode(policy(false)).unwrap();
        let mut next = current.clone();
        next.retention += 1;
        next.repositories.push("apt".into());
        next.mirrors = true;
        assert_eq!(policy_change(&current, &next), Level::Normal);

        for (field, value) in [
            ("enabled", json!(false)),
            ("policyVersion", json!(2)),
            ("lifetimeHours", json!(72)),
            ("renewHours", json!(8)),
            ("schedule", policy(true)["schedule"].clone()),
            ("sparkle", json!(true)),
            ("github", json!(true)),
            ("followUps", json!({"build.yml": {}})),
        ] {
            let mut edit = json!(next);
            edit[field] = value;
            let edit = decode(edit).unwrap();
            assert_eq!(policy_change(&current, &edit), Level::Sensitive, "{field}");
        }

        next.policy_version += 1;
        next.epoch += 1;
        assert_eq!(policy_change(&current, &next), Level::Critical);
    }

    async fn channel(lab: &Lab) -> Value {
        let data = lab.get("release-settings").await;
        let selected = data["channels"]
            .as_array()
            .unwrap()
            .iter()
            .find(|c| c["id"] == json!(lab.channel))
            .unwrap();
        let keys: Vec<_> = selected["keys"]
            .as_array()
            .unwrap()
            .iter()
            .rev()
            .map(|entry| {
                let key = &entry["key"];
                json!({
                    "algorithm": key["algorithm"],
                    "spkiBase64": key["spkiBase64"],
                    "tokenDigest": selected["hashes"][key["keyid"].as_str().unwrap()],
                })
            })
            .collect();

        json!({
            "kind": "channel",
            "settings": {
                "channel": lab.channel,
                "revision": selected["revision"],
                "projectRevision": data["revision"],
                "versionRule": selected["versionRule"],
                "policy": selected["policy"],
                "keys": keys,
                "devices": [{
                    "spki": data["devices"][0]["spki"],
                    "githubId": data["devices"][0]["githubId"],
                }],
            }
        })
    }

    async fn submit(lab: &Lab, edit: &Value) -> Value {
        let path = format!("/control/projects/{}/release-settings", lab.project);
        let data = json!({"edit": edit}).to_string();
        body(request(&lab.app, &path, &lab.token, Some(&data), 200).await).await
    }

    #[tokio::test]
    #[ignore = "PostgreSQL and GitHub fixture"]
    async fn reimport_checks_the_project_revision_before_disabling_channels() {
        let lab = Lab::new("stable", policy(false)).await;
        let mut edit = json!({
            "kind": "bind",
            "profile": lab.context["source"],
            "revision": lab.context["sourceRevision"],
            "projectRevision": lab.context["revision"],
        });

        let mut change = channel(&lab).await;
        change["settings"]["policy"]["retention"] = json!(9);
        lab.change(change).await;

        let rejected = lab
            .post("release-settings", json!({"edit": edit}), 409)
            .await;
        assert_eq!(rejected["code"], "ROW_VERSION_CONFLICT");
        assert_eq!(channel(&lab).await["settings"]["policy"]["enabled"], true);

        edit["projectRevision"] = lab.get("release-settings").await["revision"].clone();
        lab.change(edit).await;
        assert_eq!(channel(&lab).await["settings"]["policy"]["enabled"], false);
    }

    #[tokio::test]
    #[ignore = "PostgreSQL and GitHub fixture"]
    async fn rotated_sparkle_feed_key_requires_a_new_policy_before_export() {
        let mut policy = policy(false);
        policy["targets"] = matrix();
        policy["sparkle"] = json!(true);
        let lab = Lab::new("stable", policy).await;
        let mut file = lab.policy_file().await;
        let key = &public(&keys())[0];
        let revision = lab.get("distribution").await["revision"].clone();

        lab.post(
            "distribution",
            json!({"edit": {
                "kind": "key",
                "revision": revision,
                "key": {
                    "usage": "sparkle",
                    "algorithm": key["algorithm"],
                    "material": key["spkiBase64"],
                    "tokenDigest": key["tokenDigest"],
                },
            }}),
            200,
        )
        .await;

        let settings = lab.get("release-settings").await;
        assert_eq!(
            settings["trust"]["staleSparkleChannels"],
            json!([lab.channel])
        );
        let rejected = lab
            .post("delegation", json!({"expiresAt": file["expiresAt"]}), 409)
            .await;
        assert_eq!(rejected["code"], "SPARKLE_POLICY_VERSION_REQUIRED");

        file["policies"] = settings["policies"].clone();
        let rejected = lab
            .post(
                "release-settings",
                json!({"edit": Lab::registration(&file)}),
                409,
            )
            .await;
        assert_eq!(rejected["code"], "SPARKLE_POLICY_VERSION_REQUIRED");

        let mut change = channel(&lab).await;
        change["settings"]["policy"]["policyVersion"] = json!(2);
        lab.change(change).await;
        lab.delegate().await;
        let trust = &lab.get("release-settings").await["trust"];
        assert_eq!(trust["staleSparkleChannels"], json!([]));
        assert_eq!(
            trust["channels"][lab.channel.to_string()]["policyVersion"],
            2
        );
    }

    #[tokio::test]
    #[ignore = "PostgreSQL and GitHub fixture"]
    async fn changing_delegated_sparkle_requires_a_new_policy_and_sudo() {
        let mut policy = policy(false);
        policy["targets"] = matrix();
        policy["sparkle"] = json!(true);
        let lab = Lab::new("stable", policy).await;
        let end = format!(
            "/control/organizations/{}/sudo/end",
            lab.context["orgId"].as_str().unwrap()
        );
        request(&lab.app, &end, &lab.token, Some("{}"), 200).await;

        let mut change = channel(&lab).await;
        change["settings"]["policy"]["sparkle"] = json!(false);
        let rejected = lab
            .post("release-settings", json!({"edit": change}), 409)
            .await;
        assert_eq!(rejected["code"], "SPARKLE_POLICY_VERSION_REQUIRED");
        assert_eq!(channel(&lab).await["settings"]["policy"]["sparkle"], true);

        change["settings"]["policy"]["policyVersion"] = json!(2);
        assert_eq!(submit(&lab, &change).await["sudoTimeoutMinutes"], 15);
        lab.change(change).await;
        lab.delegate().await;
        let settings = lab.get("release-settings").await;
        let registered = &settings["trust"]["channels"][lab.channel.to_string()];
        assert_eq!(registered["policyVersion"], 2);
        assert_eq!(registered["sparkle"], false);
    }

    #[tokio::test]
    #[ignore = "PostgreSQL and GitHub fixture"]
    async fn channel_uses_strongest_change_even_with_active_sudo() {
        let lab = Lab::new("stable", policy(false)).await;
        let end = format!(
            "/control/organizations/{}/sudo/end",
            lab.context["orgId"].as_str().unwrap()
        );
        request(&lab.app, &end, &lab.token, Some("{}"), 200).await;

        let mut normal = channel(&lab).await;
        normal["settings"]["policy"]["retention"] = json!(9);
        assert_eq!(submit(&lab, &normal).await["status"], "ready");

        let mut sensitive = channel(&lab).await;
        sensitive["settings"]["policy"]["renewHours"] = json!(10);
        let first = submit(&lab, &sensitive).await;
        assert_eq!(first["status"], "confirm");
        assert_eq!(first["sudoTimeoutMinutes"], 15);
        lab.change(sensitive).await;

        let mut mixed = channel(&lab).await;
        mixed["settings"]["policy"]["enabled"] = json!(false);
        let mut token = mixed.clone();
        token["settings"]["keys"][0]["tokenDigest"] = json!("f".repeat(64));
        let mut devices = mixed.clone();
        devices["settings"]["devices"] = json!([]);
        for critical in [token, devices] {
            let response = submit(&lab, &critical).await;
            assert_eq!(response["status"], "confirm");
            assert!(response.get("sudoTimeoutMinutes").is_none());
        }

        assert_eq!(submit(&lab, &mixed).await["status"], "ready");
    }
}
