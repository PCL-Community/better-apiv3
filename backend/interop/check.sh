#!/usr/bin/env bash
set -euo pipefail

if [[ -n ${CONTAINER_ENGINE:-} ]]; then
    engine=$CONTAINER_ENGINE
elif command -v podman >/dev/null 2>&1; then
    engine=podman
elif command -v docker >/dev/null 2>&1; then
    engine=docker
else
    echo 'Missing container engine: install podman or docker, or set CONTAINER_ENGINE' >&2
    exit 1
fi
umask 077

cd "$(dirname "$0")/.."

[[ $(id -u) != 0 ]] || {
    echo 'Run from a non-root account.' >&2
    exit 1
}

case "${1:-}" in
    --capacity) required=(cargo node "$engine" openssl) ;;
    "") required=(cargo node "$engine" bun openssl curl cmp) ;;
    *) echo 'Usage: check.sh [--capacity]' >&2; exit 2 ;;
esac

for tool in "${required[@]}"; do
    command -v "$tool" >/dev/null || {
        echo "Missing $tool" >&2
        exit 1
    }
done

build_server() {
    cargo build --locked --bins
    bin="$(
        cargo metadata --no-deps --format-version=1 |
            node -pe 'JSON.parse(require("fs").readFileSync(0,"utf8")).target_directory'
    )/debug"
}

work=$(mktemp -d)
pids=()
containers=()

cleanup() {
    for pid in "${pids[@]}"; do
        kill "$pid" 2>/dev/null || :
    done

    for pid in "${pids[@]}"; do
        wait "$pid" || :
    done

    for cid in "${containers[@]}"; do
        "$engine" rm -f "$cid" >/dev/null || :
    done

    rm -rf -- "$work"
}

trap cleanup EXIT
trap 'exit 130' INT TERM

unset APIV3_GITHUB_ID APIV3_GITHUB_SECRET APIV3_SESSION_KEY APIV3_DATABASE_URL APIV3_REDIS_URL

if [[ ${1:-} != --capacity ]]; then
    build_server
fi

password=$(openssl rand -hex 32)
db=$(
    POSTGRES_PASSWORD=$password "$engine" run -d --rm \
        -p 127.0.0.1::5432 \
        -e POSTGRES_PASSWORD -e POSTGRES_DB=apiv3_test \
        docker.io/library/postgres:18-alpine
)
containers+=("$db")

redis=$(
    "$engine" run -d --rm -p 127.0.0.1::6379 \
        docker.io/library/redis:8-alpine
)
containers+=("$redis")

pg=$("$engine" port "$db" 5432/tcp)
rd=$("$engine" port "$redis" 6379/tcp)
[[ $pg =~ ^127\.0\.0\.1:[0-9]+$ && $rd =~ ^127\.0\.0\.1:[0-9]+$ ]]

for attempt in {1..80}; do
    "$engine" exec "$db" pg_isready -q -h 127.0.0.1 -U postgres -d apiv3_test && break
    sleep 0.25
done

export APIV3_TEST_DATABASE_URL="postgres://postgres:$password@$pg/apiv3_test"
export APIV3_TEST_REDIS_URL="redis://$rd"
export APIV3_CONFIG="$work/test.yaml"

if [[ ${1:-} == --capacity ]]; then
    cargo test --locked --release --lib capacity_pause_during_reads -- --ignored --nocapture
    exit
fi

mkdir "$work/objects"
printf 'listen: "127.0.0.1:0"\npublic_per_minute: 5000\nobject_root: "%s/objects"\n' \
    "$work" >"$APIV3_CONFIG"

APIV3_DATABASE_URL="$APIV3_TEST_DATABASE_URL" "$bin/apiv3ctl" migrate

serve() {
    local log=$1 pid
    : >"$log"

    APIV3_DATABASE_URL="$APIV3_TEST_DATABASE_URL" \
        APIV3_REDIS_URL="$APIV3_TEST_REDIS_URL" \
        "$bin/apiv3-web" 2>"$log" &
    pid=$!
    pids+=("$pid")

    for attempt in {1..60}; do
        grep -q '^Listening on ' "$log" && break
        kill -0 "$pid" || {
            cat "$log"
            exit 1
        }
        sleep 0.25
    done

    host=$(awk '/^Listening on / {print $3}' "$log")
    [[ $host =~ ^127\.0\.0\.1:[0-9]+$ ]]
    curl -fsS "http://$host/v3/ready?scope=deployment" >/dev/null
}

serve "$work/one.log"
origin="http://$host"
serve "$work/two.log"

fixture() {
    fixture_dir="$work/$1"
    node interop/fixtures.mjs "$fixture_dir" "$origin" "$1"
    node interop/load.mjs "$fixture_dir" "http://$host"
}

fixture updates
export APIV3_TEST_FIXTURES="$fixture_dir"

filters=(--skip console::tests::browser --skip mirror_transfers --skip capacity_pause_during_reads)

if [[ -z ${APIV3_TEST_S3_ENDPOINT:-} ]]; then
    filters+=(--skip s3_readback_and_reconciliation)
fi

cargo test --locked --all-targets -- --include-ignored "${filters[@]}"
cargo test --locked --features demo --lib console::demo::tests -- --include-ignored
node interop/mirrors.mjs

(cd .. && bun run console:test && bun run console:build)

fixture content
for arch in arm64 x64; do
    curl -fsS "http://$host/v3/sample-content/app/sparkle/stable/appcast.xml?arch=$arch" |
        cmp "$fixture_dir/$arch.xml" -
done

bash interop/browser.sh
