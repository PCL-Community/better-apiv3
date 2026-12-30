use super::trust::FeedKey;
use crate::{
    dsse,
    release::{
        Result, conflict, decode, invalid,
        model::{self, Policy},
        settings, sha,
    },
    storage::valid_digest,
};
use base64::{Engine, engine::general_purpose::STANDARD};
use serde::{Deserialize, Serialize};
use serde_json::json;
use tokio_postgres::{GenericClient, Transaction};
use uuid::Uuid;

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq, Eq, schemars::JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Feed {
    pub enabled: bool,
    pub title: String,
    pub description: String,
    pub language: String,
    pub link: Option<String>,
    pub enclosure_base_url: Option<String>,
    pub bundle_identifier: String,
    pub minimum_system_version: Option<String>,
    pub maximum_system_version: Option<String>,
    pub apple_team_id: Option<String>,
    pub critical_update: bool,
    pub rollout_seconds: Option<i32>,
    pub inline_notes: bool,
    pub mirrors: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, schemars::JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Repository {
    pub enabled: bool,
    pub label: String,
    pub origin: Option<String>,
    #[serde(default = "require_package_sig")]
    pub require_package_sig: bool,
    pub component: String,
    pub package_names: Vec<String>,
    pub valid_hours: i32,
    pub retain_days: i32,
    pub keep_snapshots: i32,
    #[serde(default = "versions")]
    pub max_versions: usize,
}

fn require_package_sig() -> bool {
    true
}

fn versions() -> usize {
    3
}

#[derive(Debug, Default, Clone, Serialize, Deserialize, PartialEq, Eq, schemars::JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
#[schemars(rename = "DistributionSettings")]
pub struct Settings {
    pub sparkle: Option<Feed>,
    pub apt: Option<Repository>,
    pub rpm: Option<Repository>,
}

impl Settings {
    pub fn repo(&self, kind: &str) -> Result<&Repository> {
        match kind {
            "apt" => self.apt.as_ref(),
            "rpm" => self.rpm.as_ref(),
            _ => None,
        }
        .ok_or_else(not_ready)
    }

    pub fn check(&self) -> Result<()> {
        let text = |s: &str, max: usize| {
            !s.trim().is_empty()
                && s.trim() == s
                && s.chars().count() <= max
                && !s.contains(char::is_control)
        };

        if let Some(f) = &self.sparkle {
            for item in [f.link.as_deref(), f.enclosure_base_url.as_deref()]
                .into_iter()
                .flatten()
            {
                let url = url::Url::parse(item).map_err(|_| invalid("link"))?;
                if item.len() > 2048
                    || !item.starts_with("https://")
                    || url.scheme() != "https"
                    || !url.username().is_empty()
                    || url.password().is_some()
                    || url.fragment().is_some()
                    || url.query().is_some()
                    || item.contains(['\\', '\r', '\n', ' '])
                {
                    return Err(invalid("link"));
                }
            }
            let ver = |s: &str| -> Result<[u32; 4]> {
                let mut parts = [0; 4];
                for (i, v) in s.split('.').enumerate() {
                    if s.len() > 30 || i >= 4 || !v.bytes().all(|b| b.is_ascii_digit()) {
                        return Err(invalid("sparkle"));
                    }
                    parts[i] = v.parse().map_err(|_| invalid("sparkle"))?;
                }

                Ok(parts)
            };

            let min = f.minimum_system_version.as_deref().map(ver).transpose()?;
            let max = f.maximum_system_version.as_deref().map(ver).transpose()?;

            if !text(&f.title, 200)
                || f.description.chars().count() > 2000
                || f.description
                    .chars()
                    .any(|c| c.is_control() && !c.is_whitespace())
                || !text(&f.language, 35)
                || f.language.parse::<icu_locale::Locale>().is_err()
                || f.bundle_identifier.len() > 255
                || f.bundle_identifier.split('.').count() < 2
                || !f.bundle_identifier.split('.').all(|s| {
                    !s.is_empty() && s.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-')
                })
                || f.apple_team_id.as_ref().is_some_and(|s| {
                    s.len() != 10
                        || !s
                            .bytes()
                            .all(|c| c.is_ascii_uppercase() || c.is_ascii_digit())
                })
                || matches!((min,max),(Some(low),Some(high)) if low>high)
                || f.rollout_seconds
                    .is_some_and(|n| !(1..=2678400).contains(&n))
            {
                return Err(invalid("sparkle"));
            }
        }

        for r in [&self.apt, &self.rpm].into_iter().flatten() {
            if !text(&r.label, 120)
                || r.origin.as_ref().is_some_and(|s| !text(s, 120))
                || !model::component(&r.component, 32)
                || !(1..=32).contains(&r.package_names.len())
                || !model::unique(&r.package_names)
                || r.package_names.iter().any(|s| !package_name(s))
                || !(2..=2160).contains(&r.valid_hours)
                || !(1..=365).contains(&r.retain_days)
                || !(1..=500).contains(&r.keep_snapshots)
                || !(1..=50).contains(&r.max_versions)
            {
                return Err(invalid("repository"));
            }
        }

        Ok(())
    }
}

pub fn package_name(s: &str) -> bool {
    (1..=128).contains(&s.len())
        && s.as_bytes()[0].is_ascii_alphanumeric()
        && s.bytes()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || b".+_-".contains(&c))
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq, Eq, schemars::JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Public {
    pub scheme: String,
    pub key_id: String,
    pub algorithm: String,
    pub usage: String,
    pub material: String,
    pub fingerprint: Option<String>,
}

impl Public {
    pub fn feed(&self) -> Result<FeedKey> {
        let scheme = match self.algorithm.as_str() {
            "rsa-4096-pss-sha512" => "rsa-4096",
            "ml-dsa-87" => "ml-dsa-87",
            _ => return Err(invalid("algorithm")),
        };

        let k = FeedKey {
            scheme: scheme.into(),
            key_id: self.key_id.clone(),
            spki_base64: self.material.clone(),
        };

        k.signing_key()
            .and_then(|k| k.read())
            .map_err(|_| invalid("material"))?;

        Ok(k)
    }

    pub fn fingerprint(&self) -> Result<&str> {
        self.fingerprint.as_deref().ok_or_else(not_ready)
    }
}

#[derive(Deserialize, Serialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Enroll {
    pub scheme: Option<String>,
    pub usage: String,
    pub algorithm: String,
    pub material: String,
    pub token_digest: String,
}

