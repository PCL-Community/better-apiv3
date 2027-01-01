# Requirements

Use the repository root for the commands in this guide.

| Tool                              | Version                                                    | Purpose                                                    |
| --------------------------------- | ---------------------------------------------------------- | ---------------------------------------------------------- |
| Bun                               | 1.5                                                        | Workspace scripts, Vite, TypeScript and console unit tests |
| Rust                              | Stable, edition 2024                                       | Web, Worker and the CLI                                    |
| C toolchain and pkg-config        | Distribution packages                                      | Native dependencies                                        |
| OpenSSL development files and CLI | 3.5 or later with ML-DSA support                           | Signing, verification and generating development keys      |
| Containers                        | Docker Compose v2 or rootless Podman with `podman-compose` | Local PostgreSQL and Redis                                 |

```sh
bun --version
cargo --version
rustc --version
openssl version
docker compose version || podman-compose version
bun install --frozen-lockfile --ignore-scripts
```

Bun builds the React console with Vite. Rust serves its static assets. Node.js 26 is needed for the
[integration, browser and capacity tests](../../backend/README.md), so a missing Node.js
installation is a warning in `bun run doctor`. The local demo uses Podman-specific features and
requires rootless Podman on Linux.

## Local ports

| Service         | Port  | Configuration                                                           |
| --------------- | ----- | ----------------------------------------------------------------------- |
| Console         | 3400  | Vite on `localhost` in development, `listen` for the bundled Web server |
| Development API | 3401  | `127.0.0.1` for `bun run dev` and `bun run dev:api`                     |
| PostgreSQL      | 55432 | `postgres` in `compose.yaml`                                            |
| Redis           | 56379 | `redis` in `compose.yaml`                                               |
| Test PostgreSQL | 55433 | `testdb`                                                                |
| Test Redis      | 56380 | `testcache`                                                             |
| Test S3         | 58333 | `seaweedfs`                                                             |
| Demo preview    | 3468  | [scripts/demo.ts](../../scripts/demo.ts)                                |

If you change a published database or cache port, update the corresponding URL in `.env.local`. For
live development, keep ports 3400 and 3401 free. If you change the port for the bundled server,
update `console.origin` and the OAuth callback to match.

A GitHub OAuth App is needed for a real console sign-in. A build App, signing host, GitHub Release
App and release worker can wait until you configure automated publication.

[Start the services](02-services.md)
