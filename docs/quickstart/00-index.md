# Local development quickstart

Follow these steps to run the Rust services and sign in to the React console from a fresh checkout.
For a preview with sample data and simulated GitHub access,
[run the demo](../../README.md#try-the-console) instead.

1. [Install the tools](01-requirements.md) and check the loopback ports.
2. [Start PostgreSQL and Redis](02-services.md) with Docker Compose or Podman.
3. [Configure storage and sign-in](03-configure.md) in `.env.local` and `backend/apiv3.yaml`.
4. [Initialize the database and start Web](04-first-run.md).
5. [Sign in and create the first organization](05-sign-in-and-bootstrap.md).
6. [Troubleshoot setup](06-troubleshooting.md).

## Command sequence

Run these commands in the repository root. With Podman, substitute `podman-compose` for
`docker compose`.

```sh
bun install --frozen-lockfile --ignore-scripts
cp -n .env.example .env.local
cp -n backend/apiv3.example.yaml backend/apiv3.yaml
docker compose up -d postgres redis
```

Wait for both services to become healthy. [Edit the configuration](03-configure.md), including your
GitHub OAuth App credentials for console access, before continuing.

```sh
bun run doctor
bun run ctl check
bun run ctl migrate
bun run ctl storage-init
bun run dev
```

The development commands read `.env.local` through [scripts/env.ts](../../scripts/env.ts). Open
<http://localhost:3400/admin> using the exact origin from the configuration. For a production
deployment, see the [operations runbook](../runbooks/deployment.md).
