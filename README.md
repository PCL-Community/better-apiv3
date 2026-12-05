# better-apiv3

Multi-organization project and release management platform. Includes a Primer-based Next.js admin
UI, Better Auth GitHub sign-in, organization and project roles, announcements, lobby status, storage
mirrors, release artifacts, presigned multipart uploads, persistent jobs, signed manifests,
deployments, and OpenAPI 3.1 docs.

## Tech Stack

* Next.js 16.5, React 19, TypeScript 5.9
* Primer React, Primer Primitives
* Hono 4, `@hono/zod-openapi`, Zod 4
* PostgreSQL 18, Drizzle ORM, drizzle-kit
* Better Auth 1.7, GitHub OAuth
* S3-compatible object storage, BullMQ, Redis
* ML-DSA-87 and RSA-4096 manifest signatures (Node 24 crypto)
* pino, Vitest, Playwright, GitHub Actions
* Dev environment: podman + podman-compose, PostgreSQL, Redis, SeaweedFS

## Prerequisites

* Node.js 24
* Bun 1.4.5
* podman and `podman-compose`
* A GitHub OAuth App
* `bsdiff` and `bspatch` on `PATH`, or explicit `BSDIFF_PATH` and `BSPATCH_PATH` values

GitHub OAuth App callback URL:

```text
http://localhost:3000/api/auth/callback/github
```

Required scopes: `read:user`, `user:email`, `read:org`.

## Local Setup

```bash
# 1. Start PostgreSQL, Redis, and SeaweedFS
podman-compose up -d

# 2. Prepare environment variables
cp .env.example .env.local
# Fill in BETTER_AUTH_SECRET, GITHUB_CLIENT_ID, GITHUB_CLIENT_SECRET,
# BOOTSTRAP_OWNER_GITHUB_ID, and an HTTPS S3_PUBLIC_BASE_URL for manifest downloads

# 3. Install dependencies, run migrations, initialize buckets and CORS
bun install
bun run db:migrate
bun run storage:init

# 4. Start the dev server and worker in separate terminals
bun run dev
bun run worker

```