impl Enroll {
    pub async fn prepare(&self) -> Result<Public> {
        if !valid_digest(&self.token_digest) {
            return Err(invalid("tokenDigest"));
        }

        let mut scheme = match self.algorithm.as_str() {
            "rsa-4096-pss-sha512" => "rsa-4096",
            name => name,
        };
        let (material, key_id, fingerprint) = match (self.usage.as_str(), self.algorithm.as_str()) {
            ("apt" | "rpm" | "rpm-package", "openpgp") => {
                let armor = if self
                    .material
                    .trim()
                    .starts_with("-----BEGIN PGP PUBLIC KEY BLOCK-----")
                {
                    self.material.clone()
                } else {
                    let bytes = dsse::decode(self.material.trim(), 131072)
                        .map_err(|_| invalid("publicKey"))?;
                    let lines = STANDARD.encode(bytes);
                    let lines = lines
                        .as_bytes()
                        .chunks(64)
                        .map(|v| String::from_utf8_lossy(v))
                        .collect::<Vec<_>>()
                        .join("\n");
                    format!(
                        "-----BEGIN PGP PUBLIC KEY BLOCK-----\n\n{lines}\n-----END PGP PUBLIC KEY BLOCK-----"
                    )
                };
                let key = super::pgp::public(&armor)
                    .await
                    .map_err(|_| invalid("publicKey"))?;

                scheme = key.scheme;
                (
                    key.armor,
                    sha(key.fingerprint.as_bytes()),
                    Some(key.fingerprint),
                )
            }
            ("archive", "ed25519") => {
                let raw = dsse::decode(&self.material, 32).map_err(|_| invalid("publicKey"))?;
                if raw.len() != 32 || raw.iter().all(|b| *b == 0) {
                    return Err(invalid("publicKey"));
                }

                (STANDARD.encode(&raw), sha(raw), None)
            }
            ("sparkle", "ml-dsa-87" | "rsa-4096-pss-sha512") => {
                let raw = dsse::decode(&self.material, 4096).map_err(|_| invalid("publicKey"))?;
                (STANDARD.encode(&raw), sha(raw), None)
            }
            _ => return Err(invalid("usage")),
        };

        if self
            .scheme
            .as_deref()
            .is_some_and(|expected| expected != scheme)
        {
            return Err(invalid("scheme"));
        }
        let key = Public {
            scheme: scheme.to_owned(),
            key_id,
            material,
            algorithm: self.algorithm.clone(),
            usage: self.usage.clone(),
            fingerprint,
        };

        if self.usage == "sparkle" {
            key.feed()?;
        }

        Ok(key)
    }
}

