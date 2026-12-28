# Independent HSM signer

Each signer serves one channel with one hardware key. Run the ML-DSA and RSA signers under separate
accounts with separate HSM partitions, API tokens and local databases. Keep the two root keys
offline. The signer initiates outbound HTTPS requests and needs no inbound port.

## Build

Use Linux and Node.js 26. Install stable Rust, Cargo and a system linker on the build host. Run the
commands in this guide from the repository root.

```sh
cargo build --manifest-path signer/Cargo.toml --release --locked
```

Deploy the Node.js modules and `signer/target/release/pkcs11` together, preserving their relative
paths. Install the vendor's PKCS #11 library on each host. The Rust helper loads it through
[cryptoki](https://docs.rs/cryptoki/0.12.1/cryptoki/). The module must expose `C_GetInterface` or
`C_GetFunctionList` and support a signature length query before signing. The helper inherits only
`PATH=/usr/bin:/bin`, so configure the vendor client at the system level. Restrict write access to
the helper, the library and the local configuration to administrators.

## Delegate a channel

Generate an ML-DSA-87 key and a 4096-bit RSA key for the offline roots, then a distinct pair for
each channel. For each public key, encode its DER SubjectPublicKeyInfo as standard Base64 in
`spkiBase64`. Set `keyid` to the lowercase hexadecimal SHA-256 of the same DER bytes.

```json
[
    {
        "keyid": "<ml-keyid>",
        "algorithm": "ml-dsa-87",
        "spkiBase64": "<ml-spki>"
    },
    {
        "keyid": "<rsa-keyid>",
        "algorithm": "rsa-4096-pss-sha512",
        "spkiBase64": "<rsa-spki>"
    }
]
```

Save the two public root records in `roots.json`. Distribute this file independently and verify both
fingerprints out of band. Export `policy.json` from the project administration page or prepare it in
the following format. Replace the placeholders and include one entry per channel.

```json
{
    "version": 1,
    "expiresAt": "2030-01-01T00:00:00Z",
    "policies": [
        {
            "orgId": "<org-uuid>",
            "projectId": "<project-uuid>",
            "project": "example",
            "channelId": "<channel-uuid>",
            "channel": "stable",
            "epoch": 1,
            "policyVersion": 1,
            "payloadType": "application/vnd.apiv3.channel-head.v1+json",
            "keys": [
                {
                    "keyid": "<channel-ml-keyid>",
                    "algorithm": "ml-dsa-87",
                    "spkiBase64": "<channel-ml-spki>"
                },
                {
                    "keyid": "<channel-rsa-keyid>",
                    "algorithm": "rsa-4096-pss-sha512",
                    "spkiBase64": "<channel-rsa-spki>"
                }
            ]
        }
    ]
}
```

On each offline host, create a separate `root-device.json`. Use that host's root key ID. Trim
trailing spaces from the token serial number and encode the private object's raw `CKA_ID` as
lowercase hexadecimal.

```json
{
    "keyid": "<root-keyid>",
    "device": {
        "module": "/opt/vendor/libpkcs11.so",
        "tokenSerial": "ROOT01",
        "ckaIdHex": "01",
        "pinFile": "/run/credentials/root-pin"
    }
}
```

Check the scope, expiry, key fingerprints and digest of the policy on both offline hosts. Each host
signs the exact same UTF-8 bytes including whitespace. Run the first command on the ML-DSA host, the
second on the RSA host, then merge the signatures. The merge verifies both before writing the trust
bundle.

```sh
node signer/root.mjs sign policy.json roots.json root-device.json > ml.sig.json
node signer/root.mjs sign policy.json roots.json root-device.json > rsa.sig.json
node signer/root.mjs merge policy.json roots.json ml.sig.json rsa.sig.json > delegation.json
```

The payload types are `application/vnd.apiv3.channel-policy.v1+json` for delegation and
`application/vnd.apiv3.channel-head.v1+json` for channel heads. Both keys sign the same
[DSSE pre-authentication encoding](https://github.com/dsse-lf/dsse/blob/master/protocol.md). Encoded
messages are limited to 1 MiB for policies and 2,048 bytes for heads. The signer verifies the
delegation against its pinned roots, then checks its channel, epoch, policy version and public key.

Register the merged bundle under **Signing keys**. Compare both root fingerprints with the offline
hosts before first registration. Each signer polls for a newer delegation matching its configured
channel, epoch and policy. It verifies the roots and public keys locally and stores accepted
revisions beside the ledger in `<stateFile>.delegation.<epoch>.<policyVersion>`. Back up each active
policy's cache with the ledger. Keep the serving key pair available until the replacement release is
active. During a policy upgrade, install the new local bundle with a higher revision and update the
scope. The signer verifies both bundles and selects the newer revision. Equal revisions must have
identical signed payloads.

## Configure one signer

Create a separate `config.json` for each instance. This example uses a manually approved release.
Omit the trailing slash from `base`. Each download prefix should match the server's
`S3_PUBLIC_BASE_URL` with a trailing slash.

```json
{
    "base": "https://updates.example.org/api/v3/automation",
    "apiTokenFile": "/run/credentials/signing-api",
    "githubTokenFile": "/run/credentials/github-read",
    "rootsFile": "/etc/apiv3-signer/roots.json",
    "delegationFile": "/etc/apiv3-signer/delegation.json",
    "stateFile": "/var/lib/apiv3-signer-stable-ml/state.sqlite",
    "scope": {
        "orgId": "<org-uuid>",
        "projectId": "<project-uuid>",
        "project": "example",
        "channelId": "<channel-uuid>",
        "channel": "stable",
        "epoch": 1,
        "policyVersion": 1
    },
    "keyid": "<channel-ml-keyid>",
    "device": {
        "module": "/opt/vendor/libpkcs11.so",
        "tokenSerial": "DEVICE01",
        "ckaIdHex": "02",
        "pinFile": "/run/credentials/channel-pin"
    },
    "repository": "owner/example",
    "repositoryId": 12345,
    "repositoryOwnerId": 6789,
    "ref": "main",
    "workflow": "build.yml",
    "workflowSha256": "<workflow-file-sha256>",
    "reusableWorkflows": [
        {
            "workflow": "reusable-build.yml",
            "sha256": "<workflow-file-sha256>"
        }
    ],
    "targets": [
        {
            "platform": "linux",
            "arch": "x64",
            "packageFormat": "tar-gz",
            "format": "tar_gz"
        }
    ],
    "downloadPrefixes": ["https://downloads.example.org/bucket/"],
    "approvalKeys": ["<approver-p256-spki-base64>"],
    "publishGithub": true,
    "schedule": null,
    "lifetimeHours": 168,
    "renewHours": 72,
    "approvalHours": 2,
    "minIntervalHours": 6,
    "maxFileBytes": 2147483648,
    "pollSeconds": 15
}
```

### Credentials

Use absolute paths. Place the API token, read-only GitHub token and HSM PIN in separate regular
files owned by the service account or root, with mode `0400` or `0600`. Avoid symbolic links. Each
file contains one value with an optional final LF. Generate a unique random API token for each
channel and algorithm. Register its SHA-256 digest on the server. Keep credentials out of command
lines, environment variables and logs.

Give the GitHub token read access to Actions and Contents for the configured repository. Keep the
GitHub App credentials used to dispatch builds and publish releases off the signer hosts.

### Release policy

For manual publication, pin the authorized P-256 public keys in `approvalKeys`. Each new manual
release must increase `versionCode`. The browser signs the original approval bytes using ECDSA with
SHA-256 and returns a 64-byte P1363 signature. Public keys and signatures use padded Base64. Raw
JSON carried by the machine API uses unpadded Base64URL.

For scheduled builds, replace the corresponding fields in the instance configuration with these
settings.

```json
{
    "schedule": {
        "versionFile": "build/version.json",
        "basePointer": "/version/base",
        "codePointer": "/version/code",
        "suffix": "nightly"
    },
    "approvalKeys": [],
    "publishGithub": false
}
```

Each signer reads the version file from GitHub at the exact approved commit. With
`{"version":{"base":"2.15.1","code":501}}` and a commit starting with `abcdef123456`, the version is
`2.15.1-nightly.abcdef123456` and `versionCode` stays at `501`. The hash segment uses the first 12
lowercase hexadecimal characters of the commit SHA, preserving leading zeros even for all-digit
hashes. Scheduled builds can reuse a version code. The full 40-character commit SHA identifies the
build and appears in the release notes as `Commit <full SHA>`.

Use a repository-relative file path of at most 256 characters. Allowed characters are ASCII letters,
digits, `.`, `_`, `-` and `/`. Each segment must be nonempty and distinct from `.` and `..`. Both
[JSON pointers](https://www.rfc-editor.org/rfc/rfc6901) must begin with `/` and contain at most 128
characters. Encode a slash in a key as `~1` and a tilde as `~0`. The base must be an `x.y.z` string
and the code a positive JSON integer up to 2147483647.

Each scheduled publication requires a new commit at the tip of the protected branch. The signer
checks that the commit descends from the last signed build and enforces a minimum interval of six
hours by default. When migrating a scheduled channel or changing the version file, pointers or
suffix, increase the policy version and renew the delegation before publishing.

The final six fields in the example show the defaults. Set the server's head lifetime at or below
the signer's limit of 168 hours. Match the renewal window on both ends and keep it shorter than the
lifetime. A head must expire before or at the delegation deadline.

### Build verification

Pin each workflow to the SHA-256 of the original YAML bytes from a trusted commit. For example, run
`git show HEAD:.github/workflows/build.yml | sha256sum` after verifying HEAD. Set`reusableWorkflows`
to an empty array if the workflow calls none. The signer retrieves each pinned file at the approved
commit through [GitHub Contents](https://docs.github.com/en/rest/repos/contents). It requires a
successful [workflow run](https://docs.github.com/en/rest/actions/workflow-runs) triggered by
`workflow_dispatch` on a protected branch of the same repository.

For every file, the signer verifies
[GitHub OIDC](https://docs.github.com/en/actions/reference/security/oidc) evidence using the
[issuer's public keys](https://token.actions.githubusercontent.com/.well-known/openid-configuration).
It checks the repository, owner, branch, commit, run, attempt, workflow and audience. An archived
token can expire before signing. Its issuance must fall within both the build and approval windows,
allowing 30 seconds of clock skew. The signer uses these tokens only as evidence.

The signer streams each file from an allowed HTTPS prefix at
`automation/{projectId}/{sha256}/{name}` and checks the size and digest. Files intended solely for
GitHub use the first prefix. Redirects are rejected. Download requests carry no GitHub or signer
credentials.

For mirrored updates, add each trusted HTTPS mirror prefix to `downloadPrefixes` on both signers.
Keep the primary download prefix first. Each mirror URL must use the same object path as the primary
URL. A release without mirror authorization cannot include mirror URLs.

When a release includes GitHub, package repositories, Sparkle or mirrors, both signers sign a
`prepare` statement after checking the build. This statement authorizes distribution only. Once the
snapshots are ready, the server requests a separate `publish` statement with the same approval and
index. Each signer requires the two preparation signatures and its matching local record. The
current release remains eligible for renewal or pause if distribution fails. Direct-only releases
use a single `publish` statement.

## Package signing and repository pins

For each enabled APT or RPM source, save its configuration and register the OpenPGP keys first. Open
the source's **Settings** page and use **Signing service configuration** under **Signing**. Verify
the URL, allowed package names, key fingerprints and SHA-256 of the served keyring against the
operator's records. Merge the selected channel's JSON into the `repositories` object in the
configuration on both channel signers before initializing them. Keep APT and RPM entries separate.
Include pin changes in your policy update when rotating keys or changing sources.

The optional package server authorizes builds before the regular channel signers receive a manifest.
Deploy one instance per project on a dedicated host. Copy
[package-server.example.json](package-server.example.json) to a private configuration directory, add
each permitted channel, and remove any unused signing methods. Each channel's `config` points to its
local signer configuration with approved build workflow digests, public keys, GitHub read access and
signing API credentials. The package service only needs public channel policy files and read access
to the approval. Keep the channel signing devices and their PIN files inaccessible to this service
account.

- For RPM, install `rpm` and `rpmsign` in `/usr/bin` and configure a dedicated GnuPG home with the
  signing key on your hardware token. Pin its uppercase fingerprint and the approved package name.
  The current packaging convention uses release 1, epoch 0, a tilde for prereleases and
  `+nightly.<run-number>.<commit-prefix>` for nightly RPM versions. Confirm that unattended signing
  is available to the service account.
- For Sparkle, install `unzip`, `xmllint` and the Rust PKCS#11 helper. Pin the bundle identifier and
  the same Base64-encoded 32-byte Ed25519 public key embedded in the application. Use a separate
  non-exportable signing key for this purpose.

Run `node signer/package-server.mjs /etc/apiv3-signer/packages.json` using the dedicated account.
Publish its loopback `POST /sign-package` route through a TLS proxy with a request size limit
matching `maxFileBytes`, an upload timeout, and access logging that excludes request bodies and
credentials. Set the GitHub Actions repository variable `APIV3_PACKAGE_SIGNER_URL` to that exact
HTTPS endpoint. Allow the release job to request an OIDC token. The server checks the active plan,
run, protected branch, workflow digests and file hash before signing. Compute release hashes and
upload metadata only after the signed RPM or archive signature has returned.

## Start and recover

Synchronize each host's clock. Create a private state directory owned by the service account with
mode `0700`. Initialize it once per new signer. Preserve the database across restarts, upgrades and
key rotations.

```sh
node signer/main.mjs init /etc/apiv3-signer/config.json
node signer/main.mjs run /etc/apiv3-signer/config.json
```

The signer polls `GET /signing/{channelId}/next` and submits signatures to
`POST /signing/{channelId}/{id}` under `base`. Preserve the Bearer token and `X-Signing-Key-Id`
headers through any proxy and omit `Origin`. Device errors stop the process. Check the PIN, device
health and permissions before restarting to avoid locking the token.

SQLite records the sequence and digest before calling the HSM and saves the verified signature
before submission. A retry can resubmit the same signature after a lost acknowledgement. A sequence
cannot be reused for different content. Until submission starts, a replacement Nightly plan can
rebuild the same commit at a higher sequence after the minimum interval. If a submission loses its
acknowledgement, the signer checks `GET /signing/{channelId}/unsigned/{id}` before rebuilding the
same commit. The API confirms only expired, failed or cancelled Nightly attempts with no accepted
signatures and no preparation or publication. The signer matches the plan ID, head digest and commit
before retiring that attempt. The API retains these three fields with the channel when cleaning up
an expired unsigned plan. Any missing confirmation keeps the reservation in place.

For renewal and pause, the API includes the current dual-signed head in `currentHead`. The signer
checks both signatures against the delegated keys, matches its local record and remembers the
highest confirmed sequence across restarts. A partially signed successor leaves the current release
eligible for renewal and pause under its serving policy. Keep both signer configurations available
during a policy transition, sharing the same ledger for a given signing algorithm and channel. New
publications must still follow the highest policy recorded. A renewal preserves the release, index,
approval, build and policy while increasing the sequence and extending the expiry. Once the head
expires, publish a fresh release.

Protect and back up the database and its journals. Run only one active copy of the ledger for a
given key. Restoring a whole host snapshot can roll back local state undetected. If state is lost,
disable the old key, audit publication history and authorize a new epoch. When changing workflow
pins, targets, approvers, signing keys or release limits, increase the policy version, renew the
delegation, restart the signers and publish again. Key changes also require a higher epoch.

## Verify the device

The adapter uses
[PKCS #11 3.2](https://raw.githubusercontent.com/oasis-tcs/pkcs11/master/published/3-02/pkcs11t.h).
Pure ML-DSA-87 uses `CKM_ML_DSA`, an empty context and `CKH_HEDGE_PREFERRED`. RSA uses
`CKM_SHA512_RSA_PKCS_PSS`, MGF1-SHA512 and a 64-byte salt. See the
[Luna ML-DSA guide](https://thalesdocs.com/gphsm/luna/7/docs/network/Content/sdk/extensions/pqc/ML-DSA_programming_guide.htm)
and
[mechanism table](https://thalesdocs.com/gphsm/luna/7/docs/network/Content/sdk/mechanisms/mechanism_summary_7-10-0.htm)
for a vendor example.

Before production use, verify the module ABI, token serial, `CKF_HW | CKF_SIGN` flags, partition
policy, key attributes, signatures, disconnect recovery and audit records on a test partition. Use
private, signing-enabled token objects that have always been sensitive and have never been
extractable. The adapter stops if a mechanism is missing, a key is ambiguous or the signature fails
verification.

Run the local checks below. They use ephemeral keys, simulated GitHub responses and a mock PKCS #11
library. Run the hardware checks separately.

```sh
cargo test --manifest-path signer/Cargo.toml --locked
node --test signer/tests/signer.test.mjs
```
