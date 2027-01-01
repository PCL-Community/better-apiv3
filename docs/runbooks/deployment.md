# Deploy Web and Worker

Use one release of the application for the web server, worker, schema and console. The
[production Compose example](../../compose.prod.example.yaml) runs PostgreSQL 18, Redis 8 and two
processes from the same non-root application image. The image includes the Vite-built React console,
Rust binaries, PostgreSQL client tools and distribution utilities. Install signing services on
[independent hosts](../../signer/README.md).

## Prepare an isolated deployment directory

On a Linux host with Docker Compose v2, start from the repository root. Use a new private directory
outside the checkout. Keep a copy of the image ID and the corresponding source revision.

```sh
umask 077
repo="$PWD"
mkdir -m 700 "$HOME/apiv3-stack"
cd "$HOME/apiv3-stack"
cp "$repo/compose.prod.example.yaml" compose.prod.yaml
cp "$repo/infra/postgres/prod-roles.sql" .
cp "$repo/backend/apiv3.example.yaml" config.yaml
mkdir build-credentials release-credentials
touch storage.env web.env worker.env

{
    printf 'APIV3_REPO=%s\n' "$repo"
    for key in DB_ADMIN_PASSWORD DB_APP_PASSWORD DB_MIGRATOR_PASSWORD REDIS_PASSWORD; do
        printf '%s=%s\n' "$key" "$(openssl rand -hex 32)"
    done
} >stack.env
```

Generate `stack.env` only for a new installation. Changing these entries does not rotate existing
PostgreSQL passwords. Configure a distinct Compose project name for each environment on the host.

Define a helper in the deployment shell. Run the remaining commands from this directory.

```sh
apiv3_compose() {
    docker compose --env-file stack.env -f compose.prod.yaml "$@"
}
```

### Process settings

Edit `config.yaml` in place. For a local object volume the following is a minimal production
configuration. Replace the hostname and GitHub numeric ID. Add the address of your immediate reverse
proxy to `trusted_proxies` once you know the peer address seen by the container.

```yaml
listen: "0.0.0.0:3400"
metrics_listen: "0.0.0.0:9500"
namespace: apiv3-production
trusted_proxies: []
object_root: /var/lib/apiv3/objects
console:
    origin: https://updates.example.org
    assets: /app/console/dist
    allowed_github_ids: [123456]
    require_passkey: true
    sudo_timeout_minutes: 15
```

The application runs as UID and GID 10001 in the image. Grant that container identity read access to
the mounted YAML and any configured key files, including search access on their directories. Keep
`*.env` readable only by the operator. With rootless containers use the appropriate UID mapping.
Apply SELinux labels only to dedicated application files. The example uses shared labels for the
YAML and build keys and a private label for the release directory.

| File          | What to supply                                                                                                                                |
| ------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `storage.env` | Empty for local storage. For S3, replace `object_root` with `s3` in YAML and add both S3 credentials.                                         |
| `web.env`     | `APIV3_GITHUB_ID`, `APIV3_GITHUB_SECRET`, `APIV3_SESSION_KEY`, `APIV3_MIRROR_KEY`, `APIV3_METRICS_TOKEN` and the build key path when enabled. |
| `worker.env`  | The same `APIV3_MIRROR_KEY` and build key path. Add the separate release key path for GitHub Releases.                                        |

Use one `NAME=value` per line. Generate the session, mirror and monitoring values separately with
`openssl rand -hex 32`. Register an OAuth App with the callback
`https://updates.example.org/control/callback`. Configure the GitHub Apps for
[automated publishing](automated-publishing.md) before enabling builds. Keep the signing device,
root keys and signer credentials outside this stack. See the [variable reference](environment.md).

### Network

Terminate TLS at the reverse proxy and forward the complete origin to `127.0.0.1:3400`. Preserve the
public Host and Origin, overwrite incoming forwarding headers and supply the client address as the
final `X-Forwarded-For` entry. Use a stable DNS origin for passkeys. Restrict `/internal/signing/`
to the signing hosts. Route the authenticated build upload endpoint
`/api/v3/automation/plans/{id}/files` from approved runners. Allow request bodies at least as large
as `upload.max_file_bytes` and enough time to stream them. Disable buffering for event streams.
Preserve ETags and compressed variants. Keep administrative responses and OAuth redirects out of
shared caches. Exclude query parameters, cookies, authorization headers and bodies from logs.

Expose port 9500 only to your monitoring agent. The Compose example publishes both ports on
loopback. Give the application access to its databases, GitHub, DNS, the configured storage and
mirror endpoints. See [monitoring](service-capacity.md).

