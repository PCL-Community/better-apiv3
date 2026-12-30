# Repository and Sparkle signing

Configure the project destinations and their keys once. A release plan includes only the selected
destinations. The channel signers verify the approved build and the resulting material. Dedicated
distribution signers verify and sign repository metadata or the Sparkle feed. A separate service
signs RPM packages and Sparkle archives during the build.

## Choose signing identities

| Destination | Console settings                                                                                                                                        | Services                                                                                                 |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| APT         | Enable APT, set the component, allowed package names, metadata validity and retention. Register the APT metadata public key.                            | An OpenPGP distribution signer for APT.                                                                  |
| RPM         | Enable RPM, set allowed package names, validity and retention. Register separate repository and package keys.                                           | An OpenPGP distribution signer for RPM and a package service with the RPM signing identity.              |
| Sparkle     | Enable the Appcast and set the bundle ID, title, language, links, system version limits and notes. Register both feed keys and the Ed25519 archive key. | Two feed signers using ML-DSA-87 and RSA-4096 PSS, and an Ed25519 archive signer in the package service. |

Use independently generated API tokens and keys for all purposes. For each identity enter the public
material and SHA-256 token digest in **Project settings → Signing keys**. Save only a single public
signing key per OpenPGP registration. For the tested APT and RPM tooling use RSA signing keys of at
least 4096 bits. Verify the installed package managers support the chosen scheme before enabling a
repository. The RPM keyring contains both repository and package keys.

Select Linux build targets for APT and RPM, and macOS targets for Sparkle. The repository descriptor
must declare the corresponding formats and `sparkle: true` for Sparkle. Choose destinations in the
channel settings. Update the delegation, export the scope and distribute it to the relevant hosts.
Use the [signer setup](../../signer/README.md#run-distribution-signers) for each identity. Match the
Worker and metadata signer versions of package tools so they generate identical bytes.

## Build and delivery

Configure `APIV3_PACKAGE_SIGNER_URL` in workflows using the package service. Point it at the
complete HTTPS URL ending in `/sign-package`. The service verifies the GitHub OIDC token, approval,
current run, source and package metadata. It checks up to 512 MiB per input. The caller sends the
exact binary with its length and metadata. A live workflow pending reconciliation may need to retry
the same input after the run ID is recorded.

- Request an RPM signature before calculating the final upload digest. The response contains the
  complete signed RPM. Preserve the architecture, package name and approved version. Configure
  clients with both `gpgcheck=1` and `repo_gpgcheck=1`.
- APT takes the original Debian packages and signs the repository metadata. Use the provided keyring
  and `signed-by` entry. Check the InRelease signature, by-hash indexes and downloaded package
  hashes.
- Sign, notarize and staple the macOS application before archiving it. Set `CFBundleVersion` to the
  approved `macBuildNumber` and `SUPublicEDKey` to the registered 32-byte archive public key in
  Base64. The response is a 64-byte Ed25519 signature over the archive. Include its Base64 value and
  build number in the upload. Register the two feed verification keys in the client trust policy.
  Test both x64 and arm64 Appcasts with the intended application.

Once the plan is prepared, each metadata signer independently fetches the required material,
reproduces the bytes and signs them. Worker verifies the results and activates the client head,
repository snapshots and Appcasts in one transaction. Verify the release details, current snapshot,
public key digest, package version and Sparkle enclosure before announcing a release.

## Operations

- Check signer receipts, the active scope, publication ID, time window and key IDs if a destination
  is waiting. A signed package request must be repeated byte for byte when retrieving a lost reply.
- If a package key is still required by an active snapshot, finish its retirement procedure before
  selecting another key. Coordinate a trust update with installed clients before changing an archive
  key. Keep old ledgers even after switching keys.
- [Renewal](manifest-renewal.md) uses the earliest relevant expiry.
  [Pausing](withdrawal-and-incident.md) creates signed replacement material. Check the client-facing
  repositories and Appcast as well as the channel head.
