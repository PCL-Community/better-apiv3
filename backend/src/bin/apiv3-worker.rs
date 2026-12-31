use anyhow::{Context, Result};
use apiv3::{config::Config, db, worker::Worker};
use std::env;
use tokio::signal;

#[tokio::main]
async fn main() -> Result<()> {
    let cfg = Config::load()?;
    apiv3::service::validate_keys()?;

    let db = db::pool(
        &env::var("APIV3_DATABASE_URL").context(
            "Set APIV3_DATABASE_URL (export .env.local for direct binary runs; the bun scripts load it through scripts/env.mjs)",
        )?,
        cfg.pool_size,
        None,
    )?;

    db::require_current(&db).await?;
    let worker = Worker::new(db, cfg)?;
    eprintln!("Worker {} ready", worker.id);
    #[cfg(unix)]
    let mut term = signal::unix::signal(signal::unix::SignalKind::terminate())?;

    worker
        .run(async {
            #[cfg(unix)]
            tokio::select! {_=term.recv()=>{},_=signal::ctrl_c()=>{}}
            #[cfg(not(unix))]
            let _ = signal::ctrl_c().await;
        })
        .await
}
