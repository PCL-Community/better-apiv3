use crate::{
    config::Config,
    http::ApiError,
    jobs::{self, Lease, Outcome},
    mirrors,
    storage::Store,
};
use deadpool_postgres::Pool;
use std::{sync::Arc, time::Duration};
use tokio::{
    task::JoinSet,
    time::{self, MissedTickBehavior},
};
use uuid::Uuid;

#[derive(Clone)]
pub struct Worker {
    pub id: Uuid,
    pub db: Pool,
    pub store: Store,
    pub config: Arc<Config>,
    pub git: Option<Arc<crate::release::github::Git>>,
}

impl Worker {
    pub fn new(db: Pool, config: Config) -> anyhow::Result<Self> {
        let store = Store::new(&config)?.ok_or_else(|| {
            anyhow::anyhow!("Configure object_root or s3 before starting a worker")
        })?;

        Ok(Self {
            id: Uuid::new_v4(),
            db,
            store,
            git: config
                .release
                .as_ref()
                .map(crate::release::github::Git::new)
                .transpose()?,
            config: Arc::new(config),
        })
    }

    async fn handle(&self, lease: &Lease) -> Result<(), ApiError> {
        match lease.kind.as_str() {
            "publication" | "release" | "nightly" | "cancel_build" => {
                crate::release::runner::execute(self, lease).await
            }
            "follow_up" => crate::publication::follow::execute(self, lease).await,
            "mirror" => mirrors::execute(&self.db, &self.store, lease, &self.config.worker).await,
            _ => {
                lease
                    .finish(&**self.db.get().await?, Outcome::Failed("UNKNOWN_TASK"))
                    .await
            }
        }
    }

    pub async fn execute(&self, lease: Lease) -> Result<(), ApiError> {
        let mut pulse = time::interval(Duration::from_secs(
            (self.config.worker.lease_seconds / 3) as u64,
        ));
        pulse.set_missed_tick_behavior(MissedTickBehavior::Delay);

        let task = self.handle(&lease);
        tokio::pin!(task);

        loop {
            tokio::select! {
                result = &mut task => return result,
                _ = pulse.tick() => lease
                    .heartbeat(&**self.db.get().await?, &self.config.worker)
                    .await?,
            }
        }
    }

    pub async fn maintenance(&self) -> Result<(), ApiError> {
        jobs::recover(&**self.db.get().await?).await?;
        crate::metrics::tick(&self.db, self.id).await?;

        if self.git.is_some() {
            crate::release::plans::due(&self.db, &self.config.worker, chrono::Utc::now()).await?;
            crate::publication::maintenance::due(&self.db, &self.config.worker).await?;
        }

        self.db
            .get()
            .await?
            .execute(
                "DELETE FROM storage_reservations WHERE expires_at <= clock_timestamp()",
                &[],
            )
            .await?;

        mirrors::maintain(&self.db, &self.config.worker).await?;

        Ok(())
    }

    pub async fn run(&self, shutdown: impl Future<Output = ()>) -> anyhow::Result<()> {
        self.store
            .probe()
            .await
            .map_err(|e| anyhow::anyhow!(e.code()))?;

        let mut running = JoinSet::new();
        let mut gc = JoinSet::new();

        let mut sweep = time::interval(Duration::from_secs(3600));
        sweep.set_missed_tick_behavior(MissedTickBehavior::Skip);

        let mut poll = time::interval(Duration::from_millis(300));
        let mut maintenance = time::interval(Duration::from_secs(5));
        poll.set_missed_tick_behavior(MissedTickBehavior::Skip);
        maintenance.set_missed_tick_behavior(MissedTickBehavior::Skip);

        tokio::pin!(shutdown);

        loop {
            tokio::select! {
                _ = &mut shutdown => break,

                _ = sweep.tick(), if gc.is_empty() => {
                    let worker = self.clone();

                    gc.spawn(async move {
                        match crate::retention::run(&worker.db, &worker.store, true).await {
                            Ok(report) if !report.failed.is_empty() => eprintln!(
                                "Object removal failed for {} objects",
                                report.failed.len(),
                            ),
                            Err(e) => eprintln!("Retention failed: {}", e.code()),
                            _ => (),
                        }
                    });
                }

                Some(done) = gc.join_next(), if !gc.is_empty() =>
                    if done.is_err() {
                        eprintln!("Retention interrupted")
                    },

                _ = maintenance.tick() => {
                    if let Err(e) = self.maintenance().await {
                        eprintln!("Maintenance failed: {}", e.code())
                    }
                }

                _ = poll.tick(), if running.len() < self.config.worker.concurrency => {
                    while running.len() < self.config.worker.concurrency {
                        match jobs::claim(&self.db, &self.config.worker, self.id).await {
                            Ok(Some(lease)) => {
                                let worker = self.clone();

                                running.spawn(async move {
                                    let id = lease.id;

                                    if let Err(e) = worker.execute(lease).await {
                                        eprintln!("Task {id}: {}", e.code())
                                    }
                                });
                            }
                            Ok(None) => break,
                            Err(e) => {
                                eprintln!("Claim failed: {}", e.code());
                                break
                            }
                        }
                    }
                }

                Some(done) = running.join_next(), if !running.is_empty() =>
                    if done.is_err() {
                        eprintln!("Worker task interrupted")
                    },
            }
        }

        running.shutdown().await;
        gc.shutdown().await;

        Ok(())
    }
}
