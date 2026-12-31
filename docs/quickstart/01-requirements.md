# Requirements

Everything below is checked from the repository root. Node.js and Bun are build tools for the
console only; the Web and Worker processes read no JavaScript at runtime.

| Tool                    | Version                                                    | Used by                          |
| ----------------------- | ---------------------------------------------------------- | -------------------------------- |
| Bun                     | 1.5                                                        | workspace scripts, console build |
| Node.js                 | 26                                                         | console build and browser tests  |
| Rust                    | stable, edition 2024                                       | all binaries                     |
| C toolchain, pkg-config | distribution packages                                      | OpenSSL and SQLite builds        |
| OpenSSL                 | 3.5 or later, with ML-DSA                                  | signing and verification         |
| Container engine        | Docker Compose v2 or rootless Podman with `podman-compose` | PostgreSQL and Redis             |
| `openssl` CLI           | any recent                                                 | generating the 32-byte keys      |

Check what is installed:

```sh
bun --version
node --version
cargo --version
rustc --version
openssl version
docker compose version || podman-compose version
```

## Ports

The development stack binds loopback only. Stop any process that already uses these ports, or change
the published ports in `compose.yaml` and the URLs in `.env.local` together.

| Service                  | Port  | Source                           |
| ------------------------ | ----- | -------------------------------- |
| Web and console          | 3400  | `listen` in `backend/apiv3.yaml` |
| PostgreSQL, development  | 55432 | `compose.yaml`, `postgres`       |
| Redis, development       | 56379 | `compose.yaml`, `redis`          |
| PostgreSQL, test profile | 55433 | `compose.yaml`, `testdb`         |
| Redis, test profile      | 56380 | `compose.yaml`, `testcache`      |
| SeaweedFS (S3 test)      | 58333 | `compose.yaml`, `seaweedfs`      |
| Demo preview             | 3468  | `scripts/demo.mjs`               |

## Container engine

`compose.yaml` is an ordinary Compose file and works with Docker Compose v2 and with
`podman-compose`. The demo launcher `bun run demo` is different: `scripts/demo.mjs` invokes the
`podman` command directly, so it needs Podman on `PATH` and fails on a Docker-only machine. Use
`docker compose up -d postgres redis` for the development services either way.

The demo preview also needs no database setup of its own: it starts its own PostgreSQL and Redis
containers on port 3468 and seeds sample data. It cannot run at the same time as the manual stack
when both want port 3468 or 3400.

## Not needed for local development

Signing hosts, hardware tokens, GitHub App private keys and the release worker are optional. A
read-only public API works with only `object_root` configured; the console additionally needs GitHub
OAuth credentials. Skip `release` in the YAML until a repository and a build App exist.

Next: [start the services](02-services.md).
