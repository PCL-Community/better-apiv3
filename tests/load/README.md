# Load & Soak Testing (`k6`)

These scripts exercise the public read path, conditional caching (`ETag` / `304`), admin read APIs,
and concurrent SSE connection limits prior to production launch.

## Prerequisites

- [k6](https://k6.io/docs/get-started/installation/) installed locally or via container
  (`grafana/k6`).
- A running staging or local instance with seeded data (`bun run e2e:seed` or staging deployment).

## Public Read Path Load Test

```bash
k6 run \
  -e BASE_URL=http://127.0.0.1:3000 \
  -e PROJECT_SLUG=demo-project \
  -e CHANNEL_SLUG=stable \
  -e TARGET_KEY=win32-x64 \
  tests/load/public-reads.js
```

Target SLOs verified by thresholds:

- Error rate `< 0.5%`
- Manifest & announcements `p95 < 150ms`, `p99 < 300ms`
- Conditional `If-None-Match` requests return `304 Not Modified`

## Admin API & SSE Connection Cap Soak Test

```bash
k6 run \
  -e BASE_URL=http://127.0.0.1:3000 \
  -e SESSION_COOKIE="better-auth.session_token=..." \
  -e ORG_ID="<org-uuid>" \
  -e PROJECT_ID="<project-uuid>" \
  tests/load/admin-and-sse.js
```

While running, monitor:

- `GET /api/internal/metrics` (`apiv3_sse_active_connections`, `apiv3_db_pool_connections`,
  `apiv3_public_cache_requests_total`)
- Worker `GET http://127.0.0.1:9101/metrics`
