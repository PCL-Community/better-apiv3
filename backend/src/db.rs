use anyhow::{Context, Result, ensure};
use deadpool_postgres::{Manager, Pool, Runtime};
use openssl::ssl::{SslConnector, SslMethod};
use postgres_openssl::MakeTlsConnector;
use sha2::{Digest, Sha256};
use std::time::Duration;
use tokio_postgres::GenericClient;

const MIGRATIONS: &[&str] = &[
    include_str!("../sql/001_updates.sql"),
    include_str!("../sql/002_content.sql"),
    include_str!("../sql/003_distribution.sql"),
    include_str!("../sql/004_identity.sql"),
    include_str!("../sql/005_passkeys.sql"),
    include_str!("../sql/006_access.sql"),
    include_str!("../sql/007_projects.sql"),
    include_str!("../sql/008_jobs.sql"),
    include_str!("../sql/009_releases.sql"),
    include_str!("../sql/010_publication.sql"),
    include_str!("../sql/011_retention.sql"),
    include_str!("../sql/012_monitoring.sql"),
    include_str!("../sql/013_console.sql"),
    include_str!("../sql/014_sudo.sql"),
    include_str!("../sql/015_console_lists.sql"),
];

pub fn url_from_env() -> Result<String> {
    std::env::var("APIV3_DATABASE_URL")
        .ok()
        .filter(|value| !value.trim().is_empty())
        .context("Set APIV3_DATABASE_URL in the process environment or in .env.local for the Bun scripts")
}

pub fn pool(url: &str, size: usize, schema: Option<&str>) -> Result<Pool> {
    let mut cfg = url
        .parse::<tokio_postgres::Config>()
        .context("Invalid PostgreSQL connection settings")?;
    cfg.connect_timeout(Duration::from_secs(3));

    let mut options = format!(
        "{} -c statement_timeout=15000 -c idle_in_transaction_session_timeout=15000",
        cfg.get_options().unwrap_or_default()
    );

    if let Some(name) = schema {
        ensure!(
            name.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_'),
            "Invalid schema"
        );

        options.push_str(&format!(" -c search_path={name}"));
    }

    cfg.options(&options);

    let tls = MakeTlsConnector::new(SslConnector::builder(SslMethod::tls_client())?.build());

    Ok(Pool::builder(Manager::new(cfg, tls))
        .max_size(size)
        .runtime(Runtime::Tokio1)
        .wait_timeout(Some(Duration::from_secs(3)))
        .create_timeout(Some(Duration::from_secs(4)))
        .recycle_timeout(Some(Duration::from_secs(2)))
        .build()?)
}

fn checksum(sql: &str) -> String {
    hex::encode(Sha256::digest(sql))
}

async fn applied(db: &impl GenericClient) -> Result<usize> {
    let rows = db
        .query(
            "SELECT version, digest FROM apiv3_schema ORDER BY version",
            &[],
        )
        .await
        .context("Cannot read apiv3_schema. Run apiv3ctl migrate on an empty database first")?;
    ensure!(
        rows.len() <= MIGRATIONS.len(),
        "Database schema is newer than this binary"
    );

    for (idx, row) in rows.iter().enumerate() {
        ensure!(
            row.get::<_, i32>(0) == idx as i32 + 1
                && row.get::<_, &str>(1) == checksum(MIGRATIONS[idx]),
            "Migration {} differs from the recorded migration",
            idx + 1
        );
    }

    Ok(rows.len())
}

pub(crate) async fn recovering(db: &impl GenericClient) -> Result<bool> {
    Ok(db
        .query_one("SELECT to_regnamespace('apiv3_recovery') IS NOT NULL", &[])
        .await?
        .get(0))
}

pub async fn require_current(pool: &Pool) -> Result<()> {
    let db = pool.get().await?;
    ensure!(
        !recovering(&**db).await?,
        "An unfinished restore blocks startup"
    );

    check_schema(&**db).await
}

pub(crate) async fn check_schema(db: &impl GenericClient) -> Result<()> {
    ensure!(
        applied(db).await? == MIGRATIONS.len(),
        "Pending database migrations"
    );

    Ok(())
}

pub async fn migrate(pool: &Pool) -> Result<()> {
    let mut db = pool.get().await?;
    let tx = db.transaction().await?;

    tx.execute("SELECT pg_advisory_xact_lock(73578872450466)", &[])
        .await?;
    ensure!(
        !recovering(&*tx).await?,
        "An unfinished restore blocks migrations"
    );

    tx.batch_execute(
        "CREATE TABLE IF NOT EXISTS apiv3_schema (
             version integer PRIMARY KEY,
             digest text NOT NULL,
             applied_at timestamptz NOT NULL DEFAULT now()
         )",
    )
    .await?;

    let current = applied(&*tx).await?;

    for (idx, sql) in MIGRATIONS.iter().enumerate().skip(current) {
        tx.batch_execute(sql)
            .await
            .with_context(|| format!("Applying migration {}", idx + 1))?;

        tx.execute(
            "INSERT INTO apiv3_schema (version, digest) VALUES ($1, $2)",
            &[&(idx as i32 + 1), &checksum(sql)],
        )
        .await?;
    }

    tx.commit().await?;
    Ok(())
}
