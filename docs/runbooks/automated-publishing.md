# Automated channel publishing

An administrator provisions the GitHub Apps and two independent
[HSM signers](../../signer/README.md) once. A maintainer with an authorized device can then approve
a release from **Releases**. Scheduled channels follow the same build and verification steps without
an operator or GitHub Release.

## Server setup

1. Complete the [deployment](deployment.md) first. Give Web and Worker access to the same object
   store. Size the proxy request limit, upload deadlines, temporary directory and storage quotas for
   the largest build. For local storage, mount the same persistent object directory in both
   containers. For S3, set the public bucket origin in `s3.public_base_url`.
2. Register a [GitHub App](https://github.com/settings/apps/new) for builds. Grant Actions read and
   write, Contents read-only and Metadata read-only. Disable webhooks. To publish GitHub Releases
   create a separate App with Contents read and write. Restrict both installations to approved
   repositories. Keep sign-in on its own OAuth App.
3. Place the build PEM at `build-credentials/build.pem` in the deployment directory. Add
   `APIV3_BUILD_APP_KEY_FILE=/run/credentials/build/build.pem` to `web.env` and `worker.env`. For
   GitHub Releases place the other PEM in `release-credentials/release.pem` and set
   `APIV3_RELEASE_APP_KEY_FILE=/run/credentials/release/release.pem` only in `worker.env`. Keep
   files readable by the runtime identity. App keys authenticate GitHub operations. The devices
   holding publication keys stay on separate signing hosts.
4. Add the following settings to `config.yaml`. Replace the example address, numeric App IDs and
   slugs. Omit the `release_app` mapping for installations without GitHub Releases.

```yaml
release:
    public_base_url: https://updates.example.org
    build_app:
        id: 101
        slug: example-build
    release_app:
        id: 102
        slug: example-release
```

Run `apiv3ctl check web` and `apiv3ctl check worker` in the respective containers and recreate the
affected services. Keep schedules off until all signers have the current scopes. Ensure runners can
reach the public upload URL and the independent [package signer](distribution-signer.md). Signers
need the private signing API on Web and read-only access to the protected repository.

## Connect a repository

1. Open the project's **Settings → Repository** as an organization owner. Choose **Install GitHub
   App**, select the account or organization and grant access to the intended repositories. If
   GitHub sends an installation request to an organization owner, wait for approval.
2. Return to the project and refresh the list if necessary. Use an account with GitHub **Admin**
   permission on the repository. Discovery checks the first 10 installations and up to 100
   repositories. Enter the full repository name or URL for other repositories. Manual entry uses the
   same checks.
3. Protect the source branch on GitHub. Commit the descriptor, version file and workflows described
   below to that branch. Register dispatchable workflows on the default branch as well, then select
   the protected branch. Type its exact name if it falls outside the first 100 protected branches.
4. For GitHub Releases enable the option and install the release App on the same repository. The
   worker verifies release access before dispatching a build that publishes to GitHub.
5. Import the configuration. The server checks repository identity and the operator's GitHub
   permission, then reads the descriptor, version and workflow files at one commit. Import creates
   missing channels and synchronizes the direct targets. Rebinding disables channel policies. Review
   and enable each channel again, re-export its signer scope and deploy the changed pins before
   resuming work. A project with an active channel head keeps its numeric repository ID. Only stable
   releases of that same repository can supply a scheduled version baseline.

Only name intended dispatch targets in the descriptor. Review the permissions, workflows, scripts
and dependencies that run on the protected branch. A workflow able to issue OIDC tokens for an
approved build can attest to its files. Protect the administration origin and authorized browsers as
well. The browser's non-exportable device key can still be used by code running on that origin.

## Configure channels

Add a build descriptor at `.apiv3/release.yml` on the protected branch. Use the platform IDs and
file formats supported by the application.

```yaml
version: 1
build:
    workflow: build.yml
    reusableWorkflows: []
    followUps: [notify.yml]
    versionFile: project.json
    basePointer: /version/base
    codePointer: /version/code
channels:
    stable: stable
    beta: beta
    nightly: nightly
platforms:
    windows:
        architectures: [x64, arm64]
        packages: [portable, zip]
        direct: portable
    linux:
        architectures: [x64, arm64]
        packages: [tar-gz, deb, rpm]
        direct: tar-gz
    macos:
        architectures: [x64, arm64]
        packages: [macos-app, dmg]
        direct: macos-app
```

The example assumes a JSON file such as `{"version":{"base":"2.15.1","code":524}}`. Omit `followUps`
if no post-release workflow is needed. Import registers direct update targets and reads the version
baseline. Re-import after changes to the build layout. Keep scheduled and manual channels in the
same project. Configure each channel's build targets and destinations. For APT, RPM or Sparkle,
provision the [distribution signer](distribution-signer.md) and enable the corresponding service
before enabling the channel. Declare `sparkle: true` at the top level only for applications with
native Sparkle support.

In each channel's signing settings, configure a separate ML-DSA-87 and RSA-4096 key pair for every
channel. For each signer, supply the public SPKI and the SHA-256 digest of its independent API
token, excluding the file's trailing newline.

For a manual channel, generate a browser key, authorize it for the selected channels and copy the
exported scope to each signer. Under **Build and release**, choose the GitHub prerelease setting and
any post-release workflow inputs. For example,
`[{"workflow":"notify.yml","inputs":{"channel":"preview"}}]` dispatches the named workflow after
publication. Define `tag` and `apiv3_request` as required string inputs on each follow-up workflow.
The worker supplies both values. Set the top-level `run-name` to
`apiv3-followup-${{ inputs.apiv3_request }}`. After a lost dispatch response the worker searches for
that exact run on the configured branch. If it cannot confirm the run, it stops and reports the
problem. Use **Retry failed workflows** on the published release to repeat the lookup. The worker
starts follow-ups after final publication. A failed workflow has its own run link and retry action.
A retry leaves successful workflows and the published version in place. Reimport the repository
after changing workflow inputs. Use non-secret inputs only.

For scheduled publication, open **Build and release** and enter a five-field cron expression and
IANA time zone such as `17 3 * * *` and `Asia/Shanghai`. Configure the signers with the file and
pointers declared above and the `nightly` suffix. Respect their minimum publication interval. When a
current stable baseline exists, the worker reuses its version and code and supplies its signed head
and index to both signers. If the baseline has expired, is paused or needs a new delegation, resolve
that condition first. Only projects without a stable baseline read the initial version and code from
source JSON at the protected commit. A base of `1.2.3`, code `501` and commit starting with
`abcdef123456` produce `1.2.3-nightly.abcdef123456` with code `501`. Treat the first 12 lowercase
hex characters as text, including leading zeros. The signed index contains the full commit. The
worker skips unchanged commits, rejects diverging history and never publishes a GitHub Release for a
scheduled channel.

Under **Signing keys**, choose **Export policies** and a suitable expiry date. Check the channel
identifiers and key fingerprints on both offline root devices. Follow the
[delegation procedure](../../signer/README.md#offline-authorization) to produce the client trust
bundle. Register its JSON and both independently verified root fingerprints under **Signing keys**.
Provision the two signers and embed the initial trusted roots and delegation in the client build.
Set matching lifetimes and renewal windows on all three hosts. Renew the delegation before expiry.
The public head response carries the current bundle digest in `X-ApiV3-Delegation`. Fetch
`GET /v3/{org}/{project}/delegations/{sha256}.json`, check the digest, verify both offline
signatures using the installed roots, and validate the channel and revision before accepting the
corresponding head and index. Cache the verified set together.

## Workflow contract

The entry workflow must support `workflow_dispatch` with string inputs `plan_id`, `plan_sha256`,
`expected_sha`, `channel`, `version`, `version_code` and `build_spec`. The last field is a JSON
object with `attempt`, `targets`, `github`, `repositories` and `sparkle`. For a Sparkle release, use
the assigned `macBuildNumber` as `CFBundleVersion` for every architecture, including Nightly. Each
target has `platform`, `arch` and `packageFormat`. Set the workflow run name to
`apiv3-${{ inputs.plan_id }}-${{ fromJSON(inputs.build_spec).attempt }}` so the worker can recover a
dispatch if the response is lost. Check the branch, protection status, commit and version before
building. The worker and signers expect the first run attempt. Grant `id-token: write` only to the
jobs that need it.

Upload every file using `PUT /api/v3/automation/plans/{plan_id}/files`. Send the raw file as the
body with its exact `Content-Length`. Construct a UTF-8 metadata object with the following fields.

```json
{
    "name": "example.tar.gz",
    "bytes": 1024,
    "sha256": "<lowercase file digest>",
    "publish": true,
    "target": {
        "platform": "linux",
        "arch": "x64",
        "packageFormat": "tar-gz",
        "format": "tar_gz"
    }
}
```

Set `publish` for GitHub attachments. Omit `target` for attachments without a direct update target.
Each direct target must occur exactly once. Set `X-Artifact-Metadata` to unpadded Base64URL of the
original metadata bytes. Request a
[GitHub OIDC token](https://docs.github.com/en/actions/reference/security/oidc) with audience
`apiv3:v1:{plan_id}:{plan_sha256}:{sha256(metadata bytes)}` and send it as a Bearer token. Send no
browser cookies or Origin header. Keep the metadata identical on retries. A 503 response with
`RUN_RECOVERY_PENDING` means the worker is confirming the workflow run ID. Retry with a fresh OIDC
token and the same file and metadata for up to three minutes.

For an APT or RPM package, include `repository` (`apt` or `rpm`) and `arch` in the metadata. Sign
RPM packages before calculating their digests. For a native Sparkle archive, include
`sparkle: true`, `arch`, `sparkleSignature` (EdDSA, Base64) and `sparkleVersion` (CFBundleVersion).

## Operations

Open **Releases**, choose **Publish a new release**, select a channel and enter the version. For
each language, write the **Update description** as plain text for the client and the **Release
notes** as detailed Markdown. GitHub uses the default language. Sparkle embeds the default or first
available translation, or links to each translation. Both use the detailed text when available and
otherwise show the description. Saving a draft does not allocate a version code. **Publish release**
signs the proposal in the authorized browser. Wait for the release details page before closing the
tab.

The editor stores each translation as a single string. A leading `<summary>…</summary>` contains the
full description, with `&`, `<` and `>` encoded as HTML entities. Two newlines separate it from the
detailed Markdown. An empty `<summary></summary>` explicitly omits the client description. Clients
can read this format in the signed index's `changes` or the localized `notesMarkdown` from
`GET /v3/{org}/{project}/releases/{releaseId}/notes`. The endpoint also reports `githubPublished`
even when a published release has no text.

The worker waits for required mirrors and includes verified mirror URLs in the update index.
Register every enabled mirror prefix on each signer. Each signer verifies the build identity,
artifact digests and approval. Direct-only releases can go live with the first pair of signatures.
When distribution is enabled, the first pair signs a preparation statement. The worker stages GitHub
assets, repository snapshots and Sparkle feeds as configured. GitHub can become public before the
final signatures arrive. The final pair binds publication to the same approval and index. The server
switches repository snapshots, Appcasts and the client head in a single transaction. The worker can
renew the current release or process a pause if the next release fails during distribution. Remote
systems have separate commit points. If an external publication succeeded before an interruption,
verify its recorded status and retry the existing release. Retrying a failed build starts a fresh
workflow for the same commit. Cancel an unsigned failed plan to release its version string, then
publish the corrected commit from a new draft. Retrying distribution reuses signed bytes and
reconciles existing assets. If a preparation has expired, publish a fresh version. Check GitHub
separately before announcing it.

Check the signed `GET /v3/{org}/{project}/channels/{channel}/head` before fetching
`GET /v3/{org}/{project}/indexes/{sha256}.json`. Verify the delegation, signatures, sequence, index
digest and length. Maintainers can pause a current release from its detail page. A pause takes
effect after signing and client refresh. Publish a corrected version with a higher code to resume
updates.

The hourly maintenance task keeps 30 successful scheduled builds by default, configurable per
channel. It protects in-use objects and valid signed releases. Nightly never creates GitHub
releases.
