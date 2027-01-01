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

Check that `APIV3_CONFIG` points to the intended YAML file and the `console` section is enabled. Set
`console.assets` to `console/dist`. Restart with `bun run dev` to generate Vite assets and load the
new HTML entry point.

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
rootless Podman or set `CONTAINER_ENGINE` to the Podman executable. For a Docker-only machine,
[start the development services](02-services.md) and follow the manual setup. To stop an existing
demo, run `bun run demo --stop` with the same `APIV3_DEMO_INSTANCE`.

## Port in use

A running Web process occupies the configured `listen` address. Stop it before restarting or change
the port along with `console.origin` and the OAuth callback. The demo uses port 3468. The default
development server uses port 3400.

## More diagnostics

- [Environment settings and their consumers](../runbooks/environment.md)
- [Backend build and test requirements](../../backend/README.md)
- [Deployment readiness](http://127.0.0.1:3400/v3/ready?scope=deployment)
