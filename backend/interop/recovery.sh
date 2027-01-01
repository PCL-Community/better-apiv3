#!/usr/bin/env bash
set -euo pipefail

engine=${CONTAINER_ENGINE:-podman}
umask 077

cd "$(dirname "$0")/.."

[[ $(id -u) != 0 ]] || {
    echo 'Run from a non-root account.' >&2
    exit 1
}

for tool in pg_dump pg_restore "$engine" node curl cmp openssl; do
    command -v "$tool" >/dev/null
done

bin="${APIV3_BIN_DIR:-$(
    cargo metadata --no-deps --format-version=1 |
        node -pe 'JSON.parse(require("fs").readFileSync(0,"utf8")).target_directory'
)/debug}"

work=$(mktemp -d)
pids=()
pg=
rd=

cleanup() {
    for pid in "${pids[@]}"; do
        kill "$pid" 2>/dev/null || :
        wait "$pid" || :
    done

    if [[ -n "$rd" ]]; then
        "$engine" rm -f "$rd" >/dev/null || :
    fi

    if [[ -n "$pg" ]]; then
        "$engine" rm -f "$pg" >/dev/null || :
    fi

    rm -rf -- "$work"
}

trap cleanup EXIT
trap 'exit 130' INT TERM

unset APIV3_CONFIG APIV3_DATABASE_URL APIV3_REDIS_URL APIV3_METRICS_TOKEN APIV3_MIRROR_KEY

rd=$(
    "$engine" run -d --rm -p 127.0.0.1::6379 \
        docker.io/library/redis:8-alpine
)
export APIV3_REDIS_URL="redis://$("$engine" port "$rd" 6379/tcp)"

password=$(openssl rand -hex 32)
pg=$(
    POSTGRES_PASSWORD=$password "$engine" run -d --rm \
        -p 127.0.0.1::5432 \
        -e POSTGRES_PASSWORD -e POSTGRES_DB=apiv3_test \
        docker.io/library/postgres:18-alpine
)

addr=$("$engine" port "$pg" 5432/tcp)
[[ $addr =~ ^127\.0\.0\.1:[0-9]+$ ]]

for attempt in {1..80}; do
    "$engine" exec "$pg" pg_isready -h 127.0.0.1 -q -U postgres -d apiv3_test && break
    sleep 0.25
done

sql() {
    "$engine" exec -i "$pg" psql -U postgres -X -Atq -v ON_ERROR_STOP=1 -d "$1"
}

sql apiv3_test <<'SQL'
CREATE DATABASE restored_test;
SQL

export APIV3_TEST_DATABASE_URL="postgres://postgres:$password@$addr/apiv3_test"
export APIV3_DATABASE_URL="$APIV3_TEST_DATABASE_URL"

config() {
    export APIV3_CONFIG="$work/$1.yaml"
    mkdir "$work/$1"
    printf 'listen: "127.0.0.1:0"\nmetrics_listen: "127.0.0.1:0"\npublic_per_minute: 5000\nobject_root: "%s/%s"\n' \
        "$work" "$1" >"$APIV3_CONFIG"
}

ctl() {
    "$bin/apiv3ctl" "$@"
}

reject() {
    local expected=$1
    shift

    if "$@" >"$work/rejected.log" 2>&1; then
        echo "Expected refusal: $expected"
        exit 1
    fi

    grep -F -- "$expected" "$work/rejected.log" || {
        cat "$work/rejected.log"
        exit 1
    }
}

serve() {
    local log="$work/$1.log"
    : >"$log"

    "$bin/apiv3-web" 2>"$log" &
    pids+=("$!")

    for attempt in {1..60}; do
        grep -q '^Listening on ' "$log" && break
        kill -0 "$!" || {
            cat "$log"
            exit 1
        }
        sleep 0.25
    done

    host=$(awk '/^Listening on / {print $3}' "$log")
    [[ $host =~ ^127\.0\.0\.1:[0-9]+$ ]]
    curl -fsS "http://$host/v3/ready?scope=deployment" >/dev/null
}

config initial
ctl check web
ctl check worker

printf 'unexpected: true\n' >"$work/invalid.yaml"
APIV3_CONFIG="$work/invalid.yaml" reject unexpected ctl check

