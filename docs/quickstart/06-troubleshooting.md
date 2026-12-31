# Troubleshooting

Each entry describes a failure seen while setting up a local stack, what causes it and the shortest
fix. Most of them surface one after another: fixing the first exposes the second, so work down the
list instead of treating them as independent.

## `Error: Set APIV3_DATABASE_URL`

The variable did not reach the process. The `ctl`, `dev`, `worker` and `start` scripts load
`.env.local` through `scripts/env.mjs`, so first check that the file exists and has the line:

```sh
grep APIV3_DATABASE_URL .env.local
```

A direct binary invocation (`cargo run --bin apiv3ctl -- migrate` or `target/release/...`) does not
go through that loader. Export the file first:

```sh
set -a; . ./.env.local; set +a
```

`bun run doctor` reports which variables are missing.

## `Error: Configure object_root or s3 in the YAML file selected by APIV3_CONFIG`

`backend/apiv3.yaml` still has `object_root` commented out. Set an absolute path outside the
checkout, create the directory, and rerun `bun run ctl storage-init`. Do not configure both
`object_root` and `s3`; the loader rejects it.

## `GET /` or `/admin` returns `404 ROUTE_NOT_FOUND`

The `console:` block in `backend/apiv3.yaml` is commented out. The console pages, the `/` redirect
and the `/admin` routes are mounted only when that block exists. Enable it, restart Web and reload.
The console also needs `console/dist` to exist; `bun run dev` builds it automatically, and
`bun run console:build` does it alone.

## `Set APIV3_GITHUB_ID`, `Set APIV3_GITHUB_SECRET` or `Set APIV3_SESSION_KEY` at startup

The console is enabled but `.env.local` is missing credentials. Those three variables are required
once `console:` is active; the message names the one that is missing.

Run `bun run ctl check web` to catch this before starting the server: it constructs the Web service
and fails at the same point. A message about `Use distinct session and mirror keys` means
`APIV3_SESSION_KEY` and `APIV3_MIRROR_KEY` are equal; generate a separate value.

## `403 CSRF_ORIGIN_REJECTED` on `/control/login`

The browser origin does not equal `console.origin`. `localhost` and `127.0.0.1` are different
origins even on the same port. Open the address in `console.origin` and use that consistently,
including for the OAuth callback. The message body is in Chinese; the `code` field is the stable
part.

## `bun run demo` fails to start

The demo uses Podman-specific features (secrets, image volumes, `--remote=false`), so
`scripts/demo.mjs` requires `podman` or the command named in `CONTAINER_ENGINE`. On a machine with
Docker only it stops with a message pointing here: run the manual stack from
[start the services](02-services.md) instead. The demo port is 3468 and it starts its own PostgreSQL
and Redis containers, so stop any process on that port first.

## Port already in use

The Web listener is `listen` in `backend/apiv3.yaml` (default `127.0.0.1:3400`). Stop the other
process, or change both the YAML and `console.origin` together and restart. The database and cache
ports are published by `compose.yaml`.

## `apiv3ctl migrate` refuses the database

The binary records each migration with a SHA-256 checksum. A database created by another revision,
an interrupted restore or the test suite fails the check. Keep development, test and demo databases
separate, and start from an empty one after schema changes:

```sh
docker compose down -v postgres redis
docker compose up -d postgres redis
set -a; . ./.env.local; set +a
bun run ctl migrate
bun run ctl storage-init
```

## Still stuck

- `bun run ctl check` validates the YAML only; it does not check environment variables or
  connectivity.
- `/v3/ready` checks PostgreSQL, Redis and storage from the running process.
- The [environment reference](../runbooks/environment.md) lists every variable and its consumer.
- The [backend guide](../../backend/README.md) covers tests, direct binary commands and the
  workspace layout.
