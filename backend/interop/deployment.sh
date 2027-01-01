#!/usr/bin/env bash
set -euo pipefail
umask 077

cd "$(dirname "$0")/../.."

engine=${CONTAINER_ENGINE:-podman}
image=${APIV3_IMAGE:-localhost/better-apiv3:dev}
name="apiv3-deployment-$(openssl rand -hex 6)"

dir=$(mktemp -d)
containers=()
volumes=()
network=

cleanup() {
    local i
    for ((i = ${#containers[@]} - 1; i >= 0; i--)); do
        "$engine" rm -fv "${containers[i]}" >/dev/null || :
    done

    if [[ -n "$network" ]]; then
        "$engine" network rm "$network" >/dev/null || :
    fi

    for volume in "${volumes[@]}"; do
        "$engine" volume rm "$volume" >/dev/null || :
    done

    rm -rf -- "$dir"
}

trap cleanup EXIT
trap 'exit 130' INT TERM

"$engine" image inspect "$image" >/dev/null

"$engine" run --rm --network none "$image" sh -ec '
    test "$(id -u)" -ne 0
    ! command -v node
    ! command -v bun
    test -s /app/console/dist/index.html
    test -s /app/console/dist/assets/standalone-*.js
    for tool in apiv3-web apiv3-worker apiv3ctl rpm rpmkeys gpg gpgv dpkg-deb bsdiff bspatch createrepo_c; do
        command -v "$tool" >/dev/null
    done
    pg_dump --version
    pg_restore --version
    apiv3ctl check
'

"$engine" network create "$name" >/dev/null
network=$name

for resource in config objects backups; do
    volumes+=("$("$engine" volume create "$name-$resource")")
done

"$engine" run --rm -i --network none --user 0 \
    -v "$name-config:/input:z" "$image" \
    sh -ec 'cat >/input/config.yaml' <<YAML
listen: "0.0.0.0:3400"
metrics_listen: "127.0.0.1:9500"
namespace: $name
object_root: /var/lib/apiv3/objects
console:
    origin: "http://localhost:3400"
    assets: /app/console/dist
    allowed_github_ids: [71]
    require_passkey: true
    sudo_timeout_minutes: 15
YAML

export POSTGRES_PASSWORD=$(openssl rand -hex 24)
export APP_PASSWORD=$(openssl rand -hex 24)
export MIGRATION_PASSWORD=$(openssl rand -hex 24)

pg=$(
    "$engine" run -d --network "$network" --network-alias db \
        -e POSTGRES_PASSWORD -e POSTGRES_DB=apiv3_test \
        docker.io/library/postgres:18-alpine
)
containers+=("$pg")

cache=$(
    "$engine" run -d --network "$network" --network-alias cache \
        docker.io/library/redis:8-alpine
)
containers+=("$cache")

for attempt in {1..100}; do
    "$engine" exec "$pg" pg_isready -q -h 127.0.0.1 -U postgres -d apiv3_test && break
    sleep .25
done

sql() {
    "$engine" exec -i -e APP_PASSWORD -e MIGRATION_PASSWORD "$pg" \
        psql -X -qAt -U postgres -v ON_ERROR_STOP=1 -d apiv3_test
}

sql <infra/postgres/prod-roles.sql
sql <<'SQL'
\getenv app APP_PASSWORD
\getenv migration MIGRATION_PASSWORD
ALTER ROLE apiv3_migrator PASSWORD :'migration';
ALTER ROLE apiv3_app PASSWORD :'app';
CREATE DATABASE restore_test OWNER apiv3_migrator;
SQL

export APIV3_DATABASE_URL="postgres://apiv3_migrator:$MIGRATION_PASSWORD@db/apiv3_test"
export APIV3_REDIS_URL="redis://cache"
export APIV3_CONFIG=/input/config.yaml

export APIV3_GITHUB_ID=demo-client APIV3_GITHUB_SECRET=demo-secret
export APIV3_SESSION_KEY=$(openssl rand -hex 32)
export APIV3_MIRROR_KEY=$(openssl rand -hex 32)
export APIV3_METRICS_TOKEN=$(openssl rand -hex 32)

common=(
    --network "$network"
    --cap-drop=ALL
    --security-opt=no-new-privileges
    --read-only
    --tmpfs /tmp:rw,nosuid,nodev,noexec,mode=1777
    -v "$name-config:/input:ro,z"
    -v "$name-objects:/var/lib/apiv3/objects:z"
    -e APIV3_CONFIG
    -e APIV3_DATABASE_URL
    -e APIV3_REDIS_URL
)

web_env=(
    -e APIV3_GITHUB_ID
    -e APIV3_GITHUB_SECRET
    -e APIV3_SESSION_KEY
    -e APIV3_METRICS_TOKEN
)

ctl() {
    "$engine" run --rm "${common[@]}" -v "$name-backups:/var/backups/apiv3:z" \
        "$image" apiv3ctl "$@"
}

ctl migrate
ctl storage-init

sql <infra/postgres/prod-roles.sql
sql <<'SQL'
INSERT INTO identities (login,github_id) VALUES ('local-operator',71);
SQL

ctl bootstrap 71 test "Test organization"

ctl backup /var/backups/apiv3/pristine >"$dir/checkpoint"
manifest=$(awk '/^manifest /{print $2}' "$dir/checkpoint")
checkpoint=$(awk '/^checkpoint /{print $2}' "$dir/checkpoint")

export APIV3_DATABASE_URL="postgres://apiv3_migrator:$MIGRATION_PASSWORD@db/restore_test"
ctl restore /var/backups/apiv3/pristine "$manifest" "$checkpoint"

export APIV3_DATABASE_URL="postgres://apiv3_app:$APP_PASSWORD@db/apiv3_test"
ctl reconcile

"$engine" run --rm "${common[@]}" "${web_env[@]}" -e APIV3_MIRROR_KEY \
    "$image" apiv3ctl check web
"$engine" run --rm "${common[@]}" -e APIV3_MIRROR_KEY \
    "$image" apiv3ctl check worker

worker=$("$engine" run -d "${common[@]}" -e APIV3_MIRROR_KEY "$image" apiv3-worker)
containers+=("$worker")

web=$("$engine" run -d "${common[@]}" "${web_env[@]}" -e APIV3_MIRROR_KEY "$image")
containers+=("$web")

for attempt in {1..40}; do
    if
        "$engine" exec "$web" \
            curl -fsS 'http://127.0.0.1:3400/v3/ready?scope=deployment' \
            >"$dir/ready" 2>/dev/null &&
        [[ $(sql <<<'select count(*) from worker_health') -gt 0 ]]
    then
        break
    fi

    sleep .5
done

cat "$dir/ready"
grep -Fq '"status":"ready"' "$dir/ready"
[[ $(sql <<<'select count(*) from worker_health') -gt 0 ]]

"$engine" exec "$web" sh -ec '
    verify_asset() {
        curl -fsS "http://127.0.0.1:3400$1" -o /tmp/asset
        test -s /tmp/asset
        test "$(sha256sum </tmp/asset)" = "$(sha256sum <"/app/console/dist$1")"
    }

    curl -fsS http://127.0.0.1:3400/admin/security -o /tmp/account.html
    grep -Eq "/assets/[[:alnum:]_.-]+\.js" /tmp/account.html
    grep -Eq "/assets/[[:alnum:]_.-]+\.css" /tmp/account.html
    for asset in $(grep -Eo "/assets/[[:alnum:]_.-]+\.(css|js)" /tmp/account.html); do
        verify_asset "$asset"
    done

    curl -fsS http://127.0.0.1:3400/docs -o /tmp/docs.html
    grep -Fq "/assets/" /tmp/docs.html
    for script in /app/console/dist/assets/standalone-*.js; do
        verify_asset "/assets/${script##*/}"
    done

    curl -fsS http://127.0.0.1:3400/v3/openapi.json -o /tmp/public.json
    grep -Fq "Public API" /tmp/public.json
    test "$(curl -s -o /dev/null -w "%{http_code}" http://127.0.0.1:3400/control/me)" = 401
    curl -fsS -H "Authorization: Bearer $APIV3_METRICS_TOKEN" http://127.0.0.1:9500/metrics -o /tmp/metrics
    grep -Fq "apiv3_database_metrics_available 1" /tmp/metrics
'

"$engine" stop -t 20 "$web" "$worker" >/dev/null

for process in "$web" "$worker"; do
    [[ $("$engine" inspect -f '{{.State.ExitCode}}' "$process") == 0 ]]
done

"$engine" logs "$worker" >"$dir/worker.log" 2>&1
grep -q '^Worker .* ready' "$dir/worker.log"

if grep -E 'failed:|interrupted' "$dir/worker.log"; then
    exit 1
fi

echo
echo "Passed non-root Web, Worker, console, database roles, storage, metrics, backup, restore and graceful stop"
