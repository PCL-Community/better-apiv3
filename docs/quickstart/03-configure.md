# Configure the process

Create local files from the [environment](../../.env.example) and
[configuration](../../backend/apiv3.example.yaml) templates. The copies are ignored by Git.

```sh
cp -n .env.example .env.local
cp -n backend/apiv3.example.yaml backend/apiv3.yaml
```

## Set up local storage and the console

Edit the corresponding sections of `backend/apiv3.yaml`. Replace the path with an absolute directory
writable by your account, preferably outside the checkout. Replace `123456` with your numeric GitHub
user ID.

```yaml
object_root: "/home/USER/apiv3-objects"
console:
    origin: "http://localhost:3400"
    assets: "console/dist"
    allowed_github_ids: [123456]
    require_all_rules: false
    require_passkey: false
    sudo_timeout_minutes: 15
```

`bun run ctl storage-init` creates the local object directory when its parent is writable. For S3,
configure the `s3` section and credentials instead of `object_root`. Leave `release` disabled until
you have configured the build App.

The console uses GitHub for sign-in. Register an OAuth App with these values before starting Web.

| OAuth App field            | Local value                              |
| -------------------------- | ---------------------------------------- |
| Homepage URL               | `http://localhost:3400`                  |
| Authorization callback URL | `http://localhost:3400/control/callback` |

The callback uses `console.origin`. Use `localhost` for local HTTP. A different domain needs HTTPS.
If you only want the public API, leave the entire `console` section commented out and skip the OAuth
and passkey steps. The console routes will be unavailable.

## Configure the process environment

Keep the development URLs from `.env.example` if you used the default Compose settings. In
`.env.local`, uncomment the credential lines and enter the OAuth App client ID and secret. Generate
two independent keys in a private terminal.

```sh
openssl rand -hex 32
openssl rand -hex 32
```

Use the first value for `APIV3_SESSION_KEY` and the second for `APIV3_MIRROR_KEY`. The session key
is required for console sign-in. The mirror key lets Web and Worker manage mirror credentials. Use
the same mirror key for both services.

| Variable              | Local value                                            |
| --------------------- | ------------------------------------------------------ |
| `APIV3_CONFIG`        | `backend/apiv3.yaml`                                   |
| `APIV3_DATABASE_URL`  | `postgres://app:development@127.0.0.1:55432/apiv3_dev` |
| `APIV3_REDIS_URL`     | `redis://127.0.0.1:56379`                              |
| `APIV3_GITHUB_ID`     | OAuth App client ID                                    |
| `APIV3_GITHUB_SECRET` | OAuth App client secret                                |
| `APIV3_SESSION_KEY`   | 64 hexadecimal digits                                  |
| `APIV3_MIRROR_KEY`    | A different 64-digit hexadecimal value                 |

## How variables reach the binaries

`bun run dev`, `dev:api`, `dev:web`, `start`, `worker`, `ctl` and `doctor` share
[the environment loader](../../scripts/env.ts). It reads the repository's `.env.local` as data. An
exported variable wins over the file, even when its value is empty. If the file is absent, the
commands use the existing process environment. The isolated demo has its own settings.

For direct Cargo or binary invocations, provide the
[process environment](../runbooks/environment.md) in your shell or service manager. With Compose,
supply the relevant environment file to Compose.

## Check the configuration

```sh
bun run doctor
bun run ctl check
```

`doctor` checks the local tools, settings and service connections. A fresh checkout may have
warnings about migrations, storage and Vite assets. The next step prepares the database and storage.
Live development uses Vite directly. Run `bun run console:build` before checking the static bundle.
The Rust CLI validates the complete YAML schema with `ctl check`.

[Initialize the database and start Web](04-first-run.md)
