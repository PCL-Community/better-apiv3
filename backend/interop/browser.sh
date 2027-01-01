#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."

: "${APIV3_TEST_DATABASE_URL:?Set APIV3_TEST_DATABASE_URL for a disposable database}"

[[ -f ../console/dist/index.html ]] || {
    echo "Run bun run console:build first." >&2
    exit 1
}

cargo build --locked --bins
cargo test --locked --lib --no-run

logs=$(mktemp -d)
pids=()
flows=()
result=0

cleanup() {
    for pid in "${pids[@]}"; do
        kill "$pid" 2>/dev/null || :
    done

    rm -rf -- "$logs"
}

trap cleanup EXIT
trap 'exit 130' INT TERM

collect() {
    local name=${flows[0]}

    wait "${pids[0]}" || result=1
    pids=("${pids[@]:1}")
    flows=("${flows[@]:1}")

    echo "Testing $name"
    cat "$logs/$name"
}

for flow in release control settings announcements lobby access security mirrors versions distribution development; do
    APIV3_BROWSER_TEST=$flow \
        cargo test --locked --lib console::tests::browser -- --ignored --nocapture \
        >"$logs/$flow" 2>&1 &

    pids+=("$!")
    flows+=("$flow")

    if (( ${#pids[@]} >= 3 )); then
        collect
    fi
done

while (( ${#pids[@]} )); do
    collect
done

exit "$result"
