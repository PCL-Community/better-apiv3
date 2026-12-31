# better-apiv3

Manage signed software updates, package repositories, multilingual announcements and service status
across organizations. Maintainers publish a version from the release editor. The service coordinates
GitHub Actions, collects the build outputs, verifies signatures and updates each configured
destination. Scheduled channels follow new commits on the same project.

The API, authentication, worker, signing programs and operations CLI are written in Rust. The
administration console uses Next.js, React, Primer and next-intl. Next.js exports static assets at
build time. The Rust web process serves the pages and their same-origin API. Web and Worker use one
runtime image. Neither process needs Node.js or Bun on the server.

## Try the console

From the repository root on Linux, install Node.js 26, Bun 1.5, stable Rust, a C toolchain,
pkg-config, OpenSSL development files with ML-DSA support (3.5 or later) and rootless Podman. The
manual stack below also runs on Docker Compose; the demo launcher itself needs Podman.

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

Stop with Ctrl+C or run `bun run demo --stop` in another terminal. Run `bun run demo` again to
resume. Changes survive restarts in a demo-only volume keyed by the SQL schema digest. A new schema
gets its own volume. Use `bun run demo --rebuild` to refresh the image or choose another
`APIV3_DEMO_INSTANCE` to start with separate sample data. All instances use port 3468, so run one at
a time.

## Develop locally

For a step-by-step setup of a working local environment, including the failure points seen during
first start, follow the [quickstart](docs/quickstart/00-index.md).

The development stack uses PostgreSQL 18 and Redis 8. The test profile has its own services. Use a
fresh database with the [Rust schema](backend/sql). Keep the development, test and demo databases
separate.

```sh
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

Once PostgreSQL is ready, run these commands from the repository root. Run `bun run doctor` first to
check the tools, configuration, environment variables and connections in one pass. The `ctl`, `dev`,
`worker` and `start` scripts load `.env.local` through `scripts/env.mjs`; when calling a binary
directly, export the variables yourself (see
[configure the process](docs/quickstart/03-configure.md)).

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
For worker tasks, run `bun run build` once and `bun run worker` in a separate terminal. Restart
`bun run dev` after changing page assets or Rust code. See the [backend guide](backend/README.md)
for build requirements, tests and direct binary commands.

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

| Command                             | Purpose                                                                          |
| ----------------------------------- | -------------------------------------------------------------------------------- |
| `bun run demo`                      | Open an isolated local preview with sample content                               |
| `bun run doctor`                    | Check tools, config, environment and service connections in one pass             |
| `bun run dev`                       | Build the console and run the Rust web process in debug mode                     |
| `bun run dev:web`                   | Run the Rust web process without rebuilding the console                          |
| `bun run build`                     | Export the Next.js console and build the workspace binaries in release mode      |
| `bun run start`, `bun run worker`   | Run the built Web or Worker                                                      |
| `bun run ctl …`                     | Run `apiv3ctl` with the local configuration                                      |
| `bun run console:build`             | Export the console to `console/dist`                                             |
| `bun run format:check`              | Check formatting with Prettier without writing files                             |
| `bun run format`                    | Apply Prettier to supported files across the workspace                           |
| `bun run lint`, `bun run typecheck` | Run ESLint, Clippy and TypeScript checks                                         |
| `bun run check`                     | Run formatting, lint, typecheck, OpenAPI and test checks                         |
| `bun run test`                      | Run workspace tests and the console unit tests                                   |
| `bun run test:interop`              | Run the public API, database, publication, mirror and browser suites             |
| `bun run test:capacity`             | Exercise a signed pause and console activity during 300 concurrent reads         |
| `bun run openapi:export`            | Regenerate the public and console specifications and console API types           |
| `bun run openapi:check`             | Check both API documents and TypeScript declarations independently of formatting |

## Repository layout

| Directory                      | Contents                                                                                 |
| ------------------------------ | ---------------------------------------------------------------------------------------- |
| [backend](backend)             | Rust services, CLI, signing orchestration, SQL, integration tests and sample projects    |
| [console](console)             | Next.js pages and components, Primer styles, messages, client adapters and browser tests |
| [signer](signer)               | PKCS #11 hardware helper, test module and signing host setup                             |
| [infra](infra)                 | Container configuration, database roles, alerts and Grafana dashboard                    |
| [openapi](openapi)             | Generated [public](openapi/public.json) and [console](openapi/admin.json) contracts      |
| [scripts](scripts)             | Local demo launcher                                                                      |
| [docs/runbooks](docs/runbooks) | Deployment, publishing, monitoring and recovery procedures                               |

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
