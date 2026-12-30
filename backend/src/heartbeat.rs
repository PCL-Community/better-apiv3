use anyhow::{Context, Result, bail, ensure};
use reqwest::{Client, StatusCode, Url, redirect::Policy};
use secrecy::{ExposeSecret, SecretString};
use std::{env, time::Duration};
use tokio::time::Instant;

pub async fn run(endpoint: &str, seconds: &str, probe: &str, once: bool) -> Result<()> {
    let token =
        SecretString::from(env::var("APIV3_HEARTBEAT_TOKEN").context("Set APIV3_HEARTBEAT_TOKEN")?);

    ensure!(
        token
            .expose_secret()
            .strip_prefix("lobby_")
            .is_some_and(|s| s.len() == 43
                && s.bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"_-".contains(&b))),
        "Invalid lobby credential"
    );

    let seconds = seconds.parse::<u64>()?;
    ensure!(
        (5..=1800).contains(&seconds),
        "Choose an interval from 5 to 1800 seconds"
    );
    let endpoint = crate::config::web_origin(endpoint, true)?;
    ensure!(
        endpoint.path().ends_with("/heartbeat"),
        "Expected the service heartbeat URL"
    );
    let probe = Url::parse(probe)?;

    ensure!(
        matches!(probe.scheme(), "http" | "https")
            && matches!(probe.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"))
            && probe.username().is_empty()
            && probe.password().is_none()
            && probe.fragment().is_none(),
        "The health URL must be on the loopback interface"
    );

    let client = Client::builder()
        .no_proxy()
        .redirect(Policy::none())
        .timeout(Duration::from_millis((seconds * 1000 / 3).min(4000)))
        .build()?;
    let period = Duration::from_secs(seconds);

    loop {
        let started = Instant::now();

        let status = if client
            .get(probe.clone())
            .send()
            .await
            .is_ok_and(|r| r.status().is_success())
        {
            "operational"
        } else {
            "unavailable"
        };

        let answer = client
            .post(endpoint.clone())
            .bearer_auth(token.expose_secret())
            .json(&serde_json::json!({"status": status}))
            .send()
            .await;

        match answer.map(|r| r.status()) {
            Ok(code) if code.is_success() => {
                if once {
                    println!("{status}");
                    return Ok(());
                }
            }
            Ok(code)
                if once
                    || matches!(
                        code,
                        StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN | StatusCode::NOT_FOUND
                    ) =>
            {
                bail!("Heartbeat rejected ({code})")
            }
            Ok(code) => eprintln!("Heartbeat failed ({code})"),
            Err(_) if once => bail!("Heartbeat connection failed"),
            Err(_) => eprintln!("Heartbeat connection failed"),
        }

        tokio::time::sleep(
            period
                .saturating_sub(started.elapsed())
                .max(Duration::from_secs(5)),
        )
        .await;
    }
}
