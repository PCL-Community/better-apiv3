# better-apiv3

P1 core skeleton for a multi-organization project manifest management platform. Includes a Next.js
admin UI, Better Auth GitHub sign-in, organization and member roles, auditing, Hono API, OpenAPI 3.1
documentation, and local development infrastructure.

## Tech Stack

* Next.js 16.5, React 19, TypeScript 5.9
* Tailwind CSS 4, shadcn/ui (Radix)
* Hono 4, `@hono/zod-openapi`, Zod 4
* PostgreSQL 18, Drizzle ORM, drizzle-kit
* Better Auth 1.7, GitHub OAuth
* pino, Vitest, GitHub Actions
* Dev environment: podman + podman-compose, PostgreSQL, Redis, SeaweedFS

## Prerequisites

* Node.js 24
* Bun 1.4.5
* podman and `podman-compose`
* A GitHub OAuth App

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
# Fill in BETTER_AUTH_SECRET, GITHUB_CLIENT_ID, GITHUB_CLIENT_SECRET, BOOTSTRAP_OWNER_GITHUB_ID

# 3. Install dependencies and run migrations
bun install
bun run db:migrate

# 4. Start the dev server
bun run dev

```

Open [http://localhost:3000/login](http://localhost:3000/login) and sign in with an authorized
GitHub account.

After the first sign-in, run the controlled command to create an organization and assign the initial
Owner:

```bash
bun run bootstrap:owner \
  --github-id 116699482 \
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
| `bun run format`                  | Run Prettier                                            |
| `bun run test`                    | Run Vitest                                              |
| `bun run db:generate`             | Generate Drizzle migrations                             |
| `bun run db:migrate`              | Apply migrations                                        |
| `bun run db:reset-test`           | Reset and migrate the test database                     |
| `bun run openapi:export`          | Export `openapi/public.json` and `openapi/admin.json`   |
| `bun run bootstrap:owner`         | Create an organization and grant the initial Owner role |
| `bun run infra:up` / `infra:down` | Start or stop local infrastructure                      |

## API and Docs

* Public API: `/v3`
* Public health check: `GET /v3/health`
* Public OpenAPI: `GET /v3/openapi.json`
* Public docs: `/docs`
* Admin API: `/api/v3`
* Admin OpenAPI: `GET /api/v3/openapi.json` (requires session)
* Admin docs: `/admin/docs` (requires session)

Admin API errors consistently use `application/problem+json` and include `code` and `requestId`.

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
  components/               shadcn/ui and shared components
  infrastructure/           env, db, auth, and HTTP adapter layers
  modules/                  access, organizations, audit
  server/                   Hono public/admin apps and OpenAPI setup
  proxy.ts                  Sign-in cookie routing only
scripts/                    bootstrap, migrations, OpenAPI export
tests/                      Unit and integration tests
drizzle/                    SQL migrations
openapi/                    Exported OpenAPI specs

```

## Testing

Integration tests run against a real PostgreSQL instance. `bun run test` resets the database pointed
to by `TEST_DATABASE_URL` and applies migrations.

```bash
bun run test

```

## Current Scope

P1 covers only infrastructure, authentication, organizations/members/roles, auditing, the Hono API,
and OpenAPI. Uploads, diffs, manifest releases, deployments, announcements, lobby, workers, Redis
business caching, and production deployment are out of scope for this phase.

Manifest format compatibility belongs to the output layer of a later release module and is not a
core model constraint of `apiv3`.