## Create the schema

Use a fresh database. For a recovery follow the [restore procedure](backup-and-pitr.md) before
running any migration. A normal installation starts with the following steps.

```sh
apiv3_compose --profile maintenance config --quiet
apiv3_compose build web
apiv3_compose up -d --wait postgres redis
apiv3_compose exec -T postgres psql -X -U postgres -d apiv3 < prod-roles.sql
apiv3_compose exec postgres psql -X -U postgres -d apiv3
```

In the interactive psql session set the two role passwords to the corresponding values in
`stack.env`. Use `DB_MIGRATOR_PASSWORD` for the first and `DB_APP_PASSWORD` for the second.

```text
\password apiv3_migrator
\password apiv3_app
\q
```

Run the maintenance container with the migration role. Apply grants again after creating tables. The
application role needs the resulting table and sequence grants.

```sh
apiv3_compose run --rm ctl check
apiv3_compose run --rm ctl migrate
apiv3_compose run --rm ctl storage-init
apiv3_compose exec -T postgres psql -X -U postgres -d apiv3 < prod-roles.sql
apiv3_compose run --rm web apiv3ctl check web
apiv3_compose run --rm worker apiv3ctl check worker
apiv3_compose up -d --wait web
curl -fsS 'http://127.0.0.1:3400/v3/ready?scope=deployment'
```

## Enroll the first owner

Open `https://updates.example.org/admin` and complete GitHub sign-in once. Check that the numeric ID
belongs to the intended owner. Replace the ID, organization slug and display name below. The
bootstrap operation grants ownership and can update an existing organization with that slug.

```sh
apiv3_compose run --rm ctl bootstrap 123456 example "Example Organization"
apiv3_compose run --rm ctl enroll 123456
```

Use a private terminal for enrollment. Enter the one-time code in **Account security**, register a
backup passkey and refresh the console. Verify the organization and the audit record. Set up
[access rules](account-security.md) before removing the first ID from the login list.

## Start background work

Keep scheduled channels disabled until the repository, destinations, approval devices, signers and
delegation are ready. A worker can immediately claim due work.

```sh
apiv3_compose up -d worker
apiv3_compose ps
apiv3_compose logs --tail=30 worker
apiv3_compose run --rm ctl reconcile
```

Check the worker heartbeat, queue age, head expiry and database metrics. With an isolated channel,
publish a test version and verify it with a client that already has its trusted roots. Exercise
renewal and pause. Verify a backup and isolated restore before opening production publication.

## Update or roll back

1. Record the current image digest. Pause new approvals and scheduled builds, let transfers finish,
   reconcile externally accepted workflows and stop the worker. Reserve a maintenance window for Web
   writes and take a [backup and checkpoint](backup-and-pitr.md).
2. Stop Web, build or pull the selected image, validate configuration, run `ctl migrate` and reapply
   `prod-roles.sql`. Restart Web with `--force-recreate`, check deployment readiness and confirm
   existing signed heads with a client. Recreate Worker once external state is consistent.
3. A previous image can run only if it accepts the current migration sequence and published state.
   Otherwise keep publication stopped and repair forward. Never replace a newer published sequence
   with an older backup. Reconcile GitHub and signer receipts before resuming.

### Upgrading the console

Ship the matching Web binary, `index.html`, `pages.json` and assets in the same release. Web loads
the entry paths and content security policy at startup. Migration `015_console_lists.sql` creates
indexes and a view over existing targets. Allow time for index creation on large release and package
histories and reapply the application grants after migration. Existing projects, release drafts and
published data stay in place.

### Upgrading an existing installation to sudo mode

Before the maintenance window, check that at least one owner can sign in and use a registered
passkey. Arrange [first-key enrollment](account-security.md#register-a-passkey) for operators who
need to make sensitive or critical changes, even if `console.require_passkey` is false. Keep the
existing console origin, session key, mirror key, database and object store.

Follow the update procedure above. Take the backup with the current image and stop all writers
before applying migration 014 with the new image. It adds an empty `sudo_grants` table and a
nullable organization reference on pending challenges. It preserves accounts, sessions, passkeys,
roles and release data. Leave the earlier SQL files and recorded checksums intact. Reapply
`prod-roles.sql` to grant the application role access to the new table. Deploy the matching Web,
console and Worker together. Existing configuration defaults to a 15-minute window.

Reload open console tabs and retry any pending confirmations. Verify that routine edits work with
the existing role, a sensitive change prompts once, and **Exit sudo mode** in the profile menu ends
the window in the other tabs of that session and organization.
