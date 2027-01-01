use anyhow::{Result, bail, ensure};
use apiv3::{config::Config, console::Frontend, db, service};
use std::env;
use tokio::signal;

async fn shutdown() {
    #[cfg(unix)]
    {
        let mut term =
            signal::unix::signal(signal::unix::SignalKind::terminate()).expect("register SIGTERM");
        tokio::select! {_=term.recv()=>{},_=signal::ctrl_c()=>{}}
    }

    #[cfg(not(unix))]
    let _ = signal::ctrl_c().await;
}

fn configure_development(config: &mut Config) -> Result<()> {
    const ORIGIN: &str = "http://localhost:3400";

    if let Some(console) = &config.console {
        ensure!(
            console.origin()?.origin().ascii_serialization() == ORIGIN,
            "Set console.origin to {ORIGIN} for Vite development"
        );
    }
    ensure!(
        config
            .metrics_listen
            .is_none_or(|addr| addr.ip().is_loopback()),
        "Use a loopback metrics listener for Vite development"
    );

    config.listen = ([127, 0, 0, 1], 3401).into();
    config.validate()
}

#[tokio::main]
async fn main() -> Result<()> {
    let mut config = Config::load()?;
    let frontend = match env::args().skip(1).collect::<Vec<_>>().as_slice() {
        [] => Frontend::Bundled,
        [arg] if arg == "--dev-api" && cfg!(debug_assertions) => {
            configure_development(&mut config)?;
            Frontend::Vite
        }
        _ => bail!("Unexpected arguments for apiv3-web"),
    };

    let url = db::url_from_env()?;
    let pool = db::pool(&url, config.pool_size, None)?;
    db::require_current(&pool).await?;
    let web = service::web(&config, &url, pool, frontend)?;

    service::serve(web, config.listen, shutdown()).await
}