printf 'metrics_listen: "0.0.0.0:9500"\n' >"$work/exposed.yaml"
APIV3_CONFIG="$work/exposed.yaml" reject APIV3_METRICS_TOKEN ctl check web

ctl migrate
ctl storage-init

serve source
source_origin="http://$host"

ctl backup "$work/before" >"$work/first"
before=$(awk '/^manifest / {print $2}' "$work/first")

for kind in updates content; do
    node interop/fixtures.mjs "$work/$kind" "$source_origin" "$kind"
    node interop/load.mjs "$work/$kind"
done

key=$(sql apiv3_test <<'SQL'
INSERT INTO identities(github_id,login) VALUES (90,'demo');
INSERT INTO sessions(identity_id) SELECT id FROM identities;
INSERT INTO storage_objects(project_id,digest,bytes,state) SELECT id,encode(sha256('stored'::bytea),'hex'),6,'ready' FROM projects ORDER BY id LIMIT 1;
INSERT INTO object_refs(project_id,object_id,ref_key) SELECT project_id,id,'fixture' FROM storage_objects;
SELECT 'objects/'||project_id||'/'||id||'/'||digest FROM storage_objects;
SQL
)

ctl enroll 90 >/dev/null

sql apiv3_test <<'SQL'
INSERT INTO sudo_grants(session_id,organization_id,access_version,effective_role,expires_at)
SELECT s.id,o.id,1,'owner',now()+interval '15 minutes'
FROM sessions s JOIN identities i ON s.identity_id=i.id
CROSS JOIN organizations o WHERE i.github_id=90 LIMIT 1;
SQL
[[ $(sql apiv3_test <<<"SELECT count(*) FROM sudo_grants") == 1 ]]

[[ $key =~ ^objects/[a-f0-9-]+/[a-f0-9-]+/[a-f0-9]{64}$ ]]
mkdir -p "$(dirname "$work/initial/$key")"
printf stored >"$work/initial/$key"

ctl reconcile
checkpoint=$(ctl checkpoint)
ctl backup "$work/after" >"$work/second"
manifest=$(awk '/^manifest / {print $2}' "$work/second")
[[ $checkpoint == "$(awk '/^checkpoint / {print $2}' "$work/second")" ]]

export APIV3_DATABASE_URL="postgres://postgres:$password@$addr/restored_test"
config restored

reject 'trusted publication checkpoint' ctl restore "$work/before" "$before" "$checkpoint"
reject 'Manifest digest mismatch' ctl restore "$work/after" "$before" "$checkpoint"

object=$(find "$work/after/objects" -type f -print -quit)
printf damage >"$object"
reject 'incomplete or damaged' ctl restore "$work/after" "$manifest" "$checkpoint"
printf stored >"$object"

mkdir -p "$(dirname "$work/restored/$key")"
printf damage >"$work/restored/$key"
reject "$(basename "$object")" ctl restore "$work/after" "$manifest" "$checkpoint"
reject "unfinished restore blocks startup" ctl checkpoint
reject "unfinished restore blocks migrations" ctl migrate
[[ $(cat "$work/restored/$key") == damage ]]

mv "$work/restored/$key" "$work/conflict"
ctl restore "$work/after" "$manifest" "$checkpoint"
[[ $(cat "$work/restored/$key") == stored ]]
[[ $(ctl checkpoint) == "$checkpoint" ]]
[[ $(sql restored_test <<<"SELECT count(*) FROM sessions") == 0 ]]
[[ $(sql restored_test <<<"SELECT count(*) FROM sudo_grants") == 0 ]]
[[ $(sql restored_test <<<"SELECT count(*) FROM identities WHERE github_id=90 AND passkey_required") == 1 ]]
[[ $(sql restored_test <<<"SELECT count(*) FROM passkey_enrollments") == 0 ]]

reject nonempty ctl restore "$work/after" "$manifest" "$checkpoint"
ctl reconcile
serve recovered

for origin in "$source_origin" "http://$host"; do
    curl -fsS "$origin/v3/sample/app/channels/stable/head" | cmp "$work/updates/head.json" -

    for arch in x64 arm64; do
        curl -fsS "$origin/v3/sample-content/app/sparkle/stable/appcast.xml?arch=$arch" |
            cmp "$work/content/$arch.xml" -
    done
done

echo 'Verified restore, publication checkpoint, fresh sessions, object recovery, signed updates and appcasts'

