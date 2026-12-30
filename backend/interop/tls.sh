#!/usr/bin/env bash
set -euo pipefail

engine=${CONTAINER_ENGINE:-podman}
umask 077

cd "$(dirname "$0")/../.."

dir=$(mktemp -d)
pg= rd= server=

cleanup() {
    if [[ -n "$server" ]]; then
        kill "$server" || :
        wait "$server" || :
    fi

    for c in "$pg" "$rd"; do
        [[ -n "$c" ]] && "$engine" stop --time=5 "$c" >/dev/null || :
    done

    rm -rf -- "$dir"
}

trap cleanup EXIT
trap 'exit 130' INT TERM

openssl req -new -x509 -newkey rsa:2048 -nodes -days 2 -subj /CN=IntegrationCA \
    -addext basicConstraints=critical,CA:true \
    -keyout "$dir/ca.key" -out "$dir/root.crt" 2>/dev/null

openssl req -new -nodes -newkey rsa:2048 -subj /CN=localhost \
    -keyout "$dir/tls.key" -out "$dir/csr" 2>/dev/null

printf 'subjectAltName=IP:127.0.0.1,DNS:localhost\nextendedKeyUsage=serverAuth\nbasicConstraints=CA:false\n' \
    >"$dir/ext"

openssl x509 -req -in "$dir/csr" -days 1 -CA "$dir/root.crt" -CAkey "$dir/ca.key" \
    -out "$dir/tls.crt" -extfile "$dir/ext"

password=$(openssl rand -hex 32)
pg=$(
    POSTGRES_PASSWORD=$password "$engine" run --rm -d \
        -p 127.0.0.1::5432 \
        -e POSTGRES_DB=tls_test -e POSTGRES_PASSWORD \
        docker.io/library/postgres:18-alpine
)

rd=$(
    "$engine" run --rm -d -p 127.0.0.1::6380 \
        docker.io/library/redis:8-alpine \
        redis-server --bind 127.0.0.1
)

for n in {1..60}; do
    "$engine" exec "$pg" pg_isready -q -h 127.0.0.1 -U postgres -d tls_test && break
    sleep .25
done

for f in tls.key tls.crt root.crt; do
    "$engine" exec -i --user postgres "$pg" \
        sh -c 'umask 077; cat >"/tmp/$1"' sh "$f" <"$dir/$f"
    "$engine" exec -i --user redis "$rd" \
        sh -c 'umask 077; cat >"/tmp/$1"' sh "$f" <"$dir/$f"
done

"$engine" exec -i "$pg" psql -X -Atq -U postgres -d tls_test -v ON_ERROR_STOP=1 <<SQL
ALTER SYSTEM SET ssl_cert_file='/tmp/tls.crt';
ALTER SYSTEM SET ssl_key_file='/tmp/tls.key';
ALTER SYSTEM SET ssl=on;
SELECT pg_reload_conf();
CREATE DATABASE restore_tls_test;
SQL

"$engine" exec "$rd" redis-cli CONFIG SET \
    tls-cert-file /tmp/tls.crt \
    tls-key-file /tmp/tls.key \
    tls-ca-cert-file /tmp/root.crt \
    tls-auth-clients no \
    tls-port 6380 \
    bind '0.0.0.0'

dbaddr=$("$engine" port "$pg" 5432/tcp)
redisaddr=$("$engine" port "$rd" 6380/tcp)

export APIV3_DATABASE_URL="postgres://postgres:$password@$dbaddr/tls_test?sslmode=require"
export APIV3_REDIS_URL="rediss://$redisaddr"
export APIV3_CONFIG="$dir/config.yaml"

mkdir "$dir/data"
printf 'listen: "127.0.0.1:0"\nobject_root: "%s/data"\n' "$dir" >"$APIV3_CONFIG"

bin="${APIV3_BIN_DIR:-$(
    cargo metadata --no-deps --format-version=1 |
        node -pe 'JSON.parse(require("fs").readFileSync(0,"utf8")).target_directory'
)/debug}"

if SSL_CERT_FILE=/etc/ssl/certs/ca-certificates.crt \
    "$bin/apiv3ctl" migrate >"$dir/invalid" 2>&1; then
    echo "Expected untrusted issuer rejection"
    exit 1
fi

export SSL_CERT_FILE="$dir/root.crt"
"$bin/apiv3ctl" migrate
"$bin/apiv3ctl" storage-init

"$bin/apiv3-web" 2>"$dir/log" &
server=$!

for n in {1..45}; do
    grep -q '^Listening on' "$dir/log" && break
    kill -0 "$server" || {
        cat "$dir/log"
        exit 1
    }
    sleep .3
done

addr=$(awk '/^Listening on/{print $3}' "$dir/log")
curl -sS --fail-with-body "http://$addr/v3/ready?scope=deployment" || {
    cat "$dir/log"
    exit 1
}
echo

kill "$server"
wait "$server"
server=

"$bin/apiv3ctl" backup "$dir/backup" >"$dir/manifest"
digest=$(awk '/^manifest /{print $2}' "$dir/manifest")
checkpoint=$(awk '/^checkpoint /{print $2}' "$dir/manifest")

export APIV3_DATABASE_URL="postgres://postgres:$password@$dbaddr/restore_tls_test?sslmode=require"
"$bin/apiv3ctl" restore "$dir/backup" "$digest" "$checkpoint"

echo "Passed PG and Redis TLS, local CA trust, backup and restore"
