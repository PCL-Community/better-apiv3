# Release signing

The Web and Worker hosts hold public keys and token digests. Each signing identity runs under a
separate account with its own device, private credential files and local SQLite ledger. Keep both
root keys offline. Give a signing host read access to the approved GitHub repository and HTTPS
access to the signing API. It needs no PostgreSQL, Redis, object-store, GitHub App or OAuth secret.

## Build and install

Build on Linux with Rust, a C toolchain, pkg-config and OpenSSL 3.5 or newer with ML-DSA enabled.
Use the workspace lockfile from this checkout. SQLite is bundled.

```sh
cargo build --release --locked --manifest-path backend/Cargo.toml \
    --bin apiv3-signer --bin apiv3-root --bin apiv3-package-signer
cargo build --release --locked --manifest-path signer/Cargo.toml --bin pkcs11
```

Install only the binaries for each role. Put the matching PKCS #11 library on every hardware host.
Use absolute paths, a private ledger directory owned by the service user (0700), and 0600 or 0400
credential files. Keep the configuration, helper, parent directories and library under
administrative control. The helper receives only `PATH=/usr/bin:/bin` in its environment. Configure
the vendor library accordingly.

| Role               | Executable                  | Keys and tools                                                                                                |
| ------------------ | --------------------------- | ------------------------------------------------------------------------------------------------------------- |
| Offline delegation | `apiv3-root`                | One root per host and `pkcs11`                                                                                |
| Channel            | `apiv3-signer`              | One delegated channel key per process, `pkcs11`, `bsdiff` and `bspatch`                                       |
| Feed               | `apiv3-signer distribution` | One dedicated Sparkle feed key per process and `pkcs11`                                                       |
| Repository         | `apiv3-signer distribution` | One card-backed OpenPGP metadata key, GnuPG, `gpgv`, RPM, `createrepo_c`, `dpkg`, `dpkg-deb`, `xz` and `gzip` |
| Build-time package | `apiv3-package-signer`      | Sparkle archive key with `pkcs11` or RPM package key with GnuPG, RPM and `rpmsign`                            |

Use identical package tooling versions on the Worker and repository signers. They independently
generate repository metadata and compare the bytes. Ensure the hardware supports unattended signing
for scheduled releases. The PKCS #11 helper checks the token serial, object ID, key type, signing
capability and sensitive, never-extractable key attributes. It uses ML-DSA-87, RSA-4096 PSS with
SHA-512, MGF1 SHA-512 and a 64-byte salt, or Ed25519 for archives. Test the actual module, token and
permissions with disposable keys on the intended host before enabling a channel.

## Configure the project

1. Connect the repository, approve its protected branch, workflow pins and targets, then configure
   the release channel. Authorize a release device for manual publication. Scheduled channels use a
   separate signed policy and an automatic version suffix.
2. Generate distinct channel ML-DSA-87 and RSA-4096 keys. For each identity generate a random bearer
   token locally and register only its SHA-256 digest in the console. Use a separate token for every
   distribution or package key as well. This example prints only the digest.

    ```sh
    umask 077
    openssl rand -hex 32 | tr -d '\n' > /run/credentials/channel.token
    sha256sum /run/credentials/channel.token
    ```

3. Register the public keys and enable the selected distribution targets. Sparkle needs two feed
   keys and an Ed25519 archive key. Enter the raw 32-byte archive public key as standard Base64 and
   embed it in the app as `SUPublicEDKey`. Use distinct armored OpenPGP public keys for APT, RPM
   metadata and RPM packages. Copy the key ID shown by the console into the corresponding signer
   configuration. Its value for an OpenPGP key is the hash of the fingerprint string.
4. Set up required mirrors and their HTTPS prefixes. Complete offline delegation, then enable the
   channel to export its scope. Keep the Worker stopped during initial setup so scheduled builds
   begin only after the signing hosts are ready.

### Offline authorization

Prepare `roots.json` as an array of the two public root keys. For both root and channel keys use
standard Base64 DER SubjectPublicKeyInfo. The key ID is the lowercase SHA-256 hex digest of the DER
bytes. Obtain the canonical RSA public key as RSA, with the signing parameters selected by the
helper.

