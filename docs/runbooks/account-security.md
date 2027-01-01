# Sign-in, passkeys and recovery

Sign in with GitHub. The server checks your organization role for every action, including actions in
sudo mode. A release approval device still signs the exact publication plan, and independent signers
still verify their policies before signing.

## First access

1. Register the OAuth callback at `<console.origin>/control/callback`. Use HTTPS and a stable DNS
   name in production. The browser binds passkeys to that host. The login asks GitHub for `read:org`
   to check organization and team membership.
2. Add the operator's numeric GitHub ID to `console.allowed_github_ids`, restart Web and have the
   operator sign in. Verify the ID independently before granting a role.
3. From a trusted terminal configured for the correct database, run
   `apiv3ctl bootstrap 123456 example "Example Organization"` with the actual user, slug and name.
   The operation creates or updates the organization and assigns the owner role.
4. [Register a passkey](#register-a-passkey) before granting access.
5. Create the necessary **Access rules** for additional users. An explicit membership and permission
   to sign in are separate. Keep a working owner sign-in path when changing rules. For users outside
   the ID list, login requires a matching enabled rule. Selecting `console.require_all_rules`
   requires all enabled login rules to match.
6. Use **Members** to grant explicit roles or disable access. GitHub user rules match the numeric
   identity. The console starts rechecking organization and team membership on requests after four
   minutes. A successful refresh with unchanged membership preserves the sudo deadline. If GitHub is
   unavailable, grants become read-only after five minutes and expire after thirty. A failed refresh
   that reduces your effective role ends sudo mode. A later refresh cannot restore that window.
   Explicit roles and personal rules are evaluated separately.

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

Users without a key can perform routine work within their roles. Sensitive and critical actions
require a registered key even when `console.require_passkey` is false. Setting it to true displays
the enrollment requirement to all users in **Account security**. Issuing the first code sets that
reminder for the account. If a code expires or a backup is restored, request a new one.

## Sudo mode

Submit the change as usual. The server compares it with the saved values. If several fields change
together, the highest verification level applies to the entire request.

- **Routine** — manage projects, announcements, mirrors and package repositories, change version
  rules or retention, and publish releases with an authorized device. These actions use your role
  without a passkey prompt.
- **Sensitive** — grant or restore member access, expand sign-in rules, change the trusted build
  repository or workflow, change release authorization, scheduling or renewal policy, enable or
  disable Sparkle for a channel, or change the RPM signature requirement. Confirm once to enter sudo
  mode.
- **Critical** — grant or remove ownership, change an owner rule, add or remove a passkey after
  enrollment, rotate or revoke signing keys, change root delegations, or authorize or revoke release
  devices. Confirm each change separately, even in sudo mode. These confirmations never start or
  extend sudo mode.

For example, editing only a channel's version rule is routine. Editing its schedule as well requires
sudo mode. Replacing its signing keys in the same save requires fresh confirmation.

Use the member's existing entry to change a role or restore access. Adding the same GitHub ID again
leaves the current role and access state unchanged.

Reimporting a repository disables all enabled channels, including scheduled builds, even if the
repository and branch stay the same. Review the affected channels in the form. If someone changes
the project settings before you submit, refresh the page and review the list again. Re-enable the
channels after checking the imported settings.

Editing an Appcast description is routine. Enabling or disabling Sparkle in a delegated channel
changes which keys can sign its feed. Raise the policy version, save the settings and register a new
delegation under **Signing keys** before publishing. When rotating Sparkle feed keys, raise the
policy version on every affected channel before exporting the file for offline signing. **Signing
keys** links to the channels that still need a version change. Root approval remains a separate
step.

Review the requested change and follow the browser's passkey prompt. On success, the console
automatically continues the original action. A challenge lasts two minutes and is bound to the
session and the requested change. Starting another confirmation in the same session replaces the
pending one. Navigating away cancels pending checks and open confirmations. If access or the saved
data changes during confirmation, refresh and review the change before retrying.

The default window lasts 15 minutes from verification. Set
[`console.sudo_timeout_minutes`](environment.md#yaml-choices) to an integer from 1 to 720. Activity
never extends the deadline. The server fixes the deadline at verification, capped at twelve hours
from sign-in. Changing the setting applies only to new windows. Tabs sharing the same sign-in
session and organization share the window. Other organizations and sign-in sessions require their
own verification. Open the profile menu on an organization or project page to see the time
remaining. Choose **Exit sudo mode** to end the window across those tabs while staying signed in. If
the status cannot be loaded, you can retry the lookup or exit sudo mode from the same menu.

Signing out or losing the session ends its grants. Changes to your organization permissions or
release device access invalidate your window in that organization. Changing passkeys, recovering
your account or revoking another session clears your windows across organizations. Review
`security.sudo_started` and `security.sudo_ended` in the organization audit history for entries and
manual exits.

## Lost keys

If a working backup remains, register its replacement first and remove the lost key. If all keys are
unavailable, verify the person's identity and numeric GitHub ID outside this service. Run
`apiv3ctl recover 123456` only for the verified account. This immediately removes its passkeys, ends
all its sessions and issues a fresh setup code. The user must sign in again and register replacement
keys. Review organization membership, GitHub access and authorized release devices separately. The
operator actions are recorded as `security.*` events.
