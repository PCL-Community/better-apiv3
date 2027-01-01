# better-apiv3

Manage signed software updates, package repositories, multilingual announcements and service status
across organizations. Maintainers publish a version from the release editor. The service coordinates
GitHub Actions, collects the build outputs, verifies signatures and updates each configured
destination. Scheduled channels follow new commits on the same project.

The API, authentication, worker, signing programs and operations CLI are written in Rust. The
administration console uses React, Primer, TanStack Router, TanStack Query and use-intl. Vite builds
the static assets. The Rust web process serves the pages and their same-origin API. Web and Worker
share one runtime image and run without Node.js or Bun.

## Try the console

From the repository root on Linux, install Bun 1.5, stable Rust, a C toolchain, pkg-config, OpenSSL
development files with ML-DSA support (3.5 or later) and rootless Podman. If you use Docker Compose,
follow the [local development quickstart](docs/quickstart/00-index.md).

```sh
bun install --frozen-lockfile --ignore-scripts
bun run demo
```

Open the [project overview](http://127.0.0.1:3468/preview) after the address appears. Use the
[setup guide](http://127.0.0.1:3468/preview?guide=1),
[simulated GitHub installation](http://127.0.0.1:3468/preview?github=1) or
[connected repository](http://127.0.0.1:3468/preview?github=1&linked=1) to try repository setup.
Select `pcl-preview/toolkit` and `main`. The `pcl-preview/without-config` fixture demonstrates a
missing build descriptor.

The first run builds the application and starts private PostgreSQL and Redis containers. The demo
uses a local GitHub simulator and independent sample credentials. It has no release worker.
Repository listings, release history and signing materials are examples. Anyone who can reach the
loopback port can use the sample owner account. Keep the demo local and use fictitious data.

To try sudo mode, run `bun run demo --enroll` in a second terminal while the demo is running. Enter
the one-time code in **Account security → Add a passkey** within ten minutes. Use a test passkey for
this local demo. Subsequent changes use the registered passkey.

Stop with Ctrl+C or run `bun run demo --stop` in another terminal. Run `bun run demo` again to
resume. Changes survive restarts in a demo-only volume keyed by the SQL schema digest. A new schema
gets its own volume. Use `bun run demo --rebuild` to refresh the image or choose another
`APIV3_DEMO_INSTANCE` to start with separate sample data. All instances use port 3468, so run one at
a time.

## Develop locally

The [quickstart](docs/quickstart/00-index.md) covers prerequisites, first sign-in and
troubleshooting.

The development stack uses PostgreSQL 18 and Redis 8. The test profile has its own services. Use a
fresh database with the [Rust schema](backend/sql). Keep the development, test and demo databases
separate.

```sh
bun install --frozen-lockfile --ignore-scripts
cp -n .env.example .env.local
cp -n backend/apiv3.example.yaml backend/apiv3.yaml
docker compose up -d postgres redis   # or podman-compose
```

Edit [the local environment](.env.example) and the [YAML settings](backend/apiv3.example.yaml). Set
`object_root` to an absolute, writable directory outside the checkout or configure an S3-compatible
bucket. To sign in, enable `console`, set `assets: console/dist`, set `allowed_github_ids` to a list
containing your numeric GitHub ID and use `http://localhost:3400` for the origin. Register
`http://localhost:3400/control/callback` in your GitHub OAuth App. Set `APIV3_GITHUB_ID`,
`APIV3_GITHUB_SECRET` and independent 32-byte keys for `APIV3_SESSION_KEY` and `APIV3_MIRROR_KEY`.
Generate each key separately with `openssl rand -hex 32`.

Once PostgreSQL is ready, run these commands from the repository root. The `ctl`, `dev`, `dev:api`,
`dev:web`, `worker`, `start` and `doctor` scripts read `.env.local` through
[scripts/env.ts](scripts/env.ts). Exported variables take precedence. For direct binary runs,
[set the process environment](docs/quickstart/03-configure.md) first.

```sh
bun run doctor
bun run ctl check
bun run ctl migrate
bun run ctl storage-init
bun run dev
```

Open [the console](http://localhost:3400/admin) and complete GitHub login once to record the
identity. An allowed account starts without an organization. In another terminal, replace `123456`
with the numeric GitHub ID of the first owner. Granting membership does not change the login policy.
Keep this ID in the list until another sign-in rule covers it.

```sh
bun run ctl bootstrap 123456 example "Example Organization"
```

Sign in again. Follow the [account guide](docs/runbooks/account-security.md) to enroll a passkey.
Routine work uses your organization role. For sensitive changes, the console asks for a passkey and
resumes the action in sudo mode. The default window lasts 15 minutes in the same session and
organization. Open the profile menu to see the time left or exit early. Critical changes such as
transferring ownership or rotating signing keys require fresh confirmation every time.

Vite serves the console at `http://localhost:3400` and forwards API requests to Rust on
`127.0.0.1:3401`. Keep both ports free. React and CSS edits apply through hot module replacement.
Restart `bun run dev` after Rust changes, or run `bun run dev:api` and `bun run dev:console` in
separate terminals to restart them independently. Use `bun run dev:web` to check a built bundle with
Rust's production content security policy.

For worker tasks, run `bun run build` once and `bun run worker` in a separate terminal. See the
[console guide](console/README.md) and [backend guide](backend/README.md) for build requirements,
tests and direct binary commands.

To use the development containers, stop host processes listening on port 3400. Supply the four
console and mirror credentials in `.env.local`, copy `infra/runtime/development.yaml` to
`config.yaml` in the repository root and add your GitHub ID to `console.allowed_github_ids`. The
development stack uses local object storage and the same OAuth callback.

```sh
podman-compose --env-file .env.local --profile app up --build -d
# After signing in once:
podman-compose --env-file .env.local --profile app exec web apiv3ctl bootstrap 123456 example "Example Organization"
```

## Publish

1. Configure the build GitHub App, signing hosts and optional GitHub Release App. Follow
   [deployment](docs/runbooks/deployment.md) and [signing](signer/README.md).
2. In the project settings, connect the protected repository and import `.apiv3/release.yml`.
   Configure the release channels, destinations, approval devices and signing keys. Register the
   delegation signed by both offline roots.
3. In **Releases**, create a version or open a draft, select the channel, enter the version and
   translations, then choose **Publish release**. The browser approves the exact plan. The release
   page reports build, verification, signing, delivery and follow-up status.

A scheduled channel checks for a new commit at the configured local time. For example, a base
version of `2.15.1` and a new commit beginning with `abcdef123456` give
`2.15.1-nightly.abcdef123456`. Nightly retains the baseline version code and skips GitHub Releases.
The macOS build counter advances separately. See the
[workflow and publication contract](docs/runbooks/automated-publishing.md).

## Commands

| Command                                  | Purpose                                                                          |
| ---------------------------------------- | -------------------------------------------------------------------------------- |
| `bun run demo`                           | Open an isolated local preview with sample content                               |
| `bun run doctor`                         | Check tools, config, environment and service connections in one pass             |
| `bun run dev`                            | Run Vite with HMR and the Rust API together                                      |
| `bun run dev:api`, `bun run dev:console` | Start only the development API or Vite                                           |
| `bun run dev:web`                        | Build the console and serve it from Rust Web                                     |
| `bun run build`                          | Build the Vite console and build the workspace binaries in release mode          |
| `bun run start`, `bun run worker`        | Run the built Web or Worker                                                      |
| `bun run ctl …`                          | Run `apiv3ctl` with the local configuration                                      |
| `bun run console:build`                  | Build the console to `console/dist`                                              |
| `bun run format:check`                   | Check formatting with Prettier without writing files                             |
| `bun run format`                         | Apply Prettier to supported files across the workspace                           |
| `bun run lint`, `bun run typecheck`      | Run ESLint, Clippy and TypeScript checks                                         |
| `bun run check`                          | Run formatting, lint, typecheck, OpenAPI and test checks                         |
| `bun run console:test`                   | Run the console unit tests with Bun                                              |
| `bun run test`                           | Run Rust workspace, console and development script tests                         |
| `bun run test:interop`                   | Run the public API, database, publication, mirror and browser suites             |
| `bun run test:capacity`                  | Exercise a signed pause and console activity during 300 concurrent reads         |
| `bun run openapi:export`                 | Regenerate the public and console specifications and console API types           |
| `bun run openapi:check`                  | Check both API documents and TypeScript declarations independently of formatting |

## Repository layout

| Directory                      | Contents                                                                              |
| ------------------------------ | ------------------------------------------------------------------------------------- |
| [backend](backend)             | Rust services, CLI, signing orchestration, SQL, integration tests and sample projects |
| [console](console)             | React pages, Primer styles, TanStack routes and queries, messages and browser tests   |
| [signer](signer)               | PKCS #11 hardware helper, test module and signing host setup                          |
| [infra](infra)                 | Container configuration, database roles, alerts and Grafana dashboard                 |
| [openapi](openapi)             | Generated [public](openapi/public.json) and [console](openapi/admin.json) contracts   |
| [scripts](scripts)             | Bun environment loader, development diagnostics and isolated demo launcher            |
| [docs/runbooks](docs/runbooks) | Deployment, publishing, monitoring and recovery procedures                            |

The public API is available at `/v3/openapi.json`. Enabling the console adds the interactive
reference at `/docs` and the authenticated console reference at `/admin/docs`. The client protocol
uses signed channel heads, content-addressed indexes, delegations, release notes, announcements,
lobby status, Sparkle feeds and APT and RPM repositories.

## Operations

- [Deployment and configuration](docs/runbooks/deployment.md)
- [Environment variables](docs/runbooks/environment.md)
- [Account security and recovery](docs/runbooks/account-security.md)
- [Automated channel publishing](docs/runbooks/automated-publishing.md)
- [Repository and Sparkle signing](docs/runbooks/distribution-signer.md)
- [Channel renewal](docs/runbooks/manifest-renewal.md)
- [Signing key rotation](docs/runbooks/signing-and-key-rotation.md)
- [Pausing an update](docs/runbooks/withdrawal-and-incident.md)
- [Mirror troubleshooting](docs/runbooks/mirror-troubleshooting.md)
- [Capacity and monitoring](docs/runbooks/service-capacity.md)
- [Backup and recovery](docs/runbooks/backup-and-pitr.md)
