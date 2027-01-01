use anyhow::{Context, Result, ensure};
use serde::Deserialize;
use std::{
    env, fs,
    net::{IpAddr, SocketAddr},
    path::PathBuf,
};

#[derive(Debug, Clone, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct Config {
    pub listen: SocketAddr,
    pub metrics_listen: Option<SocketAddr>,
    pub pool_size: usize,
    pub public_concurrency: usize,
    pub simultaneous_reads: usize,
    pub public_per_minute: u32,
    pub trusted_proxies: Vec<IpAddr>,
    pub namespace: String,
    pub object_root: Option<PathBuf>,
    pub s3: Option<S3Config>,
    pub worker: WorkerConfig,
    pub upload: UploadConfig,
    pub console: Option<ConsoleConfig>,
    pub release: Option<ReleaseConfig>,
}

impl Default for Config {
    fn default() -> Self {
        Self {
            listen: ([127, 0, 0, 1], 3400).into(),
            metrics_listen: None,
            pool_size: 20,
            public_concurrency: 512,
            simultaneous_reads: 48,
            public_per_minute: 300,
            trusted_proxies: vec![],
            namespace: "apiv3".to_string(),
            object_root: None,
            s3: None,
            worker: WorkerConfig::default(),
            upload: UploadConfig::default(),
            console: None,
            release: None,
        }
    }
}

impl Config {
    pub fn load() -> Result<Self> {
        let value = match env::var_os("APIV3_CONFIG") {
            Some(path) => {
                serde_saphyr::from_str(&fs::read_to_string(path).context("Reading APIV3_CONFIG")?)?
            }
            None => Self::default(),
        };

        value.validate()?;

        Ok(value)
    }

    pub fn validate(&self) -> Result<()> {
        ensure!(
            self.metrics_listen
                .is_none_or(|m| m.port() == 0 || m != self.listen),
            "Use a separate metrics listener"
        );

        let w = &self.worker;

        ensure!(
            (1..=256).contains(&w.concurrency)
                && (6..=3600).contains(&w.lease_seconds)
                && (1..=100).contains(&w.max_attempts)
                && w.max_pending_jobs > 0
                && w.max_pending_bytes > 0
                && (1..=65536).contains(&w.max_streams)
                && (1..=w.max_streams).contains(&w.max_streams_per_user)
                && (1..=86400).contains(&w.mirror_timeout_seconds)
                && (1..=8760).contains(&w.mirror_recheck_hours),
            "Invalid worker limits"
        );

        let u = &self.upload;

        ensure!(
            (1..=5 * 1024_i64.pow(3)).contains(&u.max_file_bytes)
                && u.max_temporary_bytes >= u.max_file_bytes
                && u.max_project_bytes >= u.max_file_bytes
                && (1..=u.max_active).contains(&u.per_project)
                && (1..=u.per_project).contains(&u.per_plan)
                && (1..=86400).contains(&u.deadline_seconds)
                && (1..=u.deadline_seconds).contains(&u.idle_seconds)
                && (1..=87600).contains(&u.gc_grace_hours),
            "Invalid upload limits"
        );

        if let Some(s3) = &self.s3 {
            ensure!(
                self.object_root.is_none(),
                "Configure exactly one object store"
            );

            ensure!(
                web_origin(&s3.endpoint, true)?.path() == "/"
                    && !s3.region.is_empty()
                    && (3..=63).contains(&s3.bucket.len())
                    && s3.bucket.bytes().all(|b| b.is_ascii_lowercase()
                        || b.is_ascii_digit()
                        || b == b'-'
                        || b == b'.'),
                "Invalid S3 settings"
            );

            web_origin(&s3.public_base_url, false)?;
        }

        ensure!((1..=1024).contains(&self.pool_size), "Invalid pool_size");
        ensure!(
            (1..=65536).contains(&self.public_concurrency),
            "Invalid public_concurrency"
        );

        ensure!(
            (1..=4096).contains(&self.simultaneous_reads),
            "Invalid simultaneous_reads"
        );
        ensure!(self.public_per_minute > 0, "Invalid public_per_minute");

        ensure!(
            (1..=64).contains(&self.namespace.len())
                && self
                    .namespace
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"_-".contains(&b)),
            "Invalid namespace"
        );

        ensure!(
            self.object_root
                .as_ref()
                .is_none_or(|path| path.is_absolute()),
            "object_root must be absolute"
        );

        if let Some(release) = &self.release {
            release.validate()?;
            ensure!(
                self.object_root.is_some() || self.s3.is_some(),
                "Release automation needs an object store"
            );
        }

        if let Some(console) = &self.console {
            console.origin()?;
            ensure!(
                (1..=720).contains(&console.sudo_timeout_minutes),
                "console.sudo_timeout_minutes must be between 1 and 720"
            );
            ensure!(
                console.allowed_github_ids.iter().all(|id| *id > 0),
                "Invalid GitHub numeric ID"
            );
        }

