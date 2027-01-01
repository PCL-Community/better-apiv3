# Sign in and create the first organization

Open <http://localhost:3400/admin> and sign in with the account listed in
`console.allowed_github_ids`. The OAuth callback must match
[the configured origin](03-configure.md). The first successful sign-in records the GitHub identity.
The account starts without an organization.

## Assign the first owner

In a terminal configured for the same development database, replace the three example arguments with
the verified GitHub user ID, the organization slug and its display name.

```sh
bun run ctl bootstrap 123456 example "Example Organization"
```

The slug accepts 1–63 lowercase letters, digits and hyphens. It cannot start or end with a hyphen.
The display name can contain up to 100 UTF-16 code units.

The command prints the organization UUID and records `organization.bootstrap_owner` in the audit
log. Reusing a slug updates the organization name and assigns the specified account the owner role.
The console uses the UUID for navigation. Public API URLs use the organization slug.

Sign in again to see the organization. Keep the owner's GitHub ID in the sign-in list until another
enabled access rule covers this account. Organization membership and permission to sign in are
separate.

## Enroll a passkey

Day-to-day operations use the account's role. Sensitive actions require a passkey and share a fixed
sudo window within one session and organization. Critical actions require fresh verification each
time. Setting `console.require_passkey` to `false` only affects the enrollment reminder.

Issue the first enrollment code in a private terminal using the verified GitHub ID.

```sh
bun run ctl enroll 123456
```

Under **Account security → Add a passkey**, enter the code and a device name within ten minutes.
Register a backup passkey while you still have access. See the
[account security guide](../runbooks/account-security.md) for recovery and access rules.

## Related guides

- [Public API](http://localhost:3400/docs) and
  [administrative API](http://localhost:3400/admin/docs)
- [Deployment](../runbooks/deployment.md) and
  [automated publishing](../runbooks/automated-publishing.md)
- [Signing hosts](../../signer/README.md)
- [Troubleshooting](06-troubleshooting.md)
