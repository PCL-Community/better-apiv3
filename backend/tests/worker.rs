mod common;

use apiv3::{
    config::{Config, S3Config, UploadConfig, WorkerConfig},
    jobs::{self, Outcome, Priority, Task},
    storage::{Store, Upload},
};
use axum::body::Body;
use deadpool_postgres::Pool;
use serde_json::json;
use sha2::{Digest, Sha256};
use std::env;
use uuid::Uuid;

async fn project(pool: &Pool, name: &str) -> Uuid {
    pool.get()
        .await
        .unwrap()
        .query_one(
            "WITH org AS (
                 INSERT INTO organizations (slug) VALUES ($1) RETURNING id
             )
             INSERT INTO projects (organization_id, slug)
             SELECT id, 'sample' FROM org
             RETURNING id",
            &[&name],
        )
        .await
        .unwrap()
        .get(0)
}

#[tokio::test]
#[ignore = "PostgreSQL"]
async fn two_tenants_crash_recovery_cancel_retry_and_fencing() {
    let (_, pool) = common::setup().await;
    let a = project(&pool, "a").await;
    let b = project(&pool, "b").await;
    let config = WorkerConfig {
        max_pending_bytes: 16,
        max_attempts: 2,
        ..Default::default()
    };

    let task = |project, key| Task {
        project,
        key,
        kind: "mirror",
        priority: Priority::Transfer,
        payload: json!({"file": key}),
        bytes: 8,
    };

    let mut c = pool.get().await.unwrap();
    let tx = c.transaction().await.unwrap();
    let first = jobs::enqueue(&tx, &config, task(a, "a")).await.unwrap();
    assert_eq!(
        first,
        jobs::enqueue(&tx, &config, task(a, "a")).await.unwrap()
    );
    jobs::enqueue(&tx, &config, task(a, "b")).await.unwrap();

    assert_eq!(
        jobs::enqueue(&tx, &config, task(a, "c"))
            .await
            .unwrap_err()
            .code(),
        "JOB_QUOTA"
    );

    jobs::enqueue(&tx, &config, task(b, "single"))
        .await
        .unwrap();

    assert!(
        jobs::claim(&pool, &config, Uuid::new_v4())
            .await
            .unwrap()
            .is_none()
    );

    tx.commit().await.unwrap();

    let mut attempts = vec![];

    for _ in 0..3 {
        attempts.push(
            jobs::claim(&pool, &config, Uuid::new_v4())
                .await
                .unwrap()
                .unwrap(),
        )
    }

    assert_ne!(attempts[0].project, attempts[1].project);

    assert!(
        jobs::claim(&pool, &config, Uuid::new_v4())
            .await
            .unwrap()
            .is_none()
    );

    let old = attempts.iter().find(|j| j.id == first).unwrap();
    old.heartbeat(&**c, &config).await.unwrap();
    old.progress(&**c, 40).await.unwrap();
    let current = jobs::snapshot(&**c, a, first).await.unwrap();
    assert_eq!(current["progress"], 40);

    c.execute(
        "UPDATE jobs SET lease_until = clock_timestamp() - interval '1 second' WHERE id = $1",
        &[&first],
    )
    .await
    .unwrap();

    assert!(old.heartbeat(&**c, &config).await.is_err());
    assert_eq!(jobs::recover(&**c).await.unwrap(), 1);

    let new = jobs::claim(&pool, &config, Uuid::new_v4())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(new.id, old.id);
    assert!(new.generation > old.generation);
    assert!(old.finish(&**c, Outcome::Done).await.is_err());

    new.finish(&**c, Outcome::Retry("REMOTE_BUSY"))
        .await
        .unwrap();

    let failed = jobs::snapshot(&**c, a, first).await.unwrap();
    assert_eq!(failed["state"], "failed");
    assert_eq!(failed["history"][1]["error"], "LEASE_EXPIRED");

    let tx = c.transaction().await.unwrap();
    assert!(jobs::retry(&tx, &config, a, first).await.unwrap());
    assert!(!jobs::retry(&tx, &config, a, first).await.unwrap());
    tx.commit().await.unwrap();

    let lease = jobs::claim(&pool, &config, Uuid::new_v4())
        .await
        .unwrap()
        .unwrap();

    let tx = c.transaction().await.unwrap();
    assert!(jobs::cancel(&tx, a, first).await.unwrap());
    tx.commit().await.unwrap();

    assert!(lease.finish(&**c, Outcome::Done).await.is_err());

    let last = jobs::snapshot(&**c, a, first).await.unwrap();
    assert_eq!(last["state"], "cancelled");
    assert_eq!(last["history"].as_array().unwrap().len(), 3);
    assert!(last["revision"].as_i64() > current["revision"].as_i64());
}