Open [http://localhost:3000/login](http://localhost:3000/login) and sign in with an authorized
GitHub account.

After the first sign-in, run the controlled command to create an organization and assign the initial
Owner:

```bash
bun run bootstrap:owner \
  --github-id <github-id> \
  --org-slug pcl \
  --org-name "PCL Community"

```

`BOOTSTRAP_OWNER_GITHUB_ID` also acts as an initial sign-in allowlist. The command requires that the
GitHub account has already signed in once so a local `user` row exists. It records an audit entry
and does not automatically make the first person who signs in an admin.

## Common Commands

| Command                           | Purpose                                                 |
|-----------------------------------|---------------------------------------------------------|
| `bun run dev`                     | Start the Next.js dev server                            |
| `bun run build`                   | Build for production                                    |
| `bun run start`                   | Start the production build                              |
| `bun run typecheck`               | Run TypeScript type checking                            |
| `bun run lint`                    | Run ESLint                                              |
| `bun run test`                    | Run Vitest                                              |
| `bun run db:generate`             | Generate Drizzle migrations                             |
| `bun run db:migrate`              | Apply migrations                                        |
| `bun run db:reset-test`           | Reset and migrate the test database                     |
| `bun run openapi:export`          | Export `openapi/public.json` and `openapi/admin.json`   |
| `bun run bootstrap:owner`         | Create an organization and grant the initial Owner role |
| `bun run worker`                  | Start the background job worker                         |
| `bun run worker:build`            | Build the worker for production                         |
| `bun run worker:start`            | Run the built worker bundle                             |
| `bun run storage:init`            | Create S3 buckets and configure CORS                    |
| `bun run signing-key:generate`    | Generate a local signing key pair                       |
| `bun run sign:manifest`           | Sign a downloaded manifest for a scheme                 |
| `bun run infra:up` / `infra:down` | Start or stop local infrastructure                      |

## API and Docs

* Public API: `/v3`
* Public health check: `GET /v3/health`
* Public OpenAPI: `GET /v3/openapi.json`
* Public docs: `/docs`
* Admin API: `/api/v3`
* Admin OpenAPI: `GET /api/v3/openapi.json` (requires session)
* Admin docs: `/admin/docs` (requires session)
* Public current manifest: `GET /v3/{org}/{project}/updates/{channel}`
* Public immutable manifest: `GET /v3/{org}/{project}/manifests/{sha256}.json`
* Public signatures: `.mldsa` and `.rsa` suffixes
* Public release notes: `GET /v3/{org}/{project}/releases/{releaseId}/notes?locale=...`

Admin API errors consistently use `application/problem+json` and include `code` and `requestId`.

## Signing and Deployment

Manifest signing uses two independent signatures. The application only stores public keys and
verifies signatures; private keys must stay in CI or an offline signer.

1. Register an ML-DSA-87 public key and an RSA-4096 public key under project settings.
2. Open a release and choose a channel, then create a release preparation.
3. Download each candidate manifest. Sign the exact bytes with both private keys.
4. Upload both signatures. The server verifies them against the stored public keys.
5. Deploy the prepared release. Required mirrors must be ready first.

Example local signing:

```bash
bun run signing-key:generate -- --scheme ml-dsa-87 --out-dir ./ml
bun run signing-key:generate -- --scheme rsa-4096 --out-dir ./rsa
bun run sign:manifest -- \
  --manifest ./manifest.json \
  --scheme ml-dsa-87 \
  --key ./ml/ml-dsa-87.private.pem \
  --out ./manifest.json.mldsa
bun run sign:manifest -- \
  --manifest ./manifest.json \
  --scheme rsa-4096 \
  --key ./rsa/rsa-4096.private.pem \
  --out ./manifest.json.rsa
```

The signature context is fixed to `apiv3-manifest-v1`. RSA uses PSS with SHA-512 and a 64-byte salt.
Never commit private keys.

## Auth and Authorization Model

* GitHub OAuth uses PKCE S256 and requests the additional `read:org` scope.
* Sign-in eligibility is checked in `databaseHooks.session.create.before`. When rejected, it throws
  an `APIError`, redirecting the browser back to `/login` with the reason.
* Eligibility sources: `BOOTSTRAP_OWNER_GITHUB_ID`, `LOGIN_ALLOWED_GITHUB_IDS`, and GitHub user,
  organization, or team rules in `access_rules`.
* `LOGIN_RULE_COMBINATOR=any|all` controls how rules are combined (default: `any`).
* Explicit roles are stored in `organization_members`. Roles mapped from GitHub rules are stored in
  `organization_role_grants`, and the effective role is the highest role across both.
* Sessions expire after 30 minutes of inactivity or at an absolute lifetime of 12 hours. Production
  cookies use the `__Secure-` prefix.
* Accounts are not automatically merged by matching email;
  `account.accountLinking.disableImplicitLinking` is enabled.
* All admin write requests validate `Origin` or `Sec-Fetch-Site`.

## Directory Structure

```text
src/
  app/                      Pages and thin Route Handlers
  components/               Primer admin shell and shared components
  infrastructure/           env, db, auth, HTTP, storage, and Redis adapters
  modules/                  access, organizations, projects, announcements, lobby, mirrors, releases, jobs, audit
  server/                   Hono public/admin apps and OpenAPI setup
  proxy.ts                  Sign-in cookie routing only
worker/                     BullMQ dispatcher and job processors
scripts/                    bootstrap, migrations, storage init, OpenAPI export
tests/                      Unit and integration tests
drizzle/                    SQL migrations
openapi/                    Exported OpenAPI specs

```

## Testing

Integration tests run against a real PostgreSQL instance. `bun run test` resets the database pointed
to by `TEST_DATABASE_URL` and applies migrations. End-to-end tests start Next.js and the worker
through Playwright. Release uploads, signing, manifests, and deployments additionally need Redis,
SeaweedFS/MinIO, `S3_PUBLIC_BASE_URL`, and `BSDIFF_PATH`/`BSPATCH_PATH`. Tests skip the S3-backed
publishing integration test when `S3_ENDPOINT` is not configured.

```bash
bun run test

```

## Current Scope

P4 covers organizations, projects, targets, channels, announcements, lobby status, mirrors, release
artifacts, presigned multipart uploads, verification and promotion, persistent jobs with SSE,
external and generated bsdiff patches, FTP/HTTP mirror sync, signing-key management, manifest
generation and signing, deployments, withdrawal, pause manifests, renewal, release notes, and an
optional unsigned APIv2 compatibility projection.

P5 covers load testing, production diagnostics, backup drills, and final launch hardening.