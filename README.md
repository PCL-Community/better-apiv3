# better-apiv3

A platform for distributing releases and managing signed update channels across organizations. It
uses Next.js, Hono, PostgreSQL, Redis, and S3-compatible object storage.

## Overview

`better-apiv3` provides a GitHub Primer-based administration console and a versioned HTTP API for
managing software projects, build targets, release artifacts, package repositories, storage mirrors,
Sparkle feeds, multilingual announcements, and lobby status services.

### Key Capabilities

- **Multi-Organization RBAC**: GitHub OAuth sign-in (PKCE S256) via Better Auth with explicit
  organization membership, GitHub organization/team/user access rules, four role tiers (`viewer`,
  `editor`, `maintainer`, `owner`), and full audit logging.
- **Release pipeline**: Build on a protected GitHub branch, verify OIDC-bound artifacts, sign
  updates and deliver to configured destinations from the release editor. Nightly channels follow
  new commits automatically.
- **Dual-signed channels**: Independent ML-DSA-87 and RSA-4096 signers verify and sign channel
  heads. Each head points to an immutable release index.
- **Mirror Synchronization**: Automated artifact replication to FTPS/SFTP and HTTP/HTTPS mirrors
  with AES-256-GCM encrypted credentials, readback verification, priority-based routing, and
  required-mirror release gating.
- **Multilingual Content**: Localized release notes and announcements with Markdown editing/preview,
  HTML sanitization, audience scoping, scheduling, and automatic fallback chains.
- **Production Operations**: Standalone web and worker container images, readiness/liveness probes,
  Prometheus metrics, PostgreSQL role hardening, consistency verification, and operational runbooks.

## Tech Stack

- **Web & Admin UI**: Next.js 16.5 (App Router), React 19, TypeScript 5.9, Primer React & Primer
  Primitives
- **API & Validation**: Hono 4, `@hono/zod-openapi`, Zod 4, Scalar API Reference (OpenAPI 3.1)
- **Data & Queue**: PostgreSQL 18, Drizzle ORM, Redis, BullMQ
- **Storage & Cryptography**: S3-compatible object storage (SeaweedFS / MinIO / AWS S3), Node.js 24
  native `crypto` (ML-DSA-87 & RSA-4096)
- **Auth & Observability**: Better Auth 1.7 (GitHub OAuth), pino structured logging, Prometheus
  metrics
- **Quality Assurance**: Vitest (unit & integration), Playwright (end-to-end), ESLint, GitHub
  Actions

## Prerequisites

- **Node.js** 24+
- **Bun** 1.4.5+
- **Podman** and `podman-compose` (or Docker Compose) for local infrastructure
- **GitHub OAuth App** with callback URL `http://localhost:3000/api/auth/callback/github` and scopes
  `read:user`, `user:email`, `read:org`

## Local Development

### Browse the local demo

On Linux with Node.js 24+, Bun and local Podman, run these commands from the repository root. Skip
the install if the project's dependencies are already up to date.

```bash
bun install --frozen-lockfile
bun run demo
```

