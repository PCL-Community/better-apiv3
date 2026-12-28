# Backup, PITR & Disaster Recovery Runbook

## 1. Backup Policy

- **PostgreSQL 18**:
    - Daily logical/physical base backups (`pg_basebackup` / managed snapshots) retained >= 30 days.
    - Continuous WAL archiving enabled for Point-in-Time Recovery (PITR), RPO <= 5 minutes.
- **S3 / SeaweedFS**
    - Enable bucket versioning for `automation/`, `repos/`, and `sparkle/`. Keep previous object
      versions and delete markers for at least the PostgreSQL recovery window.
    - Cross-region or offsite replication for disaster recovery.
- **Redis 8**:
    - Treated as recoverable cache/queue/pubsub state (AOF enabled, `noeviction`). Rebuilding Redis
      from empty state is safe; worker maintenance reconciles pending mirror states and metrics.

## 2. PITR Restore Drill Procedure

1. Stop `web` and `worker` instances (or restore into an isolated staging environment for a drill).
2. Restore PostgreSQL to target timestamp `T` using base backup + WAL replay.
3. Restore object versions referenced by the database at `T`. Check for Nightly builds, retired
   packages and repository snapshots that the worker may have pruned since `T`.
4. Run the consistency verification tool before opening public traffic.
    ```bash
    bun run verify:consistency
    ```
    Check the restored channel heads, release indexes, artifacts, Sparkle feeds and repository
    snapshots. Compare channel sequences against both signing ledgers before resuming publication.
    Follow the [renewal runbook](manifest-renewal.md) for expired heads.
5. Start `worker` and `web`, verify `/v3/ready` and `/readyz`, and flush/warm Redis caches as
   needed.
