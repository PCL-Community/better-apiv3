#!/bin/sh
set -eu
export DATABASE_URL="postgresql://demo:${DEMO_DB_PASSWORD:?}@127.0.0.1:5432/better_apiv3_demo"
unset DEMO_DB_PASSWORD
export BETTER_AUTH_SECRET="$(node -p 'crypto.randomBytes(32).toString("hex")')"
exec node --import tsx scripts/demo/server.ts
