# Offline Signing & Key Rotation Runbook

## 1. Signing Architecture

- Every manifest publication requires **dual detached signatures**: `ml-dsa-87` (context
  `apiv3-manifest-v1`) and `rsa-4096` (RSA-PSS SHA-512, saltLength 64).
- Private keys **never** touch the server or CI runners; only public keys (SPKI DER) are registered
  in `signing_keys`.
- Key lifecycle is strictly one-way:
    - `active` -> `retired` (stops accepting new signatures; existing manifests signed by this key
      remain trusted)
    - `active` -> `revoked` (emergency compromise; immediately stops new signatures and triggers
      client revocation)
    - `retired` -> `revoked` (allowed if compromise is later discovered)
    - `revoked` -> `active` / `retired` and `retired` -> `active` are **blocked**
      (`409 SIGNING_KEY_STATE_INVALID`).

## 2. Offline Manifest Signing Procedure

1. Prepare a release or renewal in Admin UI and download the exact unsigned manifest JSON bytes.
2. Verify SHA-256 of the downloaded manifest against the value displayed in Admin UI.
3. On the air-gapped signing workstation, generate detached binary signatures (`--out` is required):
   ```bash
   bun run sign:manifest -- \
     --manifest ./manifest.json \
     --scheme ml-dsa-87 \
     --key /secure/keys/mldsa87.pem \
     --out ./manifest.json.mldsa
   bun run sign:manifest -- \
     --manifest ./manifest.json \
     --scheme rsa-4096 \
     --key /secure/keys/rsa4096.pem \
     --out ./manifest.json.rsa
   ```
   The output files contain raw binary signature bytes. Encode them as base64 (for example,
   `base64 -w0 ./manifest.json.mldsa`) when submitting via the JSON API.
4. Upload both base64 detached signatures via Admin UI (or
   `POST /api/v3/organizations/{orgId}/projects/{projectId}/publications/{publicationId}/signatures`).
5. Confirm publication transitions to `verified` and deploy the preparation.

## 3. Planned Key Rotation

1. Generate the new keypair offline (`bun run signing-key:generate -- --scheme <scheme>`).
2. Register the new public key in Admin UI (state: `active`). Both old and new keys are now active
   simultaneously.
3. Distribute a client update whose embedded trust store includes both the old and new public keys.
4. Once client adoption meets threshold, begin signing new manifests with the new key.
5. Transition the old key to `retired` in Admin UI.

## 4. Emergency Key Revocation

1. Immediately mark the compromised key as `revoked` in Admin UI (`PATCH .../signing-keys/{keyId}`).
2. Inspect Organization Audit Logs (`/admin/organizations/{orgId}/audit`, filter
   `manifest.signature_verification_failed` and `signing_key.updated`) for unauthorized activity.
3. Generate and register a fresh replacement key, then issue a **renewal** or new deployment signed
   with the new key for every active channel/target.
4. Run `bun run verify:consistency` to confirm no active channel pointer relies on a revoked key.