#[derive(Clone, Debug, Default, Deserialize, Serialize, PartialEq, Eq, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Delivery {
    pub settings: Settings,
    pub keys: Vec<Public>,
}

pub fn not_ready() -> crate::http::ApiError {
    conflict(
        "DISTRIBUTION_NOT_CONFIGURED",
        "请先配置分发目标并登记相应公钥",
    )
}

impl Delivery {
    pub fn key(&self, usage: &str) -> Result<&Public> {
        self.keys
            .iter()
            .find(|k| k.usage == usage)
            .ok_or_else(not_ready)
    }

    pub fn feed(&self) -> Result<&Feed> {
        self.settings
            .sparkle
            .as_ref()
            .filter(|v| v.enabled)
            .ok_or_else(not_ready)
    }

    pub fn ready(&self, policy: &Policy) -> Result<()> {
        self.settings.check()?;

        if policy.sparkle {
            self.feed()?;
            self.key("archive")?;

            let keys = self
                .keys
                .iter()
                .filter(|k| k.usage == "sparkle")
                .collect::<Vec<_>>();

            if keys.len() != 2 || keys[0].algorithm == keys[1].algorithm {
                return Err(not_ready());
            }
        }

        for repo in &policy.repositories {
            if !self.settings.repo(repo)?.enabled {
                return Err(not_ready());
            }

            self.key(repo)?;
            if repo == "rpm" {
                self.key("rpm-package")?;
            }
        }

        Ok(())
    }

    pub fn for_policy(mut self, policy: &Policy) -> Self {
        if !policy.sparkle {
            self.settings.sparkle = None
        }

        if !policy.repositories.iter().any(|r| r == "apt") {
            self.settings.apt = None
        }

        if !policy.repositories.iter().any(|r| r == "rpm") {
            self.settings.rpm = None
        }

        self.keys.retain(|k| match k.usage.as_str() {
            "archive" | "sparkle" => policy.sparkle,
            "apt" => self.settings.apt.is_some(),
            "rpm" | "rpm-package" => self.settings.rpm.is_some(),
            _ => false,
        });

        self
    }

    pub fn keyring(&self, format: &str) -> Result<(String, Vec<u8>)> {
        let keys = if format == "apt" {
            vec![self.key("apt")?]
        } else {
            vec![self.key("rpm")?, self.key("rpm-package")?]
        };
        let mut armor = String::new();
        let mut binary = vec![];

        for key in keys {
            armor.push_str(&key.material);
            binary.extend(super::pgp::dearmor(&key.material).map_err(|_| not_ready())?);
        }

        if format == "rpm" {
            binary = armor.as_bytes().to_owned()
        }

        Ok((armor, binary))
    }
}

pub async fn load(db: &impl GenericClient, project: Uuid) -> Result<(i64, Delivery)> {
    let mut data = Delivery::default();
    let mut rev = 0;

    if let Some(row) = db
        .query_opt(
            "SELECT revision, settings FROM distribution_settings WHERE project_id = $1",
            &[&project],
        )
        .await?
    {
        rev = row.get(0);
        data.settings = decode(row.get(1))?;
    }

    for r in db
        .query(
            "SELECT key_id, usage, algorithm, material, fingerprint, scheme FROM distribution_keys
             WHERE project_id = $1 AND revoked_at IS NULL AND retired_at IS NULL
             ORDER BY usage, algorithm",
            &[&project],
        )
        .await?
    {
        data.keys.push(Public {
            scheme: r.get(5),
            key_id: r.get(0),
            usage: r.get(1),
            algorithm: r.get(2),
            material: r.get(3),
            fingerprint: r.get(4),
        });
    }

    Ok((rev, data))
}

