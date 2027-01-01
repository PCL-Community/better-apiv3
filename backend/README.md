# Backend

The Cargo workspace at the repository root builds the HTTP server, worker, operations CLI, signing
programs and PKCS #11 helper. Run commands below from the repository root. See the
[local setup](../README.md#develop-locally) for Bun commands and the
[environment guide](../docs/runbooks/environment.md) for the process settings.

## Processes

| Binary                 | Responsibility                                                                                                            |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `apiv3-web`            | Client reads, object downloads, build callbacks, signing API, GitHub login, administration API and the Vite-built console |
| `apiv3-worker`         | Leased jobs, scheduled builds, publication, renewal, mirrors, retention and worker heartbeat                              |
| `apiv3ctl`             | Configuration checks, schema setup, onboarding, OpenAPI, storage, backup, restore and lobby probes                        |
| `apiv3-root`           | Offline policy signature, assembly and verification                                                                       |
| `apiv3-signer`         | Channel, Sparkle feed and repository signing on dedicated hosts                                                           |
| `apiv3-package-signer` | Separate signing endpoint for build-time RPM packages and Sparkle archives                                                |
| `apiv3-demo`           | Local preview, compiled only with the `demo` feature by `bun run demo`                                                    |

Web and Worker must use the same schema, namespace, storage and release settings. Each executable
loads its own credentials. Start with a fresh PostgreSQL 18 database. The migration sequence is
embedded in the binaries and recorded with SHA-256 checksums. Add a migration to [sql](sql) and
register it in [db.rs](src/db.rs) for each schema change. An unfinished restore blocks startup.

## Build and run directly

Use stable Rust with the 2024 edition, a C toolchain, pkg-config and OpenSSL 3.5 or newer with
ML-DSA. SQLite is built from the bundled source. Build the console with Bun 1.5.

```sh
bun install --frozen-lockfile --ignore-scripts
bun run console:build
cargo build --locked --workspace --bins

export APIV3_CONFIG="$PWD/backend/apiv3.yaml"
# Export the database URL and the other credentials needed by this process.
target/debug/apiv3ctl check
target/debug/apiv3ctl migrate
target/debug/apiv3ctl storage-init
target/debug/apiv3ctl check web
target/debug/apiv3ctl check worker
target/debug/apiv3-web
```

For live console development, run `bun run dev` from the workspace root. Its debug Web binary uses
`--dev-api` to serve API requests on `127.0.0.1:3401` without reading the asset directory. Vite
handles the browser connection on `http://localhost:3400`. See the
[console guide](../console/README.md) for details. The regular Web command and `apiv3ctl check web`
require the complete bundle, including `pages.json`, when the console is enabled.

Run `target/debug/apiv3-worker` separately. For a read-only API without the console, omit the
`console` section. A worker requires a local object directory or S3. See
[deployment](../docs/runbooks/deployment.md) for the production image, database roles, external
tools and readiness checks. Install the [signing programs](../signer/README.md) independently.

## Verify changes

Run `bun run check` to check Rust and Prettier formatting, lint, types, the OpenAPI contracts and
the workspace, console and development script tests.

The default test command skips cases that require external services. For full integration tests, run
as an unprivileged user. `bun run test:interop` and `bun run test:capacity` select Podman first,
then Docker. Set `CONTAINER_ENGINE` to choose a specific executable. On Docker-only hosts, export
`CONTAINER_ENGINE=docker` for the recovery and TLS scripts. The scripts create disposable PostgreSQL
and Redis instances bound to random loopback ports. Use a host with OpenSSL, GnuPG and its agent,
gpgv, OpenSSH, curl with SFTP and FTPS, RPM signing and build tools, createrepo_c, dpkg, dpkg-deb,
xz, gzip, zip, unzip, bsdiff, bspatch and PostgreSQL 18 client tools on PATH. The browser and
interoperability suites run TypeScript directly with Node.js 26.

```sh
(cd console && bunx playwright install chromium)

bun run test:interop
bash backend/interop/recovery.sh
bash backend/interop/tls.sh
```

Use `PLAYWRIGHT_CHROMIUM_PATH` to select a local Chromium. The suite checks signed updates, key
rotation, renewal, pause, expiration and conditional requests across two server instances. A sample
project exercises the build and upload protocol, package signing, mirror transfers and publication.
The browser tests check changes made in the console through the public API. GitHub responses are
simulated locally and the signing tests use throwaway identities.

To add the S3 tests, start the development object-store profile and export these test-only values in
the shell that runs interop and recovery. Use an isolated storage service because the tests write
objects to the dedicated `updates-test` bucket.

```sh
podman-compose --profile test up -d seaweedfs
export APIV3_TEST_S3_ENDPOINT=http://127.0.0.1:58333
export APIV3_S3_ACCESS_KEY_ID=devaccess
export APIV3_S3_SECRET_ACCESS_KEY=devsecret
```

### Additional checks

- `bun run test:capacity` creates a separate database, publishes a signed update and checks a
  channel pause, session revocation and task streaming while 300 clients read the public API. Run it
  on an otherwise idle machine. See [capacity](../docs/runbooks/service-capacity.md).
- `bash backend/interop/packages/check.sh` exercises real APT and DNF installation and upgrade of
  test packages. It needs x86-64 Linux, rootless Podman, DNF 5 and a disposable
  `APIV3_TEST_DATABASE_URL` ending in `_test`. It uses a Debian container and a temporary RPM
  installation root. The application on the host is untouched.
- `APIV3_IMAGE=localhost/better-apiv3:dev bash backend/interop/deployment.sh` checks the built
  runtime image, database grants, storage, monitoring, recovery and shutdown in a temporary network.
  Build it with `podman build -t localhost/better-apiv3:dev .` first.

Use `bun run openapi:export` after a contract change. The public and administrative specifications
live in [openapi](../openapi). The admin schema also generates the
[console API types](../console/src/api/generated/api.d.ts).
