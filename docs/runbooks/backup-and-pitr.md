# Backup, PITR & Disaster Recovery Runbook

## 1. Backup Policy

- **PostgreSQL 18**:
    - Daily logical/physical base backups (`pg_basebackup` / managed snapshots) retained >= 30 days.
    - Continuous WAL archiving enabled for Point-in-Time Recovery (PITR), RPO <= 5 minutes.
- **S3 / SeaweedFS (Immutable Objects)**:
    - Bucket versioning enabled; lifecycle rules prevent accidental deletion of immutable
      `published/`, `patches/` (project-scoped `patches/{projectId}/...`), `manifests/`, and
      `signatures/` prefixes.
    - Cross-region or offsite replication for disaster recovery.
- **Redis 8**:
    - Treated as recoverable cache/queue/pubsub state (AOF enabled, `noeviction`). Rebuilding Redis
      from empty state is safe; worker maintenance reconciles pending mirror states and metrics.

## 2. PITR Restore Drill Procedure

1. Stop `web` and `worker` instances (or restore into an isolated staging environment for a drill).
2. Restore PostgreSQL to target timestamp `T` using base backup + WAL replay.
3. Ensure S3 contains all immutable objects written up to `T` (because immutable objects are never
   overwritten or deleted, S3 is naturally forward-compatible with any PITR timestamp `T`).
4. Run the consistency verification tool before opening public traffic:
   ```bash
   bun run verify:consistency
   ```
   This verifies:
    - Every `channel_manifest_pointers` row points to a `verified`, non-expired publication.
    - Every active manifest exists in S3 and matches its recorded SHA-256.
    - Every active manifest has valid, non-revoked `ml-dsa-87` and `rsa-4096` detached signatures.
    - Every `verified` artifact and delta patch exists in S3 with matching byte size.
5. Start `worker` and `web`, verify `/v3/ready` and `/readyz`, and flush/warm Redis caches as
   needed.
