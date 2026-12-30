use apiv3::{AppState, config::Config, db, router};
use axum::Router;
use deadpool_postgres::Pool;
use uuid::Uuid;

pub async fn setup() -> (Router, Pool) {
    let pool = database().await;
    let state = AppState::new(pool.clone(), Config::default(), None).unwrap();
    (router(state), pool)
}

pub async fn database() -> Pool {
    let url = std::env::var("APIV3_TEST_DATABASE_URL").expect("Set APIV3_TEST_DATABASE_URL");
    let config = url.parse::<tokio_postgres::Config>().unwrap();

    assert!(
        config
            .get_dbname()
            .is_some_and(|name| name.ends_with("_test")),
        "An isolated *_test database is required"
    );

    let schema = format!("test_{}", Uuid::new_v4().simple());
    let bootstrap = db::pool(&url, 1, None).unwrap();

    bootstrap
        .get()
        .await
        .unwrap()
        .batch_execute(&format!("CREATE SCHEMA {schema}"))
        .await
        .unwrap();

    let pool = db::pool(&url, 4, Some(&schema)).unwrap();
    db::migrate(&pool).await.unwrap();
    db::require_current(&pool).await.unwrap();

    pool
}