fn file(project: Uuid, plan: Uuid, reference: &str, bytes: &[u8]) -> Upload {
    Upload {
        project,
        plan,
        reference: reference.into(),
        digest: hex::encode(Sha256::digest(bytes)),
        bytes: bytes.len() as i64,
    }
}

async fn objects(config: Config) {
    let pool = common::database().await;
    let store = Store::new(&config).unwrap().unwrap();
    store.init().await.unwrap();
    store.init().await.unwrap();
    let a = project(&pool, "a").await;
    let b = project(&pool, "b").await;
    let plan = Uuid::new_v4();
    let mut c = pool.get().await.unwrap();
    let mut ids = vec![];

    for name in ["first", "second", "second"] {
        let r = store
            .receive(&pool, file(a, plan, name, b"test"), Body::from("test"))
            .await
            .unwrap();

        let tx = c.transaction().await.unwrap();
        r.commit(&tx).await.unwrap();
        tx.commit().await.unwrap();

        ids.push(r.object.id);
    }

    assert!(ids.iter().all(|id| id == &ids[0]));
    assert!(store.reconcile(&pool).await.unwrap().is_empty());

    assert!(
        store
            .reserve(&pool, file(a, plan, "first", b"wxyz"))
            .await
            .is_err()
    );

    let charge: i64 = c
        .query_one(
            "SELECT sum(bytes)::bigint FROM storage_objects WHERE project_id = $1",
            &[&a],
        )
        .await
        .unwrap()
        .get(0);

    assert_eq!(charge, 4);

    let r = store
        .receive(&pool, file(a, plan, "other", b"more"), Body::from("more"))
        .await
        .unwrap();

    assert!(
        store
            .reserve(&pool, file(a, plan, "busy", b"123"))
            .await
            .is_err()
    );

    let other = store
        .reserve(&pool, file(b, Uuid::new_v4(), "ok", b"1234"))
        .await
        .unwrap();

    assert!(
        store
            .reserve(&pool, file(b, Uuid::new_v4(), "more", b"5"))
            .await
            .is_err()
    );

    r.abort(&pool).await.unwrap();

    assert_eq!(
        store
            .reserve(&pool, file(a, Uuid::new_v4(), "full", b"5"))
            .await
            .err()
            .unwrap()
            .code(),
        "STORAGE_QUOTA"
    );

    c.batch_execute("UPDATE storage_objects SET touched_at = now() - interval '7 days'")
        .await
        .unwrap();
    assert!(!store.collect(&pool, other.object.id).await.unwrap());
    assert!(!store.collect(&pool, ids[0]).await.unwrap());
    assert!(store.collect(&pool, r.object.id).await.unwrap());

    other.abort(&pool).await.unwrap();
    c.execute("DELETE FROM object_refs WHERE ref_key = 'first'", &[])
        .await
        .unwrap();

    c.batch_execute("UPDATE storage_objects SET touched_at = now() - interval '7 days'")
        .await
        .unwrap();
    assert!(!store.collect(&pool, ids[0]).await.unwrap());

    c.execute("DELETE FROM object_refs WHERE ref_key = 'second'", &[])
        .await
        .unwrap();
    assert!(!store.collect(&pool, ids[0]).await.unwrap());

    c.batch_execute("UPDATE storage_objects SET touched_at = now() - interval '7 days'")
        .await
        .unwrap();

    let candidates = store.candidates(&pool).await.unwrap();
    assert_eq!(candidates.len(), 1);

    for obj in candidates {
        assert!(store.collect(&pool, obj.id).await.unwrap());
        assert!(store.read(&obj).await.is_err());
    }

    for body in ["a", "bbb", "cccc"] {
        assert_eq!(
            store
                .receive(&pool, file(b, plan, "test", b"abc"), Body::from(body))
                .await
                .err()
                .unwrap()
                .code(),
            "FILE_MISMATCH"
        );
    }

    assert_eq!(
        c.query_one("SELECT count(*) FROM storage_reservations", &[])
            .await
            .unwrap()
            .get::<_, i64>(0),
        0
    );
}

