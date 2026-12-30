use crate::{config::Config, http::ApiError};
use axum::{
    extract::{ConnectInfo, Request},
    http::HeaderMap,
};
use chrono::Utc;
use redis::aio::{ConnectionManager, ConnectionManagerConfig};
use std::{
    collections::HashMap,
    net::{IpAddr, SocketAddr},
    sync::Mutex,
    time::Duration,
};
use tokio::{
    sync::{OnceCell, Semaphore},
    time::timeout,
};

pub struct Limits {
    pub budgets: Semaphore,
    pub probes: Semaphore,
    pub heartbeat: Semaphore,
    local: Mutex<Local>,
    remote: Option<redis::Client>,
    connection: OnceCell<ConnectionManager>,
}

#[derive(Default)]
struct Local {
    minute: i64,
    counts: HashMap<String, u64>,
}

impl Local {
    fn hit(&mut self, mut peer: String, minute: i64) -> u64 {
        if self.minute != minute {
            self.counts.clear();
            self.minute = minute;
        }

        if self.counts.len() >= 10_000 && !self.counts.contains_key(&peer) {
            peer = String::new();
        }

        let count = self.counts.entry(peer).or_default();
        *count += 1;

        *count
    }
}

pub fn address(peer: Option<IpAddr>, headers: &HeaderMap, trusted: &[IpAddr]) -> Option<IpAddr> {
    let ip = peer?.to_canonical();

    if trusted.iter().any(|v| v.to_canonical() == ip)
        && let Some(value) = headers.get_all("x-forwarded-for").iter().next_back()
        && let Ok(raw) = value.to_str()
        && let Some(Ok(client)) = raw.rsplit(',').next().map(|p| p.trim().parse::<IpAddr>())
    {
        return Some(client.to_canonical());
    }

    Some(ip)
}

impl Limits {
    pub fn new(cfg: &Config, remote: Option<redis::Client>) -> Self {
        Self {
            budgets: Semaphore::new(cfg.public_concurrency),
            probes: Semaphore::new(512),
            heartbeat: Semaphore::new(32),
            local: Mutex::default(),
            remote,
            connection: OnceCell::new(),
        }
    }

    async fn connection(&self, client: &redis::Client) -> redis::RedisResult<ConnectionManager> {
        let config = ConnectionManagerConfig::new()
            .set_connection_timeout(Some(Duration::from_millis(500)))
            .set_response_timeout(Some(Duration::from_millis(800)))
            .set_number_of_retries(1);

        self.connection
            .get_or_try_init(|| ConnectionManager::new_with_config(client.clone(), config))
            .await
            .cloned()
    }

    pub async fn probe(&self) -> &'static str {
        let Some(client) = &self.remote else {
            return "skipped";
        };

        let ping = async {
            let mut conn = self.connection(client).await?;
            redis::cmd("PING").query_async::<String>(&mut conn).await
        };

        match timeout(Duration::from_millis(1500), ping).await {
            Ok(Ok(reply)) if reply == "PONG" => "ok",
            _ => "error",
        }
    }

    pub async fn count(&self, ip: Option<IpAddr>, namespace: &str) -> (u64, u64) {
        self.consume(
            namespace,
            &ip.map_or_else(|| "unknown".into(), |ip| ip.to_string()),
        )
        .await
    }

    pub async fn consume(&self, namespace: &str, subject: &str) -> (u64, u64) {
        let now = Utc::now().timestamp();
        let minute = now / 60;
        let retry = (60 - now.rem_euclid(60)) as u64;

        let Some(client) = self.remote.as_ref() else {
            return (
                self.local.lock().unwrap().hit(subject.to_string(), minute),
                retry,
            );
        };

        let key = format!("{}:public:{}:{}", namespace, subject, minute);

        let increment = async {
            let mut conn = self.connection(client).await?;

            redis::cmd("EVAL")
                .arg(
                    "local n=redis.call('INCR',KEYS[1]) \
                     if n==1 then redis.call('EXPIRE',KEYS[1],61) end \
                     return n",
                )
                .arg(1)
                .arg(key)
                .query_async::<u64>(&mut conn)
                .await
        };

        let _timer = crate::metrics::WAIT
            .with_label_values(&["redis"])
            .start_timer();

        match timeout(Duration::from_millis(1200), increment).await {
            Ok(Ok(count)) => (count, retry),
            _ => {
                crate::metrics::FALLBACK
                    .with_label_values(&["redis_failure"])
                    .inc();

                (
                    self.local.lock().unwrap().hit(subject.to_string(), minute),
                    retry,
                )
            }
        }
    }
}

pub fn busy() -> ApiError {
    ApiError::new(503, "CAPACITY_EXCEEDED", "服务繁忙，请稍后重试").retry(2)
}

pub fn peer(req: &Request, cfg: &Config) -> Option<IpAddr> {
    address(
        req.extensions()
            .get::<ConnectInfo<SocketAddr>>()
            .map(|c| c.0.ip()),
        req.headers(),
        &cfg.trusted_proxies,
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_direct_proxy_can_supply_the_last_address() {
        let mut headers = HeaderMap::new();
        headers.insert("x-forwarded-for", "192.0.2.1, 192.0.2.2".parse().unwrap());
        let proxy = "127.0.0.1".parse().unwrap();
        let peer = Some("::ffff:127.0.0.1".parse().unwrap());
        assert_eq!(address(peer, &headers, &[]), Some(proxy));
        assert_eq!(
            address(peer, &headers, &[proxy]),
            Some("192.0.2.2".parse().unwrap())
        );
        headers.append("x-forwarded-for", "invalid".parse().unwrap());
        assert_eq!(address(peer, &headers, &[proxy]), Some(proxy));
    }
}
