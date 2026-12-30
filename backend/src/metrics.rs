use crate::{config::Config, http::ApiError};
use anyhow::{Result, ensure};
use axum::{
    Router,
    extract::{MatchedPath, Request, State},
    http::{HeaderMap, StatusCode, header},
    middleware::Next,
    response::Response,
    routing::get,
};
use deadpool_postgres::Pool;
use prometheus::{
    Encoder, HistogramVec, IntCounterVec, IntGauge, IntGaugeVec, TextEncoder,
    register_histogram_vec, register_int_counter_vec, register_int_gauge,
};
use std::{
    sync::{Arc, LazyLock},
    time::Instant,
};
use tokio::sync::Semaphore;
use uuid::Uuid;

macro_rules! counters {
    ($id:ident,$name:literal,$help:literal,$labels:expr) => {
        pub(crate) static $id: LazyLock<IntCounterVec> =
            LazyLock::new(|| register_int_counter_vec!($name, $help, $labels).unwrap());
    };
}

counters!(
    REQUESTS,
    "apiv3_http_requests_total",
    "Responses grouped by route template and status.",
    &["surface", "route", "status"]
);

counters!(
    ERRORS,
    "apiv3_http_errors_total",
    "Responses grouped by API error code.",
    &["surface", "route", "code"]
);

counters!(
    LIMITS,
    "apiv3_rate_limit_rejections_total",
    "Requests rejected by rate limits.",
    &["bucket"]
);

counters!(
    DENIED,
    "apiv3_admission_rejected_total",
    "Requests rejected before admission.",
    &["group", "reason"]
);

counters!(
    AUTH,
    "apiv3_auth_decisions_total",
    "Completed OAuth callbacks.",
    &["outcome"]
);

counters!(
    EMERGENCY,
    "apiv3_emergency_requests_total",
    "Requests to the reserved control routes.",
    &["status"]
);

counters!(
    VERIFICATIONS,
    "apiv3_signature_verifications_total",
    "Checks of signer receipts.",
    &["scheme", "outcome"]
);

counters!(
    CACHE,
    "apiv3_public_cache_requests_total",
    "Public representation lookups.",
    &["kind", "outcome"]
);

counters!(
    FALLBACK,
    "apiv3_local_limits_total",
    "Requests using a local rate limit.",
    &["cause"]
);

pub(crate) static STREAMS: LazyLock<IntGauge> = LazyLock::new(|| {
    register_int_gauge!(
        "apiv3_sse_active_connections",
        "Active authenticated event streams."
    )
    .unwrap()
});

static DURATION: LazyLock<HistogramVec> = LazyLock::new(|| {
    register_histogram_vec!(
        "apiv3_http_request_duration_seconds",
        "Wall time until response headers.",
        &["surface", "route"],
        vec![
            0.001, 0.005, 0.01, 0.025, 0.05, 0.1, 0.15, 0.3, 0.5, 1., 5., 10.
        ]
    )
    .unwrap()
});

pub(crate) static WAIT: LazyLock<HistogramVec> = LazyLock::new(|| {
    register_histogram_vec!(
        "apiv3_dependency_duration_seconds",
        "Dependency call and queue time.",
        &["kind"],
        vec![
            0.0001, 0.0005, 0.001, 0.002, 0.005, 0.01, 0.025, 0.05, 0.1, 0.15, 0.3, 1., 3.
        ]
    )
    .unwrap()
});