pub async fn allow_retire(tx: &Transaction<'_>, project: Uuid, key: &str) -> Result<()> {
    if tx
        .query_opt(
            "SELECT FROM package_receipts b JOIN repository_packages r
             ON r.sha256=b.signed_digest AND r.project_id=$1 AND r.format='rpm'
         JOIN repository_snapshot_packages m USING(project_id,format,path)
         JOIN repository_snapshots s ON s.id=m.snapshot_id
         WHERE b.key_id=$2 AND s.is_current LIMIT 1",
            &[&project, &key],
        )
        .await?
        .is_some()
    {
        return Err(conflict(
            "RPM_PACKAGE_KEY_IN_USE",
            "仍有正在分发的软件包使用这把密钥",
        ));
    }
    Ok(())
}

pub async fn save(
    tx: &Transaction<'_>,
    project: Uuid,
    revision: i64,
    settings: Option<&Settings>,
    enroll: Option<(&Public, &str)>,
) -> Result<()> {
    settings::editable(tx, project, None).await?;
    let (rev, prior) = load(tx, project).await?;

    if rev != revision {
        return Err(conflict(
            "ROW_VERSION_CONFLICT",
            "分发配置已变化，请刷新后重试",
        ));
    }

    let settings = settings.unwrap_or(&prior.settings);
    settings.check()?;

    if let Some((key, token)) = enroll {
        if tx
            .query_opt(
                "SELECT FROM signing_identities WHERE token_digest = $1 OR key_id = $2",
                &[&token, &key.key_id],
            )
            .await?
            .is_some()
        {
            return Err(conflict("KEY_CONFLICT", "请使用独立的公钥和令牌"));
        }

        if key.usage == "rpm-package"
            && let Ok(current) = prior.key("rpm-package")
        {
            allow_retire(tx, project, &current.key_id).await?;
        }
        tx.execute(
            "UPDATE distribution_keys SET retired_at = clock_timestamp()
             WHERE project_id = $1 AND usage = $2 AND algorithm = $3 AND revoked_at IS NULL AND retired_at IS NULL",
            &[&project, &key.usage, &key.algorithm],
        )
        .await?;

        if tx
            .execute(
                "INSERT INTO distribution_keys (
                     project_id, usage, algorithm, key_id, material, fingerprint, token_digest,scheme
                 )
                 VALUES ($1, $2, $3, $4, $5, $6, $7,$8)
                 ON CONFLICT DO NOTHING",
                &[
                    &project,
                    &key.usage,
                    &key.algorithm,
                    &key.key_id,
                    &key.material,
                    &key.fingerprint,
                    &token,
                    &key.scheme,
                ],
            )
            .await?
            != 1
        {
            return Err(conflict("KEY_CONFLICT", "请使用独立的公钥和令牌"));
        }
    }

    tx.execute(
        "INSERT INTO distribution_settings (project_id, settings)
         VALUES ($1, $2)
         ON CONFLICT (project_id) DO UPDATE
         SET settings = $2, revision = distribution_settings.revision + 1",
        &[&project, &json!(settings)],
    )
    .await?;

    if let Some(feed) = &settings.sparkle {
        tx.execute(
            "INSERT INTO sparkle_feeds (project_id, enabled, title)
             VALUES ($1, $2, $3)
             ON CONFLICT (project_id) DO UPDATE SET enabled = $2, title = $3",
            &[&project, &feed.enabled, &feed.title],
        )
        .await?;
    } else {
        tx.execute(
            "UPDATE sparkle_feeds SET enabled = false WHERE project_id = $1",
            &[&project],
        )
        .await?;
    }

    for format in ["apt", "rpm"] {
        if let Ok(repo) = settings.repo(format) {
            tx.execute(
                "INSERT INTO package_repositories (project_id, format, enabled, component)
                 VALUES ($1, $2, $3, $4)
                 ON CONFLICT (project_id, format) DO UPDATE SET enabled = $3, component = $4",
                &[&project, &format, &repo.enabled, &repo.component],
            )
            .await?;
        } else {
            tx.execute(
                "UPDATE package_repositories SET enabled = false
                 WHERE project_id = $1 AND format = $2",
                &[&project, &format],
            )
            .await?;
        }
    }

    Ok(())
}
