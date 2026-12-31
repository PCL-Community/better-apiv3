# Quickstart

A local development environment from a fresh checkout to a signed-in console. These pages describe
the shortest working path. They do not cover builds from GitHub, signing hosts, destinations or
publication; use the [operations runbooks](../runbooks/deployment.md) for deployment and the
[backend guide](../../backend/README.md) for direct binary commands and tests.

Read the pages in order. Each one ends with a check you can run before moving on.

1. [Requirements](01-requirements.md) — toolchain, ports and what the checks expect.
2. [Start the services](02-services.md) — PostgreSQL and Redis with Compose.
3. [Configure the process](03-configure.md) — `.env.local`, `backend/apiv3.yaml` and how the
   variables reach the binaries.
4. [Create the schema and run Web](04-first-run.md) — migrate, storage, then `bun run dev`.
5. [Sign in and create the first organization](05-sign-in-and-bootstrap.md) — GitHub OAuth App, the
   browser origin, `bootstrap` and passkey enrollment.
6. [Troubleshooting](06-troubleshooting.md) — the errors seen most often during setup.

Keep the development, test and demo databases separate. The development stack uses PostgreSQL 18 and
Redis 8 and listens on loopback only.

## Short version

For a machine that already has the toolchain and a container engine:

```sh
bun install --frozen-lockfile --ignore-scripts
cp -n .env.example .env.local
cp -n backend/apiv3.example.yaml backend/apiv3.yaml
docker compose up -d postgres redis

# Edit .env.local and backend/apiv3.yaml (see 03-configure.md), then:
bun run doctor
bun run ctl check
bun run ctl migrate
bun run ctl storage-init
bun run dev
```

`ctl`, `dev`, `worker` and `start` load `.env.local` through `scripts/env.mjs`, so no shell export
is needed. `doctor` checks the tools, configuration, environment and connections in one pass and
prints a fix for every problem it finds.

The console is served at <http://localhost:3400/admin>. Use `localhost`, not `127.0.0.1`: the
configured `console.origin` must match the address in the browser.
