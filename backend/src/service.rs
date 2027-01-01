use crate::{AppState, config::Config, console, db, metrics, release, router, storage::Store};
use anyhow::{Context, Result, ensure};
use axum::{Router, middleware};
use deadpool_postgres::Pool;
use std::{env, net::SocketAddr};
use tokio::net::TcpListener;

pub struct Web {
    pub app: Router,
    pub metrics: Option<(SocketAddr, Router)>,
}

pub fn validate_keys() -> Result<()> {
    if let Some(value) = env::var_os("APIV3_MIRROR_KEY") {
        let material = value
            .to_str()
            .context("Expected 64 hex digits in APIV3_MIRROR_KEY")?;
        let key = hex::decode(material).context("Expected 64 hex digits in APIV3_MIRROR_KEY")?;
        ensure!(
            key.len() == 32,
            "Expected 64 hex digits in APIV3_MIRROR_KEY"
        );

        ensure!(
            env::var("APIV3_SESSION_KEY")
                .ok()
                .is_none_or(|s| !s.eq_ignore_ascii_case(material)),
            "Use distinct session and mirror keys"
        );
    }

    Ok(())
}

pub fn web(config: &Config, url: &str, pool: Pool, frontend: console::Frontend) -> Result<Web> {
    if config.console.is_some() {
        validate_keys()?;
    }

    let redis = env::var("APIV3_REDIS_URL")
        .ok()
        .map(redis::Client::open)
        .transpose()?;

    let scrape = metrics::router(config, pool.clone())?;
    let public = router(AppState::new(pool, config.clone(), redis.clone())?);

    let public = if let Some(release) = &config.release {
        let db = db::pool(url, config.pool_size.min(12), None)?;

        public.merge(release::files::routes(
            db,
            Store::new(config)?.context("Configure storage")?,
            release::github::Git::web(release)?,
            config,
        ))
    } else {
        public
    };

    let app = console::mount(public, config, url, redis, frontend)?
        .layer(middleware::from_fn(metrics::observe));

    Ok(Web {
        app,
        metrics: config.metrics_listen.zip(scrape),
    })
}

pub async fn serve(
    web: Web,
    addr: SocketAddr,
    shutdown: impl Future<Output = ()> + Send + 'static,
) -> Result<()> {
    let socket = TcpListener::bind(addr).await?;

    let metrics = if let Some((addr, app)) = web.metrics {
        let listener = TcpListener::bind(addr).await?;
        eprintln!("Metrics on {}", listener.local_addr()?);
        Some((listener, app))
    } else {
        None
    };

    eprintln!("Listening on {}", socket.local_addr()?);

    let server = axum::serve(
        socket,
        web.app.into_make_service_with_connect_info::<SocketAddr>(),
    )
    .with_graceful_shutdown(shutdown);

    match metrics {
        None => server.await?,
        Some((listener, metrics)) => tokio::select! {
            result=server.into_future()=>result?,
            result=axum::serve(listener,metrics).into_future()=>result?,
        },
    }

    Ok(())
}
