# Manifest Expiry & Renewal Runbook

## 1. Alert Triggers

The worker scans active `channel_manifest_pointers` every 60 seconds and emits
`apiv3_manifest_seconds_until_expiry`:

- **`ManifestExpiringSoon` (Warning)**: `< 7 days` remaining. Schedule renewal during business
  hours.
- **`ManifestExpiringCritical` (Critical)**: `<= 24 hours` remaining (or already expired). Renew
  immediately.

## 2. Renewal Procedure (Zero Artifact Re-Upload)

1. Open the affected project in Admin UI -> **Deployments / Channels** and identify the
   channel/target approaching `expiresAt`.
2. Trigger a manifest renewal
   (`POST /api/v3/organizations/{orgId}/projects/{projectId}/publications/{publicationId}/renewals`).
    - This generates a new `manifest_publications` record (`source: renewal`) referencing the
      existing verified artifacts with a fresh `expiresAt` (`now + MANIFEST_EXPIRY_DAYS`) and
      incremented `publicationSequence`.
3. Download the new manifest JSON and sign it offline with both `ml-dsa-87` and `rsa-4096` active
   keys (see [signing-and-key-rotation.md](./signing-and-key-rotation.md)).
4. Upload both detached signatures and promote/deploy the renewed publication.
5. Verify:
    - Public manifest endpoint returns the new `expires_at` and updated `ETag`.
    - `apiv3_manifest_seconds_until_expiry` resets to ~`MANIFEST_EXPIRY_DAYS * 86400`.
    - `ManifestExpiringSoon` / `ManifestExpiringCritical` alerts resolve within 2 minutes.
