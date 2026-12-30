# Repository and Sparkle signing

Set `APIV3_DISTRIBUTION_SIGNER` to an absolute executable path in both the web and worker
environments. Only the worker executes it. Install the adapter from
[scripts/distribution-signer.mjs](../../scripts/distribution-signer.mjs) as an executable file on
the worker, or supply a compatible adapter to a separate signing service. The reference adapter
needs Node.js, GnuPG for repositories, and a separate signing command for Sparkle. Do not give the
web process access to a keyring, a signing socket, or any private key.

## Configuration

Use the `tools` section of the [application YAML](../../config.example.yaml) to locate package
verification and repository utilities. The defaults resolve `sqv`, `dpkg-deb`, `rpm`, `rpmkeys`,
`createrepo_c` and `xz` on the process path. For nonstandard installations set `tools.sqv`,
`tools.dpkgDeb`, `tools.rpm`, `tools.rpmkeys`, `tools.createrepoC` and `tools.xz` as needed. Use
paths visible inside the relevant container. The signer executable is selected separately by
`APIV3_DISTRIBUTION_SIGNER`.

The adapter reads `/etc/apiv3/distribution.json`. Only an operator should be able to modify this
file or replace the executable. Use actual project and channel UUIDs and the full fingerprints of
the registered OpenPGP certificates. Omit unused destinations.

```json
{
    "<project UUID>": {
        "<channel UUID>": {
            "apt": {
                "home": "/var/lib/distribution/apt",
                "fingerprint": "<apt_repo fingerprint>"
            },
            "rpm": {
                "home": "/var/lib/distribution/rpm",
                "fingerprint": "<rpm_repo fingerprint>"
            },
            "sparkle": {
                "command": "/opt/apiv3/signer/sign-appcast.mjs",
                "bundleId": "org.example.launcher",
                "feedUrl": "https://example.org/v3/org/launcher/sparkle/stable/appcast.xml",
                "archiveBase": "https://cdn.example.org",
                "devices": {
                    "<ML-DSA-87 key ID>": {
                        "module": "/opt/vendor/libpkcs11.so",
                        "tokenSerial": "FEED01",
                        "ckaIdHex": "01",
                        "pinFile": "/run/credentials/feed-ml"
                    },
                    "<RSA-4096 key ID>": {
                        "module": "/opt/vendor/libpkcs11.so",
                        "tokenSerial": "FEED02",
                        "ckaIdHex": "02",
                        "pinFile": "/run/credentials/feed-rsa"
                    }
                },
                "keyIds": ["<ML-DSA-87 key ID>", "<RSA-4096 key ID>"]
            }
        }
    }
}
```

Install the signer directory with its executable scripts, run `cargo build --release --locked` in it
and install `xmllint` at `/usr/bin/xmllint`. Configure each channel's canonical feed URL and the
archive base used in the enclosure. The command checks the publication against the plan ID, app ID,
feed scope, archive path, expiry and device policy before using the dedicated feed keys. Use
separate device objects and PINs for the channel, feed and archive. The signing host must support
the ML-DSA context parameter and pure Ed25519 on the complete ZIP (up to 512 MiB).

Set the workflow's `APIV3_PACKAGE_SIGNER_URL` to the package signer's HTTPS endpoint ending in
`/sign-package` and set `SPARKLE_PUBLIC_KEY` to the Base64 encoding of the 32-byte public key. The
archive signer uses `/usr/bin/unzip` and `/usr/bin/xmllint` to check the bundle and Mach-O
architecture before signing. Its per-channel `sparkle` policy uses `bundleId`, `publicKey`,
`command` (the absolute path to `signer/target/release/pkcs11`), `module`, `tokenSerial`, `ckaIdHex`
and `pinFile`. Enable Sparkle on the channel before the first client build and include the feed keys
in its root-signed channel authorization.

Each GnuPG home must be private, contain the corresponding public certificate and have access to a
noninteractive signing agent or token. GnuPG runs in batch mode without a pinentry prompt. Provision
this outside the application. Use a separately isolated signer with its own release authorization
checks if the worker must have no access to a signing agent. Restrict the agent to the appropriate
repository keys. The reference adapter assumes the worker is trusted to request signatures for the
configured project and channel. The adapter does not authenticate a GitHub workflow independently.

In project settings register the active keys for `apt_repo`, `rpm_repo`, and, when RPM package
verification is enabled, `rpm_package`. Enable each software repository and set its package name
allowlist. The build workflow must sign the final RPM before computing its digest and sending it to
APIv3. Use distinct keys for the RPM package and the repository index.

For Sparkle register both active `sparkle_feed` keys and enable the feed. The workflow must provide
`sparkle: true`, `arch`, `sparkleVersion` matching the app bundle version, and `sparkleSignature`
containing the Base64 EdDSA signature of the archive on its macOS direct target. Clients with
architecture-specific feeds must use `?arch=x64` or `?arch=arm64`. The worker includes the archive
signature in the enclosure. Sparkle clients validate it against the public key embedded in the app.
The additional APIv3 feed signatures protect the XML itself.

## Command protocol

The worker executes the configured file directly without arguments or a shell. Standard input
contains a single JSON object with `projectId`, `channelId`, `planId`, `publicationId`,
`destination`, `sha256` (lowercase hexadecimal) and `bytes` (Base64 of the exact unsigned index).
APT and RPM requests include the list of active `fingerprints`. Sparkle requests include `required`,
a list of objects with `scheme` and `keyId`. The environment contains only PATH, LANG and NODE_ENV.
Write only the response JSON to stdout. Return a nonzero exit code on failure. The worker times out
after 60 seconds.

| Destination | Required response                                                                                                               |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------- |
| apt         | `{"inRelease":"<clear-signed Release>","releaseGpg":"<armored detached signature>"}`                                            |
| rpm         | `{"ascSignature":"<armored detached signature of repomd.xml>"}`                                                                 |
| sparkle     | `{"signatures":[{"scheme":"ml-dsa-87","keyId":"...","signature":"..."},{"scheme":"rsa-4096","keyId":"...","signature":"..."}]}` |

The Sparkle command receives the same request on stdin. It must use the
[APIv3 Sparkle signature domain](../../src/infrastructure/signing/manifest.ts). Signatures are
Base64. Keep the key material and signer access policy outside the application.

The worker verifies returned signatures with active project keys. No pointer changes until the
required destinations are ready. Retrying an interrupted release reuses its prepared snapshots. The
maintenance worker renews active snapshots and Appcasts during the last 12 hours of validity.
