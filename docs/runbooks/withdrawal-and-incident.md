# Release Withdrawal & Incident Response Runbook

## 1. When to Withdraw vs. Pause a Channel

- **Rollback to previous deployment** (`replacementDeploymentId`): Use when a newly deployed release
  has a severe bug and the previous deployment is known-good.
- **Pause channel updates** (`mode: pause`): Use when no safe replacement exists (e.g., compromised
  upstream artifact or active security incident).

## 2. Emergency Withdrawal Procedure

1. Identify the affected `channelId` and active `deploymentId` in Admin UI -> **Deployments**.
2. Submit withdrawal
   (`POST /api/v3/organizations/{orgId}/projects/{projectId}/deployments/{deploymentId}/withdrawals`)
   with a clear `reason` for the audit trail:
    - **Rollback**: Specify `replacementDeploymentId`. The channel pointer switches atomically and
      public read caches are invalidated immediately.
    - **Pause**: Create a pause preparation
      (`POST /api/v3/organizations/{orgId}/projects/{projectId}/channels/{channelId}/pause-preparations`),
      sign the pause manifest offline with `ml-dsa-87` and `rsa-4096`, upload signatures, and submit
      withdrawal with `pausePreparationId`.
3. Verify public read response:
    -
    `GET /v3/{org}/{project}/updates/{channel}?platform=<platform>&arch=<arch>&package_format=<format>`
    reflects the replacement version or paused state immediately (no stale manifest served).
    - Confirm CDN edge purge if a downstream CDN caches beyond `Cache-Control: max-age`.

## 3. Post-Incident Audit

1. Review `/admin/organizations/{orgId}/audit` for `deployment.withdrawn`, `deployment.created`, and
   related release/signing actions.
2. Never delete immutable S3 objects referenced by historical publications; keep forensic evidence
   intact.
3. Document root cause and preventive actions.
