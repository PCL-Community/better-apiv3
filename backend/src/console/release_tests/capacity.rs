use super::*;
use futures_util::StreamExt;
use std::{process::Stdio, time::Duration};
use tokio::{
    io::{AsyncBufReadExt, BufReader},
    net::TcpListener,
    process::Command,
    time::{Instant, timeout},
};

async fn revoke_observer(lab: &Lab, project: &str) {
    let token = cookie(&login(&lab.app).await);
    let overview = body(request(&lab.app, project, &token, None, 200).await).await;
    assert_eq!(overview["role"], "owner");

    let jobs = lab.get("jobs").await;
    let job = jobs["items"]
        .as_array()
        .unwrap()
        .iter()
        .find(|item| item["state"] == "queued")
        .unwrap()["id"]
        .as_str()
        .unwrap();

    let path = format!("{project}/jobs/{job}/events");
    let mut stream = request(&lab.app, &path, &token, None, 200)
        .await
        .into_body()
        .into_data_stream();

    let first = stream.next().await.unwrap().unwrap();
    assert!(std::str::from_utf8(&first).unwrap().contains("queued"));

    request(&lab.app, "/control/logout", &token, Some(""), 204).await;
    request(&lab.app, project, &token, None, 401).await;

    assert!(
        timeout(Duration::from_secs(3), stream.next())
            .await
            .unwrap()
            .is_none()
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "dedicated loopback capacity run"]
async fn capacity_pause_during_reads() {
    let lab = Lab::new("stable", policy(false)).await;
    let mut config = (*lab.worker.config).clone();
    config.public_per_minute = 1_000_000;
    config.namespace = lab.project.simple().to_string();

    let redis = redis::Client::open(std::env::var("APIV3_TEST_REDIS_URL").unwrap()).unwrap();
    let state = crate::AppState::new(lab.worker.db.clone(), config, Some(redis)).unwrap();
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let origin = listener.local_addr().unwrap();

    tokio::spawn(async move {
        let app =
            crate::router(state).into_make_service_with_connect_info::<std::net::SocketAddr>();
        axum::serve(listener, app).await.unwrap();
    });

    let server = format!("http://{origin}");
    let approval = lab.ready_to_sign("2.15.2", 1001, b"MZ desktop").await;
    let mut first = lab.signer(&approval, &server, 0).await;
    let mut second = lab.signer(&approval, &server, 1).await;

    assert!(first.once().await.unwrap());
    assert!(second.once().await.unwrap());
    lab.tick().await;
    lab.tick().await;
    lab.assert_state(approval.id, "published").await;

    let mut driver = Command::new("node")
        .arg("interop/capacity.mjs")
        .arg(origin.port().to_string())
        .stdout(Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .unwrap();

    let mut lines = BufReader::new(driver.stdout.take().unwrap()).lines();
    let loaded = timeout(Duration::from_secs(25), lines.next_line())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(loaded.as_deref(), Some("loaded"));

    let begin = Instant::now();
    let path = format!("plans/{}", approval.id);
    let revision = lab.detail(&approval).await["revision"].clone();
    let pause = lab
        .post(
            &path,
            json!({"edit":{"action":"pause", "id":approval.id, "revision": revision}}),
            200,
        )
        .await;
    let id = serde_json::from_value(pause["id"].clone()).unwrap();

    let submitted = begin.elapsed();
    revoke_observer(&lab, &format!("/control/projects/{}", lab.project)).await;
    let observed = begin.elapsed();

    lab.tick().await;
    lab.assert_state(id, "signing").await;
    assert!(first.once().await.unwrap());
    assert!(second.once().await.unwrap());
    lab.tick().await;
    lab.tick().await;
    lab.assert_state(id, "published").await;

    println!(
        "Pause submitted in {submitted:?}, login, overview, stream and revocation in {:?}, signed and activated in {:?}",
        observed - submitted,
        begin.elapsed() - observed,
    );

    let status = timeout(Duration::from_secs(50), driver.wait())
        .await
        .unwrap()
        .unwrap();
    println!("{}", lines.next_line().await.unwrap().unwrap());
    assert!(status.success());
}
