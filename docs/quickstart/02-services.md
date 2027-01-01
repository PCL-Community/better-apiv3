# Start the services

The default [Compose configuration](../../compose.yaml) starts PostgreSQL 18 and Redis 8. Use these
commands with Docker Compose v2, or replace `docker compose` with `podman-compose` for rootless
Podman.

```sh
docker compose up -d postgres redis
docker compose ps
```

Wait until both services are healthy. If either fails to start, check its logs.

```sh
docker compose logs --tail=20 postgres redis
```

| Service    | Loopback address  | Local defaults                   |
| ---------- | ----------------- | -------------------------------- |
| PostgreSQL | `127.0.0.1:55432` | User `app`, database `apiv3_dev` |
| Redis      | `127.0.0.1:56379` | No password                      |

The PostgreSQL password in `.env.local` must match the existing database role. The
`POSTGRES_PASSWORD` setting in Compose only sets the initial password on a new volume. Changing that
setting alone leaves an existing role untouched.

## Keep the environments separate

The optional `test` profile exposes separate test services. `bun run test:interop` creates its own
temporary database and cache on random loopback ports. The [backend guide](../../backend/README.md)
explains when to start the optional S3 service.

`bun run demo` creates private PostgreSQL and Redis containers and publishes only the preview port.
It can run alongside this stack on the default ports. Keep development, test and demo credentials
and storage separate.

## Stopping and restarting

```sh
docker compose stop postgres redis
docker compose up -d postgres redis
```

These commands preserve the development volumes. If an existing schema no longer matches the
checkout, [check the migration error](06-troubleshooting.md#database-migrations) before making any
changes to the data.

[Configure the process](03-configure.md)
