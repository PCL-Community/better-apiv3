# Capacity and monitoring

## Probes

| Request                            | Use                                                                                        |
| ---------------------------------- | ------------------------------------------------------------------------------------------ |
| `GET /v3/health`                   | Process liveness.                                                                          |
| `GET /v3/ready`                    | Read availability. PostgreSQL must answer and any configured object store must be healthy. |
| `GET /v3/ready?scope=deployment`   | Deployment readiness. PostgreSQL, Redis and storage must all report `ok`.                  |
| `GET /metrics` on `metrics_listen` | Prometheus scrape. Supply the configured bearer token and keep this port private.          |

Concurrent readiness checks can reuse a result for 250 ms. Web readiness does not test GitHub,
signer devices, package tools or Worker progress. Monitor the latest worker poll and check a
complete publication on a test channel after changes.

To send a service heartbeat, set `APIV3_HEARTBEAT_TOKEN` on the monitored host. Enter the URL given
by the lobby page, an interval of 5–1800 seconds and the loopback health URL. Choose an interval
below the service's stale threshold.

```sh
apiv3ctl heartbeat https://updates.example.org/v3/example/desktop/lobby/services/auth/heartbeat \
    30 http://127.0.0.1:8080/health --once
```

A successful local response reports `operational`. Other responses or a local failure report
`unavailable`. Omit `--once` for continuous checks. Replace a rejected token on that host.

## Budgets

The [example YAML](../../backend/apiv3.example.yaml) contains the default settings. The numbers
below apply to one running configuration. Size PostgreSQL for the sum of Web pools, workers,
maintenance and monitoring connections.

| Resource              | Default and scope                                                                                                                                                                                                 |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| PostgreSQL            | `pool_size: 20` per Web public pool and per Worker. Each enabled console or release upload pool adds up to `min(pool_size, 12)` per Web process.                                                                  |
| Public reads          | 512 simultaneous handlers. Limit 300 requests per source address per minute. Health checks have a separate concurrency budget.                                                                                    |
| Signed document loads | 48 distinct active reads. Identical overlapping reads share one load. An admitted request can wait up to 150 ms for a read slot.                                                                                  |
| Console               | 64 general handlers, 16 sign-in handlers and 8 reserved for logout, session revocation and access changes. Sign-in uses 40 requests per address per minute. Authenticated writes use 120 per identity per minute. |
| Event streams         | 256 open job streams per Web process, up to 8 per user. A reconnect receives the current job snapshot.                                                                                                            |
| Worker                | 4 parallel tasks, 60-second leases and 5 attempts. Pending budgets per project are 500 jobs and 64 GiB.                                                                                                           |
| Uploads               | 2 GiB per file, 8 GiB temporary reservations, 512 MiB free disk reserve and 20 GiB per project. The active limits are 8 total, 6 per project and 4 per plan.                                                      |
| Transfers             | 60 seconds of upload inactivity and 1800 seconds overall. Mirror transfers default to 1800 seconds, with successful destinations rechecked after 24 hours.                                                        |

Redis shares minute counters across Web replicas. During connection failures each replica uses a
local budget. Check `apiv3_local_limits_total` and strict readiness to distinguish this state. Honor
`Retry-After` on a 429 or capacity response. Check storage pressure and queue age before increasing
concurrency. Allow separate temporary space for archive verification, package generation, binary
patches and mirror transfers.

## Monitoring

Load the [Prometheus rules](../../infra/observability/alerts.yml) and
[Grafana dashboard](../../infra/observability/grafana-dashboard.json). The scrape reports normalized
route patterns and status codes. HTTP duration measures time to response headers. Measure the
download and verification of large files on the client as well.

- Check `apiv3_database_metrics_available` first. When it is zero the scrape cannot establish the
  database-backed gauges. Check PostgreSQL connectivity and the read pool's waiting count.
- Compare `apiv3_http_requests_total` and `apiv3_http_errors_total` with
  `apiv3_rate_limit_rejections_total` and `apiv3_admission_rejected_total`. A conditional 304 is a
  successful cached read. Inspect `apiv3_dependency_duration_seconds` for Redis time and read pool
  waits.
- Check `time() - apiv3_worker_last_dispatch_timestamp_seconds`, `apiv3_jobs_queue_depth` and
  `apiv3_jobs_oldest_queued_seconds`. With multiple Web replicas these database values describe the
  same queue. Give replicas sharing a database the same Prometheus `job` label and a distinct
  `instance` per Web process. Use a separate job for each deployment. Configure alerts for missing
  scrape targets as well as stale worker heartbeats.
- Follow [renewal](manifest-renewal.md) for expiring heads,
  [mirror troubleshooting](mirror-troubleshooting.md) for failed transfers and
  [account recovery](account-security.md) for sign-in issues.

## Storage maintenance

Worker runs retention at startup and hourly. Run `apiv3ctl gc` to preview snapshots, scheduled
releases, protected grace periods and object candidates. With a reviewed set, `apiv3ctl gc --apply`
rechecks references and removes eligible objects. A failed remote deletion remains pending. Run
`apiv3ctl reconcile` to verify retained objects and investigate any missing bytes before retrying.
The default minimum age for unreferenced objects is 48 hours. Current releases, valid signed
material, active work and shared references can extend retention.

## Repeat a local capacity check

Run `bun run test:capacity` from the repository root. The optimized test process uses a private
PostgreSQL database and Redis, simulated GitHub and software test keys. It raises the per-address
limit only in the loopback fixture so 300 clients can share an IP. The 43-second run reads the ready
endpoint, heads, conditional responses, indexes and announcements while an administrator submits a
pause and signs out an observing session. The driver validates both published and paused states and
reports status counts, failures and latency percentiles.

The acceptance thresholds are business reads below 150 ms at p95 and 300 ms at p99, readiness below
100 ms at p95 and zero invalid responses. This check shares a machine with the driver and includes
signing and control work. For sizing, also run the production Web binary under a fixed CPU and
memory limit with a separate load driver, realistic project distribution, an extended steady load
and fixed request-rate steps. Record missed iterations and dependency usage separately.
