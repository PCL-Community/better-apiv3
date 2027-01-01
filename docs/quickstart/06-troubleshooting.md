# Troubleshooting

Run `bun run doctor` from the repository root. It lists failures first and leaves the database and
configuration unchanged. Use `bun run ctl check` to validate the complete YAML file.

## Missing database URL or failed PostgreSQL check

Confirm that `APIV3_DATABASE_URL` points to the development database. The
[environment loader](../../scripts/env.ts) gives exported variables priority over `.env.local`. An
empty or stale exported value can override the correct value in the file. Direct binary invocations
need the variable in their process environment.

Check that PostgreSQL is healthy, accepts TCP connections on the configured port and allows the
configured user to read the database. The Compose password only initializes a new database volume.

## Missing object storage

Set an absolute `object_root` in the YAML file selected by `APIV3_CONFIG`. Ensure your account can
write to the parent directory and run `bun run ctl storage-init`. If you use S3, remove
`object_root`, configure the bucket and provide its credentials instead.

## Database migrations

A fresh database needs `bun run ctl migrate`. A compatible older database can apply pending
migrations with the same command. If a recorded checksum differs, verify the selected database and
the checkout revision before proceeding. Keep existing data intact. Use a separate empty development
database for a fresh start. An interrupted restore must be completed before migration or startup.
See the [recovery guide](../runbooks/backup-and-pitr.md).

## `404 ROUTE_NOT_FOUND` on `/` or `/admin`

During development, open `http://localhost:3400/admin`. Port 3401 only serves the API. Check that
`APIV3_CONFIG` selects the intended YAML file and the `console` section is enabled. For the bundled
server, set `console.assets` to `console/dist` and run `bun run dev:web` to build and serve the
entry point and the page manifest together.

## Missing console credentials

Set `APIV3_GITHUB_ID`, `APIV3_GITHUB_SECRET` and `APIV3_SESSION_KEY`. Generate the session key and
mirror key independently with `openssl rand -hex 32`. Once the console has been built,
`bun run ctl check web` checks these settings without starting another Web listener.

## `403 CSRF_ORIGIN_REJECTED` on `/control/login`

Open the exact URL configured in `console.origin`. The browser treats `localhost` and `127.0.0.1` as
different origins. Use `http://localhost:3400` for the default local console and register
`http://localhost:3400/control/callback` as the GitHub OAuth callback.

## Demo startup

[The demo launcher](../../scripts/demo.ts) uses Podman secrets and local container storage. Install
rootless Podman on Linux. If you export `CONTAINER_ENGINE=docker` for the integration tests, the
demo still uses local `podman`. To select a custom Podman executable, set `CONTAINER_ENGINE` to its
path. On a Docker-only machine, [start the development services](02-services.md) and follow the
manual setup. To stop an existing demo, run `bun run demo --stop` with the same
`APIV3_DEMO_INSTANCE`.

## Port in use

Live development requires `localhost:3400` for Vite and `127.0.0.1:3401` for Rust. Stop any previous
processes using those ports. The bundled server uses `listen` from the YAML file. If you change its
address, update `console.origin` and the OAuth callback. The demo uses port 3468.

## More diagnostics

- [Environment settings and their consumers](../runbooks/environment.md)
- [Backend build and test requirements](../../backend/README.md)
- [Deployment readiness](http://localhost:3400/v3/ready?scope=deployment)