#[derive(Clone, Copy)]
pub(crate) struct ErrorCode(pub &'static str);

pub async fn observe(req: Request, next: Next) -> Response {
    let path = req.extensions().get::<MatchedPath>().cloned();
    let route = path.as_ref().map_or("unmatched", MatchedPath::as_str);

    let surface = if route.starts_with("/v3/") {
        "public"
    } else if route.starts_with("/control/") {
        "control"
    } else if route.starts_with("/internal/") {
        "signing"
    } else if route.starts_with("/api/") {
        "automation"
    } else {
        "ui"
    };

    let start = Instant::now();
    let response = next.run(req).await;
    let status = response.status();
    let elapsed = start.elapsed().as_secs_f64();

    REQUESTS
        .with_label_values(&[surface, route, status.as_str()])
        .inc();
    DURATION
        .with_label_values(&[surface, route])
        .observe(elapsed);

    if let Some(ErrorCode(code)) = response.extensions().get::<ErrorCode>() {
        ERRORS.with_label_values(&[surface, route, code]).inc();
        let reason = match *code {
            "CAPACITY_EXCEEDED" | "STREAM_LIMIT" => "capacity",
            "JOB_QUOTA" => "queue_full",
            "UPLOAD_TIMEOUT" => "timeout",
            _ => "",
        };

        if !reason.is_empty() {
            DENIED.with_label_values(&[surface, reason]).inc();
        }
    }

    if status == StatusCode::TOO_MANY_REQUESTS {
        LIMITS.with_label_values(&[surface]).inc();
    }

    if surface == "control"
        && (matches!(route, "/control/logout" | "/control/security/revoke")
            || route.ends_with("/access"))
    {
        EMERGENCY.with_label_values(&[status.as_str()]).inc();
    }

    if route == "/control/callback" {
        let accepted = response
            .headers()
            .get(header::LOCATION)
            .and_then(|v| v.to_str().ok())
            .is_some_and(|u| u.starts_with("/admin"));

        AUTH.with_label_values(&[if accepted { "accepted" } else { "denied" }])
            .inc();
    }

    response
}

#[derive(Clone)]
struct Collector {
    db: Pool,
    token: Option<[u8; 32]>,
    budget: Arc<Semaphore>,
}

pub fn router(config: &Config, db: Pool) -> Result<Option<Router>> {
    let Some(addr) = config.metrics_listen else {
        return Ok(None);
    };

    let key = std::env::var("APIV3_METRICS_TOKEN").ok();
    ensure!(
        key.as_ref().is_none_or(|k| k.len() >= 32
            && k.len() <= 256
            && k.bytes().all(|b| b.is_ascii_graphic())),
        "APIV3_METRICS_TOKEN must have 32 to 256 printable ASCII characters"
    );

    ensure!(
        addr.ip().is_loopback() || key.is_some(),
        "Set APIV3_METRICS_TOKEN before exposing a non-loopback metrics listener"
    );

    let c = Collector {
        db,
        token: key.map(|s| openssl::sha::sha256(s.as_bytes())),
        budget: Arc::new(Semaphore::new(2)),
    };

    Ok(Some(
        Router::new().route("/metrics", get(scrape)).with_state(c),
    ))
}

async fn scrape(
    State(c): State<Collector>,
    headers: HeaderMap,
) -> Result<impl axum::response::IntoResponse, StatusCode> {
    if let Some(expected) = c.token {
        let value = headers
            .get(header::AUTHORIZATION)
            .and_then(|v| v.to_str().ok())
            .and_then(|s| s.strip_prefix("Bearer "))
            .ok_or(StatusCode::UNAUTHORIZED)?;

        if !openssl::memcmp::eq(&expected, &openssl::sha::sha256(value.as_bytes())) {
            return Err(StatusCode::UNAUTHORIZED);
        }
    }

    let _permit = c
        .budget
        .try_acquire()
        .map_err(|_| StatusCode::TOO_MANY_REQUESTS)?;
    let encoder = TextEncoder::new();
    let mut body = vec![];

    encoder
        .encode(&prometheus::gather(), &mut body)
        .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;

    let mut db = String::new();
    match c.database(&mut db).await {
        Ok(()) => db.push_str("apiv3_database_metrics_available 1\n"),
        Err(_) => db.push_str("apiv3_database_metrics_available 0\n"),
    }

    body.extend_from_slice(db.as_bytes());

    Ok((
        [
            (
                header::CONTENT_TYPE,
                "text/plain; version=0.0.4; charset=utf-8",
            ),
            (header::CACHE_CONTROL, "no-store"),
        ],
        body,
    ))
}

impl Collector {
    async fn database(&self, output: &mut String) -> Result<()> {
        let stats = self.db.status();
        let registry = prometheus::Registry::new();
        let gauge = |name: &str, description: &str, labels: &[&str]| -> Result<IntGaugeVec> {
            let values = IntGaugeVec::new(prometheus::Opts::new(name, description), labels)?;
            registry.register(Box::new(values.clone()))?;
            Ok(values)
        };

        let pool = gauge(
            "apiv3_db_pool_connections",
            "Web read pool status.",
            &["state"],
        )?;

        for (state, n) in [
            ("waiting", stats.waiting),
            ("available", stats.available),
            ("size", stats.size),
            ("max", stats.max_size),
        ] {
            pool.with_label_values(&[state]).set(n as i64);
        }

        let db = self.db.get().await?;
        let worker = db
            .query_one(
                "SELECT coalesce(extract(epoch FROM max(last_dispatch))::bigint, 0)
                 FROM worker_health",
                &[],
            )
            .await?;

        gauge(
            "apiv3_worker_last_dispatch_timestamp_seconds",
            "Latest worker dispatch poll.",
            &[],
        )?
        .with_label_values::<&str>(&[])
        .set(worker.get(0));

        let queue = gauge(
            "apiv3_jobs_queue_depth",
            "Background jobs per state.",
            &["kind", "state"],
        )?;

        let age = gauge(
            "apiv3_jobs_oldest_queued_seconds",
            "Age of the oldest runnable job.",
            &["kind", "state"],
        )?;

        for r in db
            .query(
                "SELECT
                     kind, state, count(*),
                     greatest(0, extract(epoch FROM now() - min(available_at))::bigint)
                 FROM jobs
                 WHERE state IN ('queued', 'running', 'retrying', 'uncertain', 'failed')
                 GROUP BY kind, state",
                &[],
            )
            .await?
        {
            let labels: [&str; 2] = [r.get(0), r.get(1)];
            queue.with_label_values(&labels).set(r.get(2));

            if matches!(labels[1], "queued" | "retrying") {
                age.with_label_values(&labels).set(r.get(3));
            }
        }

        let labels = &["organization", "project", "channel"];
        let left = gauge(
            "apiv3_channel_head_seconds_until_expiry",
            "Time to the first active distribution expiry.",
            labels,
        )?;

        let window = gauge(
            "apiv3_channel_head_renewal_window_seconds",
            "Renewal window.",
            labels,
        )?;

        for r in db
            .query(
                "SELECT
                     o.slug, p.slug, c.slug,
                     extract(epoch FROM m.expires_at - now())::bigint,
                     greatest(1, extract(epoch FROM m.expires_at - m.renewal_at)::bigint)
                 FROM channel_maintenance m
                 JOIN channels c ON m.channel_id = c.id
                 JOIN projects p ON p.id = c.project_id
                 JOIN organizations o ON o.id = p.organization_id",
                &[],
            )
            .await?
        {
            let tags: [&str; 3] = [r.get(0), r.get(1), r.get(2)];
            left.with_label_values(&tags).set(r.get(3));
            window.with_label_values(&tags).set(r.get(4));
        }

        let mirrors = prometheus::IntCounterVec::new(
            prometheus::Opts::new(
                "apiv3_mirror_sync_total",
                "Terminal mirror transfer events.",
            ),
            &["mirror_kind", "outcome"],
        )?;

        for r in db
            .query("SELECT mode, outcome, count FROM mirror_totals", &[])
            .await?
        {
            mirrors
                .with_label_values::<&str>(&[r.get(0), r.get(1)])
                .inc_by(r.get::<_, i64>(2) as u64);
        }

        registry.register(Box::new(mirrors))?;
        output.push_str(&TextEncoder::new().encode_to_string(&registry.gather())?);
        Ok(())
    }
}

pub(crate) async fn tick(pool: &Pool, worker: Uuid) -> Result<(), ApiError> {
    pool.get()
        .await?
        .execute(
            "INSERT INTO worker_health (id, last_dispatch)
             VALUES ($1, clock_timestamp())
             ON CONFLICT (id) DO UPDATE SET last_dispatch = excluded.last_dispatch",
            &[&worker],
        )
        .await?;

    Ok(())
}