        Ok(())
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ConsoleConfig {
    pub origin: String,
    pub assets: PathBuf,
    #[serde(default)]
    pub allowed_github_ids: Vec<i64>,
    #[serde(default)]
    pub require_all_rules: bool,
    #[serde(default)]
    pub require_passkey: bool,
    #[serde(default = "default_sudo_timeout")]
    pub sudo_timeout_minutes: u16,
}

pub(crate) fn default_sudo_timeout() -> u16 {
    15
}

impl ConsoleConfig {
    pub fn origin(&self) -> Result<url::Url> {
        let url = url::Url::parse(&self.origin)?;
        let host = url
            .domain()
            .context("A domain name or localhost is required for passkeys")?;

        ensure!(
            (url.scheme() == "https" || (url.scheme() == "http" && host == "localhost"))
                && url.username().is_empty()
                && url.password().is_none()
                && url.path() == "/"
                && url.query().is_none()
                && url.fragment().is_none(),
            "Expected a secure console origin"
        );

        Ok(url)
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct WorkerConfig {
    pub concurrency: usize,
    pub lease_seconds: i32,
    pub max_attempts: i32,
    pub max_pending_jobs: i64,
    pub max_pending_bytes: i64,
    pub max_streams: usize,
    pub max_streams_per_user: usize,
    pub mirror_timeout_seconds: u64,
    pub mirror_recheck_hours: i32,
}

impl Default for WorkerConfig {
    fn default() -> Self {
        Self {
            concurrency: 4,
            lease_seconds: 60,
            max_attempts: 5,
            max_pending_jobs: 500,
            max_pending_bytes: 64 << 30,
            max_streams: 256,
            max_streams_per_user: 8,
            mirror_timeout_seconds: 1800,
            mirror_recheck_hours: 24,
        }
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct UploadConfig {
    pub max_file_bytes: i64,
    pub max_temporary_bytes: i64,
    pub reserve_disk_bytes: u64,
    pub max_project_bytes: i64,
    pub max_active: i64,
    pub per_plan: i64,
    pub per_project: i64,
    pub idle_seconds: u64,
    pub deadline_seconds: u64,
    pub gc_grace_hours: i32,
}

impl Default for UploadConfig {
    fn default() -> Self {
        Self {
            max_file_bytes: 2 << 30,
            max_temporary_bytes: 8 << 30,
            reserve_disk_bytes: 512 << 20,
            max_project_bytes: 20 << 30,
            max_active: 8,
            per_plan: 4,
            per_project: 6,
            idle_seconds: 60,
            deadline_seconds: 1800,
            gc_grace_hours: 48,
        }
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct S3Config {
    pub endpoint: String,
    pub bucket: String,
    pub region: String,
    pub public_base_url: String,
}

pub fn web_origin(value: &str, allow_local: bool) -> Result<url::Url> {
    let url = url::Url::parse(value)?;

    ensure!(
        url.has_host()
            && (url.scheme() == "https"
                || (allow_local
                    && url.scheme() == "http"
                    && matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"))))
            && url.username().is_empty()
            && url.password().is_none()
            && url.fragment().is_none()
            && url.query().is_none(),
        "Expected an HTTPS URL without credentials or query parameters"
    );

    Ok(url)
}

#[derive(Clone, Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AppIdentity {
    pub id: i64,
    pub slug: String,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ReleaseConfig {
    pub public_base_url: String,
    pub build_app: AppIdentity,
    pub release_app: Option<AppIdentity>,
}

impl ReleaseConfig {
    fn validate(&self) -> Result<()> {
        web_origin(&self.public_base_url, false)?;

        for app in std::iter::once(&self.build_app).chain(self.release_app.iter()) {
            ensure!(
                app.id > 0 && crate::release::model::component(&app.slug, 100),
                "Invalid GitHub App"
            );
        }

        if let Some(app) = &self.release_app {
            ensure!(
                app.id != self.build_app.id && app.slug != self.build_app.slug,
                "Use distinct build and release apps"
            );
        }

        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn existing_console_config_gets_a_bounded_sudo_window() {
        let mut config: Config = serde_saphyr::from_str(
            "console:\n  origin: https://console.example.org\n  assets: console/dist",
        )
        .unwrap();
        assert_eq!(config.console.as_ref().unwrap().sudo_timeout_minutes, 15);
        config.validate().unwrap();

        for (minutes, valid) in [(0, false), (1, true), (720, true), (721, false)] {
            config.console.as_mut().unwrap().sudo_timeout_minutes = minutes;
            assert_eq!(config.validate().is_ok(), valid);
        }
    }
}
