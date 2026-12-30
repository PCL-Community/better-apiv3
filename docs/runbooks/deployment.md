# Deployment & Rollback Runbook

## 1. Prepare the service configuration

Copy the production [Compose template](../../compose.prod.example.yaml) to `compose.prod.yaml` in a
private deployment directory. Keep these files beside it and back them up before upgrades.

- `stack.env` supplies variables to Compose while it parses the template. Set `APIV3_REPO` to the
  absolute checkout path, `APIV3_BUILD_DIR` and `APIV3_RELEASE_DIR` to separate credential
  directories, and `POSTGRES_ADMIN_PASSWORD`, `REDIS_PASSWORD`, `S3_ACCESS_KEY_ID` and
  `S3_SECRET_ACCESS_KEY` for the bundled services. Set `POSTGRES_ADMIN_USER`, `POSTGRES_DB` and
  `S3_BUCKET` to match the deployment.
- `.env.prod` supplies the application environment to Web, Worker and Setup. Use the runtime role in
  `DATABASE_URL`. Keep database administration credentials in `stack.env` only. Use mode `0600` for
  both environment files. Set `AUTOMATION_GITHUB_APPS_FILE=/run/credentials/build/apps.json` here
  when enabling [automated publishing](automated-publishing.md#server-setup).
- `config.yaml` holds operational settings. Start with the
  [annotated example](../../config.example.yaml). All three services mount it read-only at
  `/etc/apiv3/config.yaml`. Allow the container users to read it.

```bash
# Run in the deployment directory after preparing both environment files and config.yaml.
docker compose --env-file stack.env -f compose.prod.yaml --profile setup config --quiet
docker compose --env-file stack.env -f compose.prod.yaml --profile setup build setup
docker compose --env-file stack.env -f compose.prod.yaml --profile setup run --rm --no-deps setup
```

Review the file for your deployment before running the service checks.

- Set `database.web` and `database.worker` separately. Each replica has its own pool. The example
  uses 20 connections and a 15-second statement timeout for Web, and 10 connections and a 30-second
  timeout for Worker. Without these sections, both processes default to 20 connections and 10
  seconds.
- Keep `worker.metricsPort` at `9101` for the reference health check and Prometheus target. The
  built-in default of `0` disables the Worker's HTTP listener. If you change the port, update the
  container health check, port mapping and monitoring target together.
- Follow the [capacity guide](service-capacity.md) for trusted peers, temporary storage, request
  limits and queue sizes. Review [passkey enrollment](account-security.md) before enabling
  `security.requirePasskey`.
- Keep passwords, tokens, OAuth credentials, storage credentials and GitHub App paths in the
  [service environment](../../.env.example). Move tuning values from older environment files and
  service definitions to their YAML sections. Environment variables cannot override YAML settings.

For a host installation, Web, Worker and the CLI look for `config.yaml` in their working directory.
If the file is absent, they use built-in defaults. To use a shared file elsewhere, set
`APIV3_CONFIG_FILE` to its path in each process. An explicit path must exist and be readable by that
process. For containers, use the path inside the container.

## 2. Pre-deployment checklist

1. Confirm CI passed (`typecheck`, `lint`, `test`, `build`, `worker:build`, `openapi:check`,
   `openapi:compat`, `e2e`, and container builds).
2. Verify the production environment against `.env.example` and `compose.prod.example.yaml`.
    - Set `APP_ORIGIN` to the public HTTPS origin. `BETTER_AUTH_URL` defaults to this value.
      Register the GitHub OAuth callback at `/api/auth/callback/github` and supply
      `GITHUB_CLIENT_ID` and `GITHUB_CLIENT_SECRET`.
    - `BETTER_AUTH_SECRET` (>= 32 bytes random)
    - `MIRROR_CREDENTIAL_KEY` (dedicated 32+ byte secret for AES-256-GCM mirror credential
      encryption)
    - `INTERNAL_METRICS_TOKEN` (Bearer token for `/api/internal/metrics`)
    - `DATABASE_URL` (`apiv3_app` runtime role) and separate migrator credentials (`apiv3_migrator`)
    - `REDIS_URL` (with auth enabled and `maxmemory-policy noeviction`)
    - `S3_*` credentials with `S3_CONDITIONAL_WRITE=true`
    - [GitHub App directories, storage space and signer setup](automated-publishing.md#server-setup)
3. The Setup command above checks both services. For a host deployment, inject production variables
   into the shell before running the check from the checkout. The host CLI does not load `.env.prod`
   automatically. Use `--service web` or `--service worker` when the services receive different
   credentials. `--file-only` validates only the YAML and requires an existing file.

    ```bash
    NODE_ENV=production bun run config:check --config ./config.yaml
    ```

    The checker validates settings locally. Verify access to dependencies and mounted credentials
    separately. Resolve any reported field or file errors before restarting.

4. On new environments, replace the password placeholders in a private copy of
   [the database role script](../../infra/postgres/prod-roles.sql). Run it with a database
   administrator account against the application database. The shell variables below hold the
   administrator connection URL and the path of that copy.

    ```bash
    psql "$ADMIN_DATABASE_URL" -v ON_ERROR_STOP=1 -f "$PRIVATE_ROLE_SCRIPT"
    ```

## 3. Deploy the services

Use a fresh database when moving from the manual upload service. For upgrades of an existing
automated publishing installation, back up the current database before applying migrations. Keep the
previous images, configuration and restorable data until the deployment passes its smoke checks.
Stop the old workers before starting the new ones.

1. **Run database migrations first** using the `apiv3_migrator` role:
    ```bash
    DATABASE_URL="$MIGRATOR_DATABASE_URL" bun run db:migrate
    ```
    Re-apply the role script after creating new tables to update grants and protect the audit log.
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

Configuration is read at startup. Recreate affected containers after changing the environment or
replacing mounted configuration files. Repeat the readiness checks after each restart.

## 4. Roll back

1. Stop publication and record any releases published since the switch. Check the current channel
   sequences against the signing ledgers.
2. Restore the previous `web` and `worker` images with their matching configuration, database and
   object storage.
3. Confirm `/v3/ready?scope=deployment` is healthy and monitor `PublicApiHigh5xxRate` and
   `PublicApiHighLatency` alerts in Grafana.
