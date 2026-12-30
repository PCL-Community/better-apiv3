# Sign-in, passkeys and recovery

GitHub authenticates people. An organization role determines what a member may do. Passkeys confirm
individual changes. A release approval device signs a particular publication plan and needs separate
authorization.

## First access

1. Register the OAuth callback at `<console.origin>/control/callback`. Use HTTPS and a stable DNS
   name in production. The browser binds passkeys to that host. The login asks GitHub for `read:org`
   to check organization and team membership.
2. Add the operator's numeric GitHub ID to `console.allowed_github_ids`, restart Web and have the
   operator sign in. Verify the ID independently before granting a role.
3. From a trusted terminal configured for the correct database, run
   `apiv3ctl bootstrap 123456 example "Example Organization"` with the actual user, slug and name.
   The operation creates or updates the organization and assigns the owner role.
4. Create the necessary **Access rules** for additional users. An explicit membership and permission
   to sign in are separate. Keep a working owner sign-in path when changing rules. For users outside
   the ID list, login requires a matching enabled rule. Selecting `console.require_all_rules`
   requires all enabled login rules to match.
5. Use **Members** to grant explicit roles or disable access. GitHub user rules match the numeric
   identity. Organization and team grants require a current GitHub membership observation. When
   GitHub is temporarily unavailable, these grants become read-only after five minutes and expire
   after thirty. Explicit roles and personal rules are evaluated separately.

Sessions expire after thirty minutes without renewal. Activity can refresh a session every five
minutes up to twelve hours from sign-in. Under **Account security**, sign out one other session or
all others. Review the organization's audit history after changing access.

## Register a passkey

1. In a private terminal, run `apiv3ctl enroll 123456` for the verified account. The command prints
   a one-time setup code valid for ten minutes. A new issue replaces the previous code. Deliver it
   through a verified private channel and keep command output out of logs.
2. Open **Account security → Add a passkey**. Enter the code and a device label and complete the
   browser prompt. Add a backup passkey on another device. Changing registered keys requires a
   working passkey and at least one key must remain.
3. Turn on `console.require_passkey` for mandatory confirmation across accounts. Run
   `apiv3ctl check web`, restart Web, perform a controlled settings change and check its audit
   event.

During a staged rollout, issuing the first code makes passkey confirmation mandatory for that
account even if the global setting is off. Expiration, cleanup and backup restoration invalidate
temporary codes without clearing this requirement. Request a fresh code to finish enrollment.

A confirmation covers the session, operation, request content, current access and policy versions
and registered keys. Review the visible change before approving. Challenges expire after two
minutes. A newer challenge of the same kind replaces the old one in the current session. If a write
fails, review the form and confirm it again.

## Lost keys

If a working backup remains, register its replacement first and remove the lost key. If all keys are
unavailable, verify the person's identity and numeric GitHub ID outside this service. Run
`apiv3ctl recover 123456` only for the verified account. This immediately removes its passkeys, ends
all its sessions and issues a fresh setup code. The user must sign in again and register replacement
keys. Review organization membership, GitHub access and authorized release devices separately. The
operator actions are recorded as `security.*` events.
