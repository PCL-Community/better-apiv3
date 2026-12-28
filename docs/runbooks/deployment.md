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
    - [GitHub App directories, storage space and signer setup](automated-publishing.md#server-setup)
3. Apply PostgreSQL role hardening on new environments:
    ```bash
    psql "$MIGRATOR_DATABASE_URL" -f infra/postgres/prod-roles.sql
    ```

## 2. Deployment Procedure

Use a fresh database for the automated publishing schema. Keep the previous database and object
storage intact until the new deployment passes its smoke checks. Stop the old workers before
starting the new ones.

1. **Run database migrations first** using the `apiv3_migrator` role:
    ```bash
    DATABASE_URL="$MIGRATOR_DATABASE_URL" bun run db:migrate
    ```
    Re-apply `infra/postgres/prod-roles.sql` if new tables were introduced.
2. **Deploy Web instances** (rolling restart, waiting for `/v3/ready?scope=deployment` to return
   `200 OK`):
    ```bash
    curl -fsS https://api.example.com/v3/ready?scope=deployment
    ```
3. **Deploy Worker instances** (graceful shutdown via `SIGTERM`, then start new image, waiting for
   `http://<worker>:9101/readyz` to return `200 OK`).
4. **Post-deploy smoke checks**:
    - `GET /v3/health` -> `200 {"status":"ok","time":"..."}`
    - `GET /v3/ready?scope=deployment` ->
      `200 {"status":"ready","time":"...","checks":{"postgres":"ok","redis":"ok","storage":"ok"}}`
    - `GET /api/internal/metrics` with `Authorization: Bearer $INTERNAL_METRICS_TOKEN` -> Prometheus
      exposition text
    - For a published channel, fetch `GET /v3/{org}/{project}/channels/{channel}/head`. Check for a
      `200` response, an `ETag` and both signatures. Decode the Base64 payload and fetch
      `GET /v3/{org}/{project}/indexes/{index.sha256}.json`. Confirm the response body matches the
      signed index digest.

## 3. Rollback Procedure

1. Stop publication and record any releases published since the switch. Check the current channel
   sequences against the signing ledgers.
2. Restore the previous `web` and `worker` images with their matching database and object storage.
3. Confirm `/v3/ready?scope=deployment` is healthy and monitor `PublicApiHigh5xxRate` and
   `PublicApiHighLatency` alerts in Grafana.