Open the [project overview](http://127.0.0.1:3468/preview) once the URL appears in the terminal. The
first run builds a separate Next.js image and seeds the demo. No GitHub login, local database or
`.env.local` configuration is needed. Podman downloads missing base images on the first run.

- [Repository setup guide](http://127.0.0.1:3468/preview?guide=1)
- [Simulated GitHub installation](http://127.0.0.1:3468/preview?github=1)
- [Connected repository](http://127.0.0.1:3468/preview?github=1&linked=1)

Select `pcl-preview/toolkit` and `main` to try importing. The `pcl-preview/without-config`
repository demonstrates a missing build descriptor. Reopen the overview to renew a demo session.

Press `Ctrl+C` to cancel a build or stop the demo. Once the demo is running, you can also stop it
with `bun run demo --stop` from a second terminal. Run `bun run demo` again to resume. The launcher
reuses the image until the source or lockfile changes. Run `bun run demo --rebuild` to rebuild
without the layer cache after local dependency changes.

The Podman volumes `better-apiv3-demo-postgres` and `better-apiv3-demo-assets` preserve edits and
sample files across restarts. Keep the corresponding Podman secrets `better-apiv3-demo-password` and
`better-apiv3-demo-mirror` with the volumes.

Only the web gateway listens on the host, at `127.0.0.1:3468`. The app, PostgreSQL and Redis share
an isolated network namespace without external networking. GitHub responses are simulated. Package
downloads show a notice. The release worker stays off. The API reference pages load Scalar from
jsDelivr in the browser. Anyone with access to the loopback port can open the sample owner account,
so use fictitious data and keep the port local.

### Run the full stack with Compose

Copy `.env.example` to `.env.local` if you don't already have one. Set `BETTER_AUTH_SECRET`,
`GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`, and `BOOTSTRAP_OWNER_GITHUB_ID`. Configure
`MIRROR_CREDENTIAL_KEY` for mirrors and `S3_PUBLIC_BASE_URL` for public downloads.

```bash
docker compose --profile app up -d --build
curl -fsS --retry 20 --retry-connrefused --retry-delay 2 http://localhost:3000/v3/ready
```

The `app` profile uses the same local volumes as `bun run infra:up`. The one-time `setup` service
applies migrations and initializes the storage bucket before Web and Worker start. On Podman,
replace `docker compose` with `podman-compose`.

After signing in at [http://localhost:3000/login](http://localhost:3000/login), create the first
organization and grant ownership with your numeric GitHub ID.

```bash
docker compose --profile app run --rm --no-deps setup bun scripts/bootstrap-owner.ts \
  --github-id <github-id> --org-slug pcl --org-name "PCL Community"
```

Run `docker compose --profile app down` to stop the stack and keep the data volumes.

### Run Web and Worker on the host

```bash
# 1. Start local PostgreSQL, Redis, and SeaweedFS
bun run infra:up

# 2. Configure environment variables
cp .env.example .env.local
# Populate BETTER_AUTH_SECRET, GITHUB_CLIENT_ID, GITHUB_CLIENT_SECRET,
# BOOTSTRAP_OWNER_GITHUB_ID, MIRROR_CREDENTIAL_KEY, and S3_PUBLIC_BASE_URL

# 3. Install dependencies, apply database migrations, and initialize the S3 bucket
bun install
bun run db:migrate
bun run storage:init

# 4. Run the Next.js server and background worker in separate terminals
bun run dev
bun run worker
```

Open [http://localhost:3000/login](http://localhost:3000/login) and sign in with the GitHub account
configured in `BOOTSTRAP_OWNER_GITHUB_ID`. After the first sign-in creates the local user record,
bootstrap the initial organization and owner role:

```bash
bun run bootstrap:owner \
  --github-id <github-id> \
  --org-slug pcl \
  --org-name "PCL Community"
```

`BOOTSTRAP_OWNER_GITHUB_ID` acts as an initial sign-in allowlist; ownership is granted explicitly
through `bootstrap:owner` and recorded in the audit log.

## Production Deployment

Production container definitions and operational assets are included in the repository:

- **Container images**: `Dockerfile` (Node.js web server for Next.js and Hono) and
  `Dockerfile.worker` (BullMQ job worker)
- **Compose reference**: `compose.prod.example.yaml`
- **Database hardening**: `infra/postgres/prod-roles.sql` (least-privilege `apiv3_app` runtime role
  separated from `apiv3_migrator`)
- **Observability**: `infra/observability/` (Prometheus scrape/alert rules and Grafana dashboards)

The production web server uses one Node.js process and one port. Run `bun run build` then
`bun run start` to use the same entry point as the web image. Hono handles canonical `GET` and
`HEAD` requests under `/v3/` directly. Next.js handles the admin UI, authentication, writes and
other requests. Development uses the Next.js route handler for all public API calls.

See [load testing](tests/load/README.md) for the 300-user public read scenario.

### Operational Runbooks

Detailed procedures live under `docs/runbooks/`:

| Runbook                                                               | Scope                                                                      |
| --------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| [Deployment & Rollback](docs/runbooks/deployment.md)                  | Pre-deploy checks, migrations, rolling upgrades, smoke tests, and rollback |
| [Signing & Key Rotation](docs/runbooks/signing-and-key-rotation.md)   | Offline ML-DSA-87 / RSA-4096 key lifecycle and rotation                    |
| [Channel Renewal](docs/runbooks/manifest-renewal.md)                  | Renewing a signed channel head while keeping its release index             |
| [Mirror Troubleshooting](docs/runbooks/mirror-troubleshooting.md)     | Diagnosing mirror sync failures, readback mismatches, and retries          |
| [Pause & Incident Response](docs/runbooks/withdrawal-and-incident.md) | Pausing updates and checking external distribution                         |
| [Backup & PITR](docs/runbooks/backup-and-pitr.md)                     | PostgreSQL backup, point-in-time recovery, and verification drills         |

## API & Documentation

| Endpoint                                             | Access        | Description                                   |
| ---------------------------------------------------- | ------------- | --------------------------------------------- |
| `GET /v3/health`                                     | Public        | Liveness check                                |
| `GET /v3/ready`                                      | Public        | Readiness check (PostgreSQL, Redis, S3)       |
| `GET /v3/openapi.json` / `/docs`                     | Public        | Public OpenAPI 3.1 spec & Scalar UI           |
| `GET /api/v3/openapi.json` / `/admin/docs`           | Authenticated | Admin OpenAPI 3.1 spec & Scalar UI            |
| `GET /api/internal/metrics`                          | Bearer Token  | Prometheus metrics (`INTERNAL_METRICS_TOKEN`) |
| `GET /v3/{org}/{project}/channels/{channel}/head`    | Public        | Signed channel head                           |
| `GET /v3/{org}/{project}/indexes/{sha256}.json`      | Public        | Content-addressed release index               |
| `GET /v3/{org}/{project}/releases/{releaseId}/notes` | Public        | Localized release notes (`?locale=...`)       |

All Admin API errors follow RFC 9457 (`application/problem+json`) with machine-readable `code` and
`requestId` fields.

## Publishing releases

Follow the [automated publishing runbook](docs/runbooks/automated-publishing.md) to connect a
repository, register signing policies and configure distribution. Package repositories and
standalone Sparkle feeds use the [distribution signer](docs/runbooks/distribution-signer.md).

## Security & Access Control

- **Authentication**: GitHub OAuth with PKCE S256; implicit email-based account linking is disabled.
- **Sign-in Eligibility**: Enforced in Better Auth `databaseHooks.session.create.before` against
  `BOOTSTRAP_OWNER_GITHUB_ID`, `LOGIN_ALLOWED_GITHUB_IDS`, and organization `access_rules`
  (combinator configurable via `LOGIN_RULE_COMBINATOR=any|all`).
- **Role Resolution**: Effective role is the highest privilege across explicit
  `organization_members` assignments and dynamic `organization_role_grants` synced from GitHub
  rules.
- **Session & Transport Hardening**: 30-minute idle timeout, 12-hour absolute lifetime, `__Secure-`
  cookies in production, strict security headers (HSTS, `X-Frame-Options: DENY`,
  `frame-ancestors 'none'`), and `Origin` / `Sec-Fetch-Site` CSRF validation on all admin write
  routes.
- **Credential Protection**: Mirror credentials are encrypted at rest with AES-256-GCM
  (`MIRROR_CREDENTIAL_KEY`); lobby service tokens are shown once on creation and stored hashed.

## Commands

| Command                                          | Description                                               |
| ------------------------------------------------ | --------------------------------------------------------- |
| `bun run dev`                                    | Start the Next.js development server                      |
| `bun run build` / `start`                        | Build and run the production web server                   |
| `bun run worker`                                 | Start the BullMQ background worker in development         |
| `bun run worker:build` / `worker:start`          | Bundle and run the production worker                      |
| `bun run typecheck`                              | Run TypeScript type checking (`tsc --noEmit`)             |
| `bun run lint`                                   | Run ESLint across the repository                          |
| `bun run test`                                   | Run Vitest unit and integration tests                     |
| `bun run e2e`                                    | Run Playwright end-to-end tests                           |
| `bun run db:generate` / `db:migrate`             | Generate or apply Drizzle SQL migrations                  |
| `bun run db:reset-test`                          | Reset and migrate the test database (`TEST_DATABASE_URL`) |
| `bun run storage:init`                           | Initialize the S3 bucket                                  |
| `bun run bootstrap:owner`                        | Create an organization and assign its initial owner       |
| `bun run openapi:export`                         | Export `openapi/public.json` and `openapi/admin.json`     |
| `bun run openapi:check` / `openapi:compat`       | Validate exported specs and check backward compatibility  |
| `bun run verify:consistency`                     | Verify database and object storage consistency            |
| `bun run signing-key:generate`                   | Offline key generation                                    |
| `bun run infra:up` / `infra:down` / `infra:logs` | Manage local Podman infrastructure services               |

## Testing

```bash
# Unit and integration tests (resets TEST_DATABASE_URL and applies migrations)
bun run test

# End-to-end browser tests (starts Next.js + worker via Playwright)
bun run e2e
```

S3-backed publishing and release artifact tests additionally require Redis, SeaweedFS or MinIO, and
`S3_PUBLIC_BASE_URL`. Integration tests automatically skip S3-dependent publishing suites when
`S3_ENDPOINT` is unset.

## Repository Layout

```text
src/
  app/                      Next.js App Router pages and thin route handlers
  components/               GitHub Primer admin shell, navigation, dialogs, and shared UI
  infrastructure/           Environment, DB, Better Auth, HTTP, i18n, storage, and Redis adapters
  modules/                  Domain modules (access, organizations, projects, announcements,
                            lobby, mirrors, releases, publishing, jobs, audit)
  server/                   Hono public/admin applications and OpenAPI composition
  proxy.ts                  Edge/proxy cookie routing
worker/                     BullMQ job dispatcher, processors, and metrics endpoint
scripts/                    Operational, migration, OpenAPI, signing, and seed CLIs
infra/                      PostgreSQL role hardening and Prometheus/Grafana observability assets
docs/runbooks/              Production operational runbooks
drizzle/                    Drizzle SQL migrations
openapi/                    Committed OpenAPI 3.1 specifications
tests/                      Vitest unit/integration and Playwright E2E suites
```
