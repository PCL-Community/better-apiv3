# Load & Soak Testing (`k6`)

These scripts exercise the public read path, conditional caching (`ETag` / `304`), admin read APIs,
and concurrent SSE connection limits prior to production launch.

## Prerequisites

- [k6](https://k6.io/docs/get-started/installation/) installed locally or via container
  (`grafana/k6`).
- A running staging or local instance with test data.

## Public Read Path Load Test

Use a public project with a published channel and its signed head. Run against an isolated
production build with a stable release throughout the test. Record the rate limit used for the
benchmark and verify quota enforcement separately with a small quota.

```bash
k6 run \
  -e BASE_URL=http://127.0.0.1:3000 \
  -e ORG_SLUG=demo-org -e PROJECT_SLUG=demo-project \
  -e CHANNEL_SLUG=stable \
  tests/load/public-reads.js
```

For the 300-user spike, run the production server with `bun run start` after `bun run build`. Add
`-e K6_PROFILE=spike` to the command above. The 43-second profile ramps from 5 to 30 users in 6
seconds and to 300 in 4 seconds, holds for 20 seconds, then ramps down. Each user reads readiness,
the signed channel head, its conditional response, the release index and announcements, then waits
200 ms. The test compares the index digest with the one in the signed head. Use a dedicated test
instance with enough per-IP quota for all clients sharing the load generator's address.

Target SLOs verified by thresholds:

- Error rate `< 0.5%`
- Channel head, release index and announcements `p95 < 150ms`, `p99 < 300ms`
- Readiness `p95 < 100ms`
- Conditional `If-None-Match` requests return `304 Not Modified`

## Admin API & SSE Connection Cap Soak Test

Use a completed job so the stream returns a snapshot and closes within five seconds. Timeouts fail
the test. To check slot release, use a running job and verify a new connection succeeds after a
previously open stream closes.

```bash
k6 run \
  -e BASE_URL=http://127.0.0.1:3000 \
  -e SESSION_COOKIE="better-auth.session_token=..." \
  -e ORG_ID="<org-uuid>" \
  -e PROJECT_ID="<project-uuid>" -e JOB_ID="<completed-job-uuid>" \
  tests/load/admin-and-sse.js
```

While running, monitor:

- `GET /api/internal/metrics` (`apiv3_sse_active_connections`, `apiv3_db_pool_connections`,
  `apiv3_public_cache_requests_total`)
- Worker `GET http://127.0.0.1:9101/metrics`
