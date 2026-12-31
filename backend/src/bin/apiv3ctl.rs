use anyhow::{Context, Result};
use apiv3::{access, config::Config, db, passkeys};
use std::env;

#[tokio::main]
async fn main() -> Result<()> {
    let args = env::args().skip(1).collect::<Vec<_>>();
    let args = args.iter().map(String::as_str).collect::<Vec<_>>();

    if let ["heartbeat", endpoint, seconds, probe]
    | ["heartbeat", endpoint, seconds, probe, "--once"] = args.as_slice()
    {
        return apiv3::heartbeat::run(endpoint, seconds, probe, args.len() == 5).await;
    }

    if let ["openapi", options @ ..] = args.as_slice() {
        let (export, flags) = match options {
            ["--admin", flags @ ..] => (
                apiv3::console::export_schema as fn() -> Result<String>,
                flags,
            ),
            flags => (apiv3::openapi::export as fn() -> Result<String>, flags),
        };

        anyhow::ensure!(
            matches!(flags, [] | ["--check", _]),
            "Usage: apiv3ctl openapi [--admin] [--check FILE]"
        );

        let doc = export()?;
        if let ["--check", path] = flags {
            let current: serde_json::Value = serde_json::from_slice(&std::fs::read(path)?)
                .with_context(|| format!("Invalid OpenAPI document in {path}"))?;
            let generated: serde_json::Value = serde_json::from_str(&doc)?;

            anyhow::ensure!(
                current == generated,
                "Regenerate {path} with bun run openapi:export"
            );
        } else {
            print!("{doc}")
        }

        return Ok(());
    }

    let config = Config::load()?;

    if args.as_slice() == ["check"] {
        println!("Configuration valid");
        return Ok(());
    }

    let url = env::var("APIV3_DATABASE_URL").context(
        "Set APIV3_DATABASE_URL (export .env.local for direct binary runs; the bun scripts load it through scripts/env.mjs)",
    )?;
    let pool = db::pool(&url, 2, None)?;

    match args.as_slice() {
        ["check", "web"] => {
            apiv3::service::web(&config, &url, pool)?;
            println!("Web configuration valid");
        }
        ["check", "worker"] => {
            apiv3::service::validate_keys()?;
            apiv3::worker::Worker::new(pool, config)?;
            println!("Worker configuration valid");
        }

        ["checkpoint"] => println!("{}", apiv3::recovery::checkpoint(&pool).await?),
        ["backup", path] => {
            let store = apiv3::storage::Store::new(&config)?.context("Configure object storage")?;
            let (digest, checkpoint) =
                apiv3::recovery::backup(&pool, &store, &url, path.as_ref()).await?;
            println!("manifest {digest}\ncheckpoint {checkpoint}");
        }
        ["restore", path, digest, checkpoint] => {
            let store = apiv3::storage::Store::new(&config)?.context("Configure object storage")?;
            apiv3::recovery::restore(&pool, &store, &url, path.as_ref(), digest, checkpoint)
                .await?;
            println!("Restore verified");
        }

        ["storage-init"] => {
            let store = apiv3::storage::Store::new(&config)?
                .context("Configure object_root or s3 in the YAML file selected by APIV3_CONFIG")?;
            store.init().await.map_err(|e| anyhow::anyhow!(e.code()))?;
            println!("Storage ready");
        }
        ["reconcile"] => {
            db::require_current(&pool).await?;
            let store = apiv3::storage::Store::new(&config)?
                .context("Configure object_root or s3 in the YAML file selected by APIV3_CONFIG")?;

            let bad = store
                .reconcile(&pool)
                .await
                .map_err(|e| anyhow::anyhow!(e.code()))?;

            for id in &bad {
                println!("Unavailable or corrupt: {id}")
            }

            anyhow::ensure!(bad.is_empty(), "{} object(s) require attention", bad.len());
            println!("All referenced and retained objects verified");
        }
        ["gc"] | ["gc", "--apply"] => {
            db::require_current(&pool).await?;
            let store = apiv3::storage::Store::new(&config)?
                .context("Configure object_root or s3 in the YAML file selected by APIV3_CONFIG")?;
            let report = apiv3::retention::run(&pool, &store, args.len() == 2)
                .await
                .map_err(|e| anyhow::anyhow!(e.code()))?;

            println!("{}", serde_json::to_string_pretty(&report)?);
            anyhow::ensure!(
                report.failed.is_empty(),
                "Object removal failed, run gc --apply to retry"
            );
        }

        ["migrate"] => {
            db::migrate(&pool).await?;
            db::require_current(&pool).await?;
            println!("Database schema ready");
        }

        ["bootstrap", user, slug, name] => {
            db::require_current(&pool).await?;
            let id = access::bootstrap_owner(&pool, user.parse()?, slug, name)
                .await
                .map_err(|e| anyhow::anyhow!(e.code()))?;
            println!("Organization {id} ready");
        }
        [task @ ("enroll" | "recover"), user] => {
            db::require_current(&pool).await?;
            let code = passkeys::issue_enrollment(&pool, user.parse()?, *task == "recover")
                .await
                .map_err(|e| anyhow::anyhow!(e.code()))?;
            println!("{code}");
        }

        _ => anyhow::bail!(
            "Usage: apiv3ctl openapi [--admin] [--check FILE] | check [web|worker] | \
             migrate | checkpoint | backup DIR | restore DIR MANIFEST_SHA256 CHECKPOINT | \
             storage-init | reconcile | gc [--apply] | bootstrap GITHUB_ID SLUG NAME | \
             enroll GITHUB_ID | recover GITHUB_ID | heartbeat URL SECONDS LOCAL_PROBE [--once]"
        ),
    }

    Ok(())
}
