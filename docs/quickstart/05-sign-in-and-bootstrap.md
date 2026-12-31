# Sign in and create the first organization

## Register the GitHub OAuth App

Create an OAuth App in your GitHub account settings with:

- Homepage URL: `http://localhost:3400`
- Authorization callback URL: `http://localhost:3400/control/callback`

Put the client ID and client secret into `.env.local` as `APIV3_GITHUB_ID` and
`APIV3_GITHUB_SECRET`. The callback is derived from `console.origin`; if you change one of them,
change the other.

## Open the console on the configured origin

Use <http://localhost:3400/admin>. Do not switch to `http://127.0.0.1:3400`:

- `localhost` and `127.0.0.1` are different origins. Every write request is checked against
  `console.origin`; a mismatch gets `403 CSRF_ORIGIN_REJECTED`.
- The OAuth callback and the session cookie are bound to that origin.

Sign in once with the GitHub account whose numeric ID is in `console.allowed_github_ids`. An allowed
account starts **without an organization**, which is expected.

Account rules in short: the numeric ID list grants sign-in eligibility only. Membership is granted
by `bootstrap` and does not change the login policy. Keep the first ID in the list until another
sign-in rule covers it.

## Bootstrap the first owner

Back in the terminal, with `.env.local` exported:

```sh
bun run ctl bootstrap 123456 example "Example Organization"
```

- `123456` is the numeric GitHub ID that just signed in. The identity must exist from a completed
  sign-in, or the command fails.
- `example` is the organization slug: 1–63 characters of lowercase letters, digits and hyphens, not
  starting or ending with a hyphen. It appears in URLs such as `/admin/organizations/example`.
- `"Example Organization"` is the display name: 1–100 characters.

The command is idempotent in slug: re-running it updates the display name and ensures the identity
is an owner. It prints `Organization <uuid> ready` and records an audit entry
`organization.bootstrap_owner`.

Reload the console. The organization is listed and the account has owner rights.

## Enroll a passkey

`require_passkey: false` lets you work without one, but changes that need confirmation use passkeys
once one exists. Issue a one-time enrollment code in a private terminal:

```sh
bun run ctl enroll 123456
```

Paste the printed code into **Account security** in the console, register the passkey, then reload.
Use `bun run ctl recover 123456` if a device is lost. Keep enrollment codes off shared terminals.

## Where to go next

- Public API contract: <http://localhost:3400/docs>, console reference: `/admin/docs`.
- Connect a repository and import `.apiv3/release.yml`: see the
  [deployment runbook](../runbooks/deployment.md) and
  [automated publishing](../runbooks/automated-publishing.md).
- Signing hosts and keys: [signer/README.md](../../signer/README.md).
- No repository or signing service yet? The demo preview, `bun run demo`, uses sample data and a
  GitHub simulator. It needs Podman on `PATH` and cannot run beside the manual stack.

Next: [troubleshooting](06-troubleshooting.md).
