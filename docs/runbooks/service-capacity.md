# Service capacity

Web and Worker read their operating limits from [config.yaml](../../config.example.yaml). Set only
the fields you need. The [environment](../../.env.example) supplies credentials, connection details
and the optional `APIV3_CONFIG_FILE` path. See the [deployment guide](deployment.md) for file
locations, validation and restart steps.

The limits below apply to one production Web process started with `bun run start` and one Worker.
Run migrations before starting the services. Enroll owners and rehearse
[account recovery](account-security.md) before setting `security.requirePasskey` to `true`. Ordinary
releases and Nightly keep their existing approval flows.

## Client addresses

Keep `security.trustedProxies` empty for direct connections. For a reverse proxy, list each trusted
peer's exact address as seen by the Node server. Check the address in your container network first.
For example, a server that receives requests from two known proxy addresses could use the following
configuration.

```yaml
security:
    trustedProxies:
        - "192.0.2.10"
        - "2001:db8::10"
```

Configure each trusted peer to replace `X-Forwarded-For` with the actual client address or append
the verified address as the last element. Requests from any other address use the socket peer. The
production server supplies the normalized address to Better Auth. Use the production server to check
this behavior, since the Next development server has no direct socket context.

## Connection and request budgets

- **PostgreSQL connections** are split by workload. With `database.web.poolSize` set to 20, Web
  allocates 10 public, 8 ordinary and 2 emergency connections. At 3–9 connections, one is reserved.
  At 1–2, all requests share a pool. The production example sets `database.worker.poolSize` to 10.
  The built-in Worker default is 20. Include all replicas, migrations, monitoring and other clients
  when planning the PostgreSQL limit.
- **Emergency actions** share an independent concurrency budget of 6 and a limit of 30 requests per
  user per minute. These include member changes, deleting access rules, stopping jobs, cancelling
  plans and pausing distribution. A passkey challenge and its confirmation each consume a request.
  Check authorization, audit and completion separately.
- **HTTP handlers** have separate limits for public and ordinary admin requests.
  `concurrency.public` and `concurrency.admin` default to 512 and 64 active handlers. With rate
  limiting enabled, `rateLimit.public` allows 300 reads per client address per minute and
  `rateLimit.adminWrite` allows 120 ordinary writes per user per minute. Admin reads, login
  initiation, callbacks, heartbeats, events and automation traffic have separate limits.
- **Event streams** default to 200 connections per process (`events.maxConnections`) and 5 per user
  (`events.maxConnectionsPerUser`).
- **Remote operations** allow one active request per user, two per organization and four overall.
  This applies to repository lookups, source checks, release proposals and mirror probes. With
  `concurrency.observeOnly` set to `true`, requests beyond the user, organization and remote
  concurrency thresholds are recorded. Twice the threshold remains a hard limit. Other limits stay
  active.
- **Public cache loads** share a limit of 48 distinct loads by default (`cache.maxConcurrentLoads`).
  Up to twice that number can wait for 150 ms. Identical requests share one load. Current channel
  heads are fetched fresh and checked against their expiry. Readiness checks may share a result for
  250 ms.

## Storage and background work

- **Artifact uploads** reserve temporary space before Web accepts a file. The defaults for
  `upload.maxConcurrent`, `upload.maxConcurrentPerProject` and `upload.maxConcurrentPerPlan` are 8,
  6 and 4. `upload.maxTemporaryStorage` limits reservations to 8 GiB and `upload.reservedDiskSpace`
  keeps 512 MiB free by default. Check the filesystem containing `TMPDIR`. Allow for other processes
  sharing the disk. `project.maxStorage` limits retained data per project separately.
- **Transfer deadlines** default to 1 minute of inactivity (`upload.idleTimeout`) and 30 minutes
  overall (`upload.timeout`). Align upstream request limits and storage timeouts with the largest
  expected file. Expired temporary uploads are cleaned at startup and periodically.
- **Background jobs** consume per-project capacity. `project.maxPendingJobs` and
  `project.maxPendingJobSize` limit pending mirror work to 512 jobs and 80 GiB total per project by
  default. `mirror.timeout` defaults to 20 minutes. Watch queue age, storage latency and available
  resources before raising `worker.concurrency`.

## Responding to load

1. Compare `apiv3_admission_active`, `apiv3_admission_waiting` and `apiv3_admission_rejected_total`
   by workload. Separate `reason="observed"` from blocked work. Inspect
   `apiv3_rate_limit_rejections_total` by bucket and `apiv3_db_pool_connections` by state.
2. For 429, honor `Retry-After`. For 503, wait for shared capacity or the dependency to recover.
   Avoid layered retries. After an interrupted mutation, check its draft revision, task or release
   status before resubmitting. Treat a pending pause as incomplete until the operation finishes.
3. When storage is slow, inspect `apiv3_upload_reserved_bytes`, free disk space and the oldest
   queued job. Let existing work drain. Increase concurrency only if the backing service has
   capacity.
4. Compare current sign-in decisions and emergency actions with the audit trail. On a suspected
   account incident, disable the affected membership, revoke the related devices, and check queued
   plans. Previously submitted external work needs separate reconciliation.
5. Reproduce the normal [read workload](../../tests/load/README.md) with an isolated published
   fixture and an explicit per-address allowance for the load generator. Record the exact value.
   Report rejected requests alongside latency, error rate and digest checks. Verify ordinary limits
   independently. Restore normal limits after the benchmark.