```json
[
    {
        "algorithm": "ml-dsa-87",
        "keyid": "<ML root digest>",
        "spkiBase64": "<ML root SPKI>"
    },
    {
        "algorithm": "rsa-4096-pss-sha512",
        "keyid": "<RSA root digest>",
        "spkiBase64": "<RSA root SPKI>"
    }
]
```

Download `policies.json` from **Project settings → Signing keys**. On the offline machines compare
its organization, project, channel IDs, epoch, policy version, key IDs, revision and expiry against
your independent records. Transfer the exact same bytes to both machines. Each uses a different
configuration like `ml-root.yaml` below.

```yaml
key_id: "<ML root digest>"
device:
    helper: /usr/local/libexec/pkcs11
    module: /opt/vendor/lib/pkcs11.so
    serial: "0123456789"
    object_id: "01"
    pin_file: /run/credentials/root.pin
```

```sh
apiv3-root sign policies.json roots.json ml-root.yaml ml.sig.json
apiv3-root sign policies.json roots.json rsa-root.yaml rsa.sig.json
apiv3-root combine policies.json roots.json ml.sig.json rsa.sig.json delegation.json
apiv3-root verify policies.json roots.json delegation.json
```

The first two commands run on the respective offline hosts. The last two use public data and the two
signatures. Output paths must be new. The tool signs the exact DSSE pre-authentication encoding of
the policy. Reformatting the JSON changes the signed bytes. Import `delegation.json` in the console
after independently checking both fingerprints and distribute the trust material with the client.

For an extension, sign a higher revision. Each ledger remembers the highest accepted revision and
payload digest. The same revision must carry identical policy bytes. A new authority or device,
workflow, mirror, delivery setting or epoch requires operator review and an updated local scope.
Keep the old signing service and ledger available for recovery until the replacement is active.

## Run channel signers

Export the channel scope from **Signing keys**. Review the root fingerprints and authority,
repository and owner IDs, branch, exact workflow hashes, release devices, schedule, public download
origin, allowed mirrors, required mirrors and distribution keys. Check each pinned workflow against
the reviewed commit, for example with `git show HEAD:.github/workflows/build.yml | sha256sum`.
Transfer the reviewed JSON to each relevant host. Signers accept the JSON directly.

```yaml
base_url: https://signing-api.example.org
scope: /etc/apiv3/stable.json
key_id: "<channel key ID>"
token_file: /run/credentials/channel.token
github_token_file: /run/credentials/github-read.token
ledger: /var/lib/apiv3-channel/receipts.sqlite
min_interval_hours: 6
device:
    helper: /usr/local/libexec/pkcs11
    module: /opt/vendor/lib/pkcs11.so
    serial: "0123456789"
    object_id: "02"
    pin_file: /run/credentials/channel.pin
```

Use a canonical HTTPS origin without a trailing slash for `base_url`. Route `/internal/signing/` to
Web on a private listener or network accessible to the signers. The GitHub read token must cover
repository metadata, contents, commits, branches, workflow runs and release assets. Store it as a
single line. The scheduled minimum interval defaults to six hours and accepts 1–744 hours. Choose a
value consistent with the schedule.

```sh
apiv3-signer init /etc/apiv3/channel.yaml
apiv3-signer once /etc/apiv3/channel.yaml
apiv3-signer run /etc/apiv3/channel.yaml
```

Initialize each ledger once. A signer verifies the previous head and its local receipts, downstream
targets, authorization, workflow run and OIDC evidence. It streams the original files through a
length and digest check and reproduces binary deltas. For external releases it requires its own
acknowledged preparation before signing the final head. The GitHub release and asset digests must
match the approved build. Each head requires both channel signatures. Renewal checks use the
shortest applicable signing window. A paused channel stays paused on renewal.

## Run distribution signers

One service can share its signing identity across the approved channels of one project. Example for
an APT metadata key with a card configured in a private GnuPG home.

