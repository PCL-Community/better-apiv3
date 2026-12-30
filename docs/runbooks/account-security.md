# Account security

GitHub authenticates administrative users. Passkeys confirm specific changes after sign-in.
Publication approval devices and publishing keys keep their existing roles.

## Rollout

1. Apply the database migrations, configure `APP_ORIGIN` with the exact browser origin and use HTTPS
   in production. Use `http://localhost` for local development. Keep this hostname stable. Each
   credential belongs to its relying party.
2. Make sure the user has signed in with their GitHub account. Independently confirm their numeric
   GitHub account ID. Run the following command from a trusted interactive terminal in a checkout
   with the matching database configuration and dependencies installed.

    ```sh
    bun run security:enroll --github-id 123456
    ```

    The command creates a ten-minute setup code. It prints the code only to an interactive terminal.
    Give the code directly to the intended user through an authenticated private channel. Each
    reissue replaces the previous code. Keep setup codes, request bodies and the `X-APIV3-Step-Up`
    header out of logs and traces.

3. Have the user open **Profile → Account security → Add a passkey**. Enter the code and a device
   label, then complete the browser prompt. Add a backup passkey on another device. Changes to the
   list of passkeys require verification with a registered key. The account must keep at least one
   key.
4. Rehearse recovery in an isolated environment and enroll all owners. In the Web service's
   `config.yaml`, set `requirePasskey` under `security`.

    ```yaml
    security:
        requirePasskey: true
    ```

    Run `bun run config:check --service web` with the Web environment, then restart Web. Confirm a
    change to an organization rule and verify the change in the audit history.

During staged rollout, leaving `security.requirePasskey` unset or false protects accounts
individually from the moment a setup code is issued. Expired setup codes leave sensitive changes
blocked until a new code is issued and enrollment succeeds. Accounts that have never started
enrollment still follow the previous authorization policy in this mode. Enabling the setting extends
the requirement to all users making protected changes.

## What to expect

- A protected change prompts for confirmation before changing member permissions, login rules,
  signing keys, build repository, channel delegation or channel settings. The prompt lists the
  organization, relevant project and selected changes. Review the underlying form before approving.
- The authorization is bound to the user, session, operation, request contents, relevant policy
  versions and credential set. A challenge lasts two minutes. Only the latest prompt of each type
  can be completed per session. If a change fails, review the form and confirm it again.
- Publishing an approved release, editing a draft and running scheduled builds retain their existing
  workflows.
- Under **Account security**, sign out a single other session or all other sessions. The current
  browser stays signed in. Session activity reflects the latest session refresh.

## Lost keys

If a working backup passkey remains, add a replacement in **Account security**, then remove the lost
one. If all registered keys are unavailable, verify the user's identity and the numeric GitHub ID
independently. Run the following command on the trusted host.

```sh
bun run security:enroll --github-id 123456 --recover
```

Recovery immediately removes that user's passkeys, ends all their sessions and issues a fresh setup
code. Ask the user to sign in with GitHub again and register replacement keys. The local command and
account changes are recorded as `security.*` audit events. Recovery does not change membership or
release-device authorization. Review those separately after a device is lost.

[WebAuthn verification](https://www.w3.org/TR/webauthn-3/#sctn-verifying-assertion) and
[SimpleWebAuthn server documentation](https://simplewebauthn.dev/docs/packages/server) describe the
authentication mechanism.
