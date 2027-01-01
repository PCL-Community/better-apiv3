# Environment and configuration

Use [apiv3.example.yaml](../../backend/apiv3.example.yaml) for settings and
[.env.example](../../.env.example) for local process variables. Use different values for
development, tests, staging and production. The `dev`, `dev:api`, `dev:web`, `start`, `worker`,
`ctl` and `doctor` commands read the repository's `.env.local` through
[scripts/env.ts](../../scripts/env.ts). Exported variables take precedence. For direct binary runs,
supply the environment through the service manager, the shell or Compose. The local preview uses its
own isolated configuration.

## Service credentials

| Variable                                               | Consumers                                    | Value                                                                                                                                            |
| ------------------------------------------------------ | -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `APIV3_CONFIG`                                         | Web, Worker, ctl                             | Path to the YAML file. With no path, the binary uses loopback defaults with the console and publication disabled. The image sets a default file. |
| `APIV3_DATABASE_URL`                                   | Web, Worker, database commands               | PostgreSQL URL. Use `apiv3_app` for the services and `apiv3_migrator` for migrations, backups and restores.                                      |
| `APIV3_REDIS_URL`                                      | Web                                          | Redis URL. Use a separate instance per environment. Needed for shared request budgets and deployment readiness.                                  |
| `APIV3_GITHUB_ID`, `APIV3_GITHUB_SECRET`               | Web with console                             | Client ID and client secret of the sign-in OAuth App. Set the callback to `<console.origin>/control/callback`.                                   |
| `APIV3_SESSION_KEY`                                    | Web with console                             | 32 random bytes, encoded as 64 hex digits, shared by all Web replicas. Protects the stored GitHub grants.                                        |
| `APIV3_MIRROR_KEY`                                     | Web and Worker handling mirror credentials   | Independent 32-byte hex key. Web encrypts credentials and Worker reads them. Preserve it across deployments and restores.                        |
| `APIV3_S3_ACCESS_KEY_ID`, `APIV3_S3_SECRET_ACCESS_KEY` | Processes opening an S3 store                | Credentials for the configured bucket. Leave both absent for local storage.                                                                      |
| `APIV3_BUILD_APP_KEY_FILE`                             | Web and Worker with `release` configured     | Path to the build GitHub App's RSA private key in PEM format.                                                                                    |
| `APIV3_RELEASE_APP_KEY_FILE`                           | Worker with `release.release_app` configured | Path to a different GitHub App key for managing GitHub Releases. Mount only on Worker.                                                           |
| `APIV3_METRICS_TOKEN`                                  | Web with a metrics listener                  | 32–256 printable ASCII characters without spaces. Required for a non-loopback bind. Scrape with `Authorization: Bearer <token>`.                 |
| `APIV3_HEARTBEAT_TOKEN`                                | `apiv3ctl heartbeat` on a monitored host     | The credential generated on the corresponding lobby service page. Scope it to the probe process.                                                 |
| `TMPDIR`                                               | Web, Worker and tools                        | Writable temporary filesystem. Allow room for parallel upload reservations, repository generation and binary patches.                            |
| `SSL_CERT_FILE`                                        | PostgreSQL client and backup tools           | Optional path to the CA bundle when using a private PostgreSQL issuer. Include other required roots in that bundle.                              |

Generate each service key independently, for example with `openssl rand -hex 32`. Omit unused
variables. Empty strings can fail validation. Mount credentials outside the image and the checkout.
Keep different signing identities and device PINs on their own
[signing hosts](../../signer/README.md).

Use `postgres://USER:PASSWORD@HOST:5432/DATABASE?sslmode=require` for a remote PostgreSQL server and
`rediss://:PASSWORD@HOST:6379` for Redis with TLS. Use the hostname on the server certificate and
install the issuing CA. The backup utility selects libpq's `verify-full` for a required TLS
connection. Percent-encode reserved characters in URL credentials. The supplied Compose stack
connects over its private local network.

## YAML choices