fn limits() -> UploadConfig {
    UploadConfig {
        max_file_bytes: 8,
        max_project_bytes: 8,
        max_temporary_bytes: 8,
        per_plan: 1,
        per_project: 2,
        max_active: 3,
        ..Default::default()
    }
}

#[tokio::test]
#[ignore = "PostgreSQL"]
async fn local_reservations_accounting_and_gc() {
    let dir = tempfile::tempdir().unwrap();

    objects(Config {
        upload: limits(),
        object_root: Some(dir.path().into()),
        ..Default::default()
    })
    .await
}

#[tokio::test]
#[ignore = "PostgreSQL and an isolated S3 endpoint"]
async fn s3_readback_and_reconciliation() {
    let endpoint = env::var("APIV3_TEST_S3_ENDPOINT").unwrap();
    assert!(endpoint.starts_with("http://127.0.0.1:"));

    let s3 = S3Config {
        endpoint,
        bucket: "updates-test".into(),
        region: "us-east-1".into(),
        public_base_url: "https://objects.example.org".into(),
    };

    objects(Config {
        s3: Some(s3),
        upload: limits(),
        ..Default::default()
    })
    .await
}

#[tokio::test]
#[ignore = "PostgreSQL"]
async fn interrupted_body_disk_pressure_and_unconfirmed_delete() {
    let pool = common::database().await;
    let a = project(&pool, "a").await;
    let plan = Uuid::new_v4();
    let root = tempfile::tempdir().unwrap();

    let mut config = Config {
        upload: UploadConfig {
            reserve_disk_bytes: u64::MAX,
            idle_seconds: 1,
            ..limits()
        },
        object_root: Some(root.path().into()),
        ..Default::default()
    };

    let store = Store::new(&config).unwrap().unwrap();

    assert_eq!(
        store
            .reserve(&pool, file(a, plan, "x", b"data"))
            .await
            .err()
            .unwrap()
            .code(),
        "UPLOAD_BUSY"
    );

    config.upload.reserve_disk_bytes = 0;
    let store = Store::new(&config).unwrap().unwrap();
    let broken = futures_util::stream::iter([Ok("d"), Err(std::io::Error::other("disconnect"))]);

    assert_eq!(
        store
            .receive(
                &pool,
                file(a, plan, "x", b"data"),
                Body::from_stream(broken)
            )
            .await
            .err()
            .unwrap()
            .code(),
        "UPLOAD_INTERRUPTED"
    );

    let pending = futures_util::stream::pending::<Result<&str, std::io::Error>>();

    assert_eq!(
        store
            .receive(
                &pool,
                file(a, plan, "x", b"data"),
                Body::from_stream(pending)
            )
            .await
            .err()
            .unwrap()
            .code(),
        "UPLOAD_TIMEOUT"
    );

    let conn = pool.get().await.unwrap();

    assert_eq!(
        conn.query_one("SELECT count(*) FROM storage_objects", &[])
            .await
            .unwrap()
            .get::<_, i64>(0),
        0
    );

    let r = store
        .receive(
            &pool,
            file(a, plan, "x", b"12345678"),
            Body::from("12345678"),
        )
        .await
        .unwrap();

    r.abort(&pool).await.unwrap();
    let path = root.path().join(r.object.key());
    let bytes = tokio::fs::read(&path).await.unwrap();
    tokio::fs::remove_file(&path).await.unwrap();
    tokio::fs::create_dir(&path).await.unwrap();

    conn.execute(
        "UPDATE storage_objects SET touched_at = now() - interval '7 days'",
        &[],
    )
    .await
    .unwrap();

    assert!(store.collect(&pool, r.object.id).await.is_err());

    assert_eq!(
        store
            .reserve(&pool, file(a, plan, "y", b"abc"))
            .await
            .err()
            .unwrap()
            .code(),
        "STORAGE_QUOTA"
    );

    tokio::fs::remove_dir(&path).await.unwrap();
    tokio::fs::write(&path, bytes).await.unwrap();
    assert!(store.collect(&pool, r.object.id).await.unwrap());
    assert!(!path.exists());
}
