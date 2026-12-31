# Start the services

The development stack needs PostgreSQL 18 and Redis 8. Both are defined in `compose.yaml` and are
the only services in the default profile, so no extra flags are required.

```sh
docker compose up -d postgres redis
```

With rootless Podman, use `podman-compose up -d postgres redis` instead. Both services wait for a
health check; the Web process requires Redis for shared request budgets and readiness reporting, and
the migration commands require PostgreSQL.

Confirm they are healthy:

```sh
docker compose ps
docker compose logs --tail=20 postgres redis
```

The default `compose.yaml` publishes the ports on `127.0.0.1` only:

| Service    | Host address      | Credentials in file | Database    |
| ---------- | ----------------- | ------------------- | ----------- |
| PostgreSQL | `127.0.0.1:55432` | user `app`          | `apiv3_dev` |
| Redis      | `127.0.0.1:56379` | no password         | —           |

The database password in `compose.yaml` and the one in `.env.example` must match. If you change
either, change both; PostgreSQL only applies `POSTGRES_PASSWORD` when it initialises a new volume.

## Test and demo services

The test profile starts its own PostgreSQL and Redis on ports 55433 and 56380. Leave it stopped
unless you run `bun run test:interop` or the browser suites. The demo launcher started by
`bun run demo` runs its own containers and ports; do not mix it with this manual stack.

## Resetting

Remove the volumes to start from an empty database. A schema that no longer matches the embedded
migrations blocks startup, so reset rather than patch a stale development database:

```sh
docker compose down -v postgres redis
docker compose up -d postgres redis
```

Next: [configure the process](03-configure.md).