```yaml
base_url: https://signing-api.example.org
scopes:
    - /etc/apiv3/stable.json
    - /etc/apiv3/nightly.json
key_id: "<APT signing key ID>"
token_file: /run/credentials/apt.token
github_token_file: /run/credentials/github-read.token
ledger: /var/lib/apiv3-apt/receipts.sqlite
gnupg_home: /var/lib/apiv3-apt/gnupg
```

For RPM metadata use a separate card and ledger. For each Sparkle feed identity replace `gnupg_home`
with the `device` mapping from the channel example and specify the correct key, partition and
credential paths. Supply only the scopes that use the key.

```sh
apiv3-signer distribution init /etc/apiv3/apt.yaml
apiv3-signer distribution once /etc/apiv3/apt.yaml
apiv3-signer distribution run /etc/apiv3/apt.yaml
```

## Run the package service

The workflow sends a live OIDC-bound request to `APIV3_PACKAGE_SIGNER_URL`. Set the full URL, for
example `https://packages.example.org/sign-package`. Terminate TLS at a trusted proxy, limit this
route to POST and preserve the Authorization, Content-Length and X-Artifact-Metadata headers and the
original binary body. Allow up to 512 MiB per package. Size memory and temporary space for
simultaneous input and signed output. Use separate service accounts behind a routing proxy when the
deployment isolates RPM and archive signing hosts.

```yaml
listen: "127.0.0.1:3450"
base_url: https://signing-api.example.org
github_token_file: /run/credentials/github-read.token
scopes: [/etc/apiv3/stable.json, /etc/apiv3/nightly.json]
concurrency: 1
identities:
    - key_id: "<RPM package key ID>"
      ledger: /var/lib/apiv3-packages/rpm.sqlite
      token_file: /run/credentials/rpm-package.token
      gnupg_home: /var/lib/apiv3-packages/gnupg
    - key_id: "<Sparkle archive key ID>"
      ledger: /var/lib/apiv3-packages/archive.sqlite
      token_file: /run/credentials/archive.token
      device:
          helper: /usr/local/libexec/pkcs11
          module: /opt/vendor/lib/pkcs11.so
          serial: "0123456789"
          object_id: "03"
          pin_file: /run/credentials/archive.pin
```

```sh
apiv3-package-signer init /etc/apiv3/packages.yaml
apiv3-package-signer run /etc/apiv3/packages.yaml
```

The service authenticates the run with GitHub and verifies the approval and delegation again before
device use. The RPM response contains the entire signed package. The Sparkle response is the 64-byte
signature over the archive. Code signing, notarization and stapling remain build tasks.

## Stop, back up and recover

Stop the process for the affected identity before running ledger administration. Use a new backup
path on private, durable storage. Protect the backup and keep a separate record of its latest
accepted delegation and signed sequence.

```sh
apiv3-signer inspect /etc/apiv3/channel.yaml
apiv3-signer backup /etc/apiv3/channel.yaml /private/backup/channel.sqlite
apiv3-signer distribution backup /etc/apiv3/apt.yaml /private/backup/apt.sqlite
apiv3-package-signer backup /etc/apiv3/packages.yaml KEY_ID /private/backup/rpm.sqlite
```

Restore the most recent verified backup into an empty private directory with mode 0600 on the file.
Compare it with the last published state, service receipts and device audit log before restarting.
Keep one active copy per identity. A missing ledger or a different identity requires reconciliation.
A fresh initialization would discard the local ordering record.

- A reservation can resume if the service still has the exact assignment.
- A saved result can be resubmitted. An acknowledged result is matched by its digest. Repeat the
  identical package request to recover a lost response.
- A signer stopped inside a device call cannot infer whether the key was used. Freeze publication
  and check the device audit records and server receipts. Only after confirming the assignment can
  be retired, use `apiv3-signer abandon CONFIG ID DIGEST`. For distribution add `distribution`
  before the command. For packages insert the key ID after the configuration. The sequence stays
  consumed. Stored signatures cannot be abandoned.
- If the latest state cannot be established, keep the signer stopped and use a reviewed rotation
  with a new key and epoch. Verify the new delegation with an existing client before reopening
  publication.