- `listen` is the HTTP address. The bundled deployment binds `0.0.0.0:3400` inside the container and
  publishes only the host's loopback port. `metrics_listen` uses a separate socket. Configure
  `trusted_proxies` with exact IP addresses of directly connected proxies. The last forwarded IP is
  used only for a trusted peer.
- `namespace` separates counters and cache keys. Use 1–64 ASCII letters, digits, underscores or
  hyphens. Give each environment a distinct value as well as its own stores.
- `console.origin` is the browser origin, including a nonstandard port if used. Use an HTTPS DNS
  name without path, credentials, query or fragment. For local development use
  `http://localhost:3400`. `console.assets` points at the Vite output directory. For the image use
  `/app/console/dist`. Deploy `pages.json`, `index.html` and the bundled assets together.
  `bun run dev` uses Vite on `localhost:3400` and the debug API on `127.0.0.1:3401`. It keeps the
  same configuration and skips reading the assets directory. Use loopback metrics in this mode. See
  [console development](../../console/README.md#development).
- `console.allowed_github_ids` accepts numeric user IDs. Include the first operator. An ID grants
  sign-in eligibility. Use `bootstrap` to assign ownership. `require_all_rules` selects all enabled
  login rules instead of any one rule for other users.
- `console.require_passkey` defaults to `false`. Set it to `true` to show the enrollment requirement
  to all users in **Account security**. Both settings require a registered passkey for sensitive and
  critical changes. Routine work uses the existing role checks.
- `console.sudo_timeout_minutes` accepts an integer from 1 to 720 and defaults to 15. Use the same
  value on every Web replica. The window starts at verification and is shared across tabs in that
  session and organization. The deadline is fixed when the passkey is verified and cannot extend
  past twelve hours from sign-in. Changes to this setting apply to new windows only. Ending a
  session or losing the required access ends its window early. See
  [sudo mode](account-security.md#sudo-mode).
- Choose an absolute `object_root` or `s3`. The latter requires a path-style endpoint, bucket,
  region and HTTPS `public_base_url` addressing the root of that bucket. Use a root URL for the
  endpoint. HTTP is permitted only on loopback for the endpoint. The public object prefix must serve
  the exact stored bytes. A worker and automated builds both need storage.
- `release.public_base_url` is the external HTTPS API address used in callbacks and downloads.
  `build_app` and the optional `release_app` each have a numeric App ID and slug. See
  [automated publishing](automated-publishing.md). Only enable a destination once its credentials
  and signing services are ready.
- Sizes are bytes. Timers state their units in the property name. See
  [capacity and monitoring](service-capacity.md) for pool budgets, upload limits and retention.

## Validate the running roles

Run `apiv3ctl check` for the YAML, `apiv3ctl check web` with Web's environment, and
`apiv3ctl check worker` with Worker's. These checks construct the selected role and catch settings,
key and asset errors before serving traffic. Start the services and use
`GET /v3/ready?scope=deployment` for live PostgreSQL, Redis and storage checks. Verify the worker
heartbeat separately. Restart affected processes after changing configuration.

## Compose and test-only variables

Production Compose reads `DB_ADMIN_PASSWORD`, `DB_APP_PASSWORD`, `DB_MIGRATOR_PASSWORD` and
`REDIS_PASSWORD` from `stack.env`. Use separate random hex strings. `APIV3_REPO` sets the build
context when the stack lives outside the checkout. `APIV3_IMAGE` names the image. The
[deployment guide](deployment.md) lists the files read by each container.

The test scripts use `APIV3_TEST_DATABASE_URL`, `APIV3_TEST_REDIS_URL` and optionally
`APIV3_TEST_S3_ENDPOINT`. The latter uses the regular S3 credentials in an isolated test shell.
`PLAYWRIGHT_CHROMIUM_PATH` selects a browser binary. `CONTAINER_ENGINE` overrides engine detection
for the integration tests. The isolated demo uses local Podman even when tests use Docker.
`APIV3_DEMO_INSTANCE` selects a local demo namespace. Keep all of these settings out of service
environments.
