# Mirror Synchronization Troubleshooting Runbook

## 1. Symptoms & Alerts

- Alert `MirrorSyncFailureSpike` fires when `apiv3_mirror_sync_total{outcome="failed"}` increases
  sharply.
- Deployment blocked with `409 MIRROR_NOT_READY` when a required mirror has not reached `ready`
  state for all target artifacts.

## 2. Credential Security Note

- FTPS/SFTP credentials embedded in mirror endpoints are encrypted at rest via AES-256-GCM
  (`MIRROR_CREDENTIAL_KEY`) and stripped from all API responses and logs.
- Never inspect or log raw decrypted credentials in production; rotate credentials via
  `PATCH .../mirrors/{mirrorId}` if authentication fails.

## 3. Diagnostic Steps

1. Inspect mirror states in Admin UI -> **Mirrors** or query worker structured logs filtered by
   `jobKind="mirror_object"`.
2. Check common failure modes:
    - **FTPS/SFTP authentication or TLS error**: Verify endpoint host/port/TLS mode and update
      mirror credentials.
    - **Atomic upload verification failure (`MIRROR_SIZE_MISMATCH` / `MIRROR_HASH_MISMATCH`)**: The
      worker uploads to a temporary `.tmp.*` path, reads back size + SHA-256, and only renames into
      place on match. Repeated mismatches indicate storage corruption or proxy truncation on the
      remote mirror.
    - **HTTP pull mirror timeout (`10s` HEAD timeout)**: Confirm origin reachability from the mirror
      CDN and validate `publicBaseUrl`.
3. Retry behavior:
    - Transient failures are retried automatically by the worker maintenance loop
      (`retryDueMirrorStates`) with exponential backoff up to `MIRROR_MAX_RETRIES`.
    - Hourly sampling (`sampleVerifyMirrorStates`) detects silent remote deletions/corruption and
      re-queues synchronization.
4. Emergency bypass:
    - If a non-critical mirror is suffering an extended outage and blocks an urgent security
      release, an `owner` can temporarily toggle `required: false` on that mirror, deploy the
      release, and re-enable `required: true` once the mirror recovers.
