use anyhow::Result;
use apiv3::{config::Config, db, service};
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

#[tokio::main]
async fn main() -> Result<()> {
    let config = Config::load()?;
    let url = db::url_from_env()?;
    let pool = db::pool(&url, config.pool_size, None)?;
    db::require_current(&pool).await?;
    let web = service::web(&config, &url, pool)?;

    service::serve(web, config.listen, shutdown()).await
}