"$bin/apiv3-worker" 2>"$work/worker.log" &
pids+=("$!")

endpoint="http://$host/v3/sample/app/lobby/services/status/heartbeat"

token() {
    printf 'lobby_%s' "$(openssl rand -base64 32 | tr '/+' '_-' | tr -d '=')"
}

export APIV3_HEARTBEAT_TOKEN
APIV3_HEARTBEAT_TOKEN=$(token)

sql restored_test <<SQL
INSERT INTO lobby_services(project_id,slug,name)
    SELECT p.id,'status','Status' FROM projects p JOIN organizations o ON o.id=p.organization_id WHERE o.slug='sample';
INSERT INTO lobby_credentials(service_id,token_prefix,token_digest)
    SELECT id,'fixture',sha256('$APIV3_HEARTBEAT_TOKEN'::bytea) FROM lobby_services WHERE slug='status';
SQL

reject "loopback" ctl heartbeat "$endpoint" 5 https://example.invalid/health --once
reject "5 to 1800" ctl heartbeat "$endpoint" 3 http://127.0.0.1/ --once

[[ "$(ctl heartbeat "$endpoint" 10 "http://$host/v3/health" --once)" == operational ]]
[[ $(
    sql restored_test <<<"SELECT status FROM lobby_observations JOIN lobby_services ON id=service_id WHERE slug='status'"
) == operational ]]
reject '429' ctl heartbeat "$endpoint" 10 "http://$host/v3/health" --once

sql restored_test <<<"UPDATE lobby_credentials SET last_used_at=now()-interval '1 minute'"
[[ "$(ctl heartbeat "$endpoint" 10 "http://$host/v3/missing" --once)" == unavailable ]]

sql restored_test <<<"UPDATE lobby_credentials SET revoked_at=now()"
reject '401' ctl heartbeat "$endpoint" 10 "http://$host/v3/health" --once

unset APIV3_HEARTBEAT_TOKEN

addr_metrics=$(awk '/^Metrics on / {print $3}' "$work/recovered.log")
[[ $addr_metrics =~ ^127\.0\.0\.1:[0-9]+$ ]]
[[ $(curl -sS -o /dev/null -w "%{http_code}" "http://$host/metrics") == 404 ]]

curl -fsS "http://$addr_metrics/metrics" >"$work/metrics"
grep -q '^apiv3_http_requests_total{.*route="/v3/{org}/{project}/channels/{channel}/head"' \
    "$work/metrics"
grep -q '^apiv3_http_errors_total{.*code="RATE_LIMITED"' "$work/metrics"
grep -q '^apiv3_database_metrics_available 1' "$work/metrics"
grep -Eq '^apiv3_worker_last_dispatch_timestamp_seconds [1-9]' "$work/metrics"

if grep -Eq '(lobby_|/v3/sample/|Bearer )' "$work/metrics"; then
    exit 1
fi

echo "Worker heartbeat, metrics isolation and operational/unavailable lobby states verified"

if [[ -n "${APIV3_TEST_S3_ENDPOINT:-}" ]]; then
    [[ $APIV3_TEST_S3_ENDPOINT =~ ^http://127\.0\.0\.1:[0-9]+$ ]]
    sql apiv3_test <<<"CREATE DATABASE object_test"

    export APIV3_DATABASE_URL="postgres://postgres:$password@$addr/object_test"
    export APIV3_CONFIG="$work/object.yaml"

    cat >"$APIV3_CONFIG" <<YAML
s3:
    endpoint: "$APIV3_TEST_S3_ENDPOINT"
    bucket: updates-test
    region: us-east-1
    public_base_url: https://objects.example.org
YAML

    ctl restore "$work/after" "$manifest" "$checkpoint"
    ctl reconcile
    ctl backup "$work/repacked" >"$work/repacked.log"

    cmp "$object" "$work/repacked/objects/$(basename "$object")"
    [[ $(ctl checkpoint) == "$checkpoint" ]]

    sql object_test <<'SQL'
DELETE FROM object_refs WHERE ref_key = 'fixture';
UPDATE storage_objects SET touched_at = now() - interval '7 days';
SQL

    ctl gc --apply >"$work/cleanup.json"
    [[ $(sql object_test <<<"SELECT count(*) FROM storage_objects") == 0 ]]
    echo 'Local to S3, S3 to backup and removal of the test object verified'
fi
