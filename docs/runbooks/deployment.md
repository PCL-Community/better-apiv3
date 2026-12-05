# Deployment & Rollback Runbook

## 1. Pre-Deployment Checklist

1. Confirm CI passed (`typecheck`, `lint`, `test`, `build`, `worker:build`, `openapi:check`,
   `openapi:compat`, `e2e`, and container builds).
2. Verify all required production secrets are provisioned (see `.env.example` and
   `compose.prod.example.yaml`):
    - `BETTER_AUTH_SECRET` (>= 32 bytes random)
    - `MIRROR_CREDENTIAL_KEY` (dedicated 32+ byte secret for AES-256-GCM mirror credential
      encryption)
    - `INTERNAL_METRICS_TOKEN` (Bearer token for `/api/internal/metrics`)
    - `DATABASE_URL` (`apiv3_app` runtime role) and separate migrator credentials (`apiv3_migrator`)
    - `REDIS_URL` (with auth enabled and `maxmemory-policy noeviction`)
    - `S3_*` credentials with `S3_CONDITIONAL_WRITE=true`
3. Apply PostgreSQL role hardening on new environments:
   ```bash
   psql "$MIGRATOR_DATABASE_URL" -f infra/postgres/prod-roles.sql
   ```

## 2. Rolling Deployment Procedure

1. **Run database migrations first** using the `apiv3_migrator` role:
   ```bash
   DATABASE_URL="$MIGRATOR_DATABASE_URL" bun run db:migrate
   ```
   Re-apply `infra/postgres/prod-roles.sql` if new tables were introduced.
2. **Deploy Web instances** (rolling restart, waiting for `/v3/ready` to return `200 OK`):
   ```bash
   curl -fsS https://api.example.com/v3/ready
   ```
3. **Deploy Worker instances** (graceful shutdown via `SIGTERM`, then start new image, waiting for
   `http://<worker>:9101/readyz` to return `200 OK`).
4. **Post-deploy smoke checks**:
    - `GET /v3/health` -> `200 {"status":"ok","time":"..."}`
    - `GET /v3/ready` ->
      `200 {"status":"ready","time":"...","checks":{"postgres":"ok","redis":"ok","storage":"ok"}}`
    - `GET /api/internal/metrics` with `Authorization: Bearer $INTERNAL_METRICS_TOKEN` -> Prometheus
      exposition text
    - Verify active channel manifest endpoint returns `200` with `ETag`, `Content-Digest`, and
      `Link` headers.

## 3. Rollback Procedure

1. **Application rollback**: Re-deploy the previous known-good container image tag for `web` and
   `worker`.
2. **Schema compatibility**: Migrations follow expand-and-contract; avoid destructive column drops
   in the same release as code changes so the previous image remains compatible.
3. **Emergency read-path verification**: Confirm `/v3/ready` is healthy and monitor
   `PublicApiHigh5xxRate` and `PublicApiHighLatency` alerts in Grafana.
