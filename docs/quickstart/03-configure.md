# Configure the process

Copy the two templates. They are ignored by Git, so each checkout keeps its own settings.

```sh
cp -n .env.example .env.local
cp -n backend/apiv3.example.yaml backend/apiv3.yaml
```

## `backend/apiv3.yaml`

The file is read through `APIV3_CONFIG` and validated by `bun run ctl check`. Two changes are
required for a working development setup:

```yaml
# 1. Object storage. Must be an absolute path, writable, and outside the checkout.
object_root: "/home/USER/apiv3-objects"

# 2. Console. Required for /admin and for redirecting / to /admin.
console:
    origin: "http://localhost:3400"
    assets: "console/dist"
    allowed_github_ids: [123456]
    require_all_rules: false
    require_passkey: false
```

Create the object directory yourself; `storage-init` creates the shards inside it but not the root:

```sh
mkdir -p /home/USER/apiv3-objects
```

Replace `123456` with your numeric GitHub user ID. A numeric ID only grants sign-in eligibility; the
first owner is assigned by `bootstrap` in the next step. Keep the ID in the list until another
sign-in rule covers it.

Notes:

- `object_root` and `s3` are mutually exclusive. Leaving both unset makes `storage-init` fail with
  `Configure object_root or s3 in the YAML file selected by APIV3_CONFIG`.
- `console.origin` must be the exact browser origin: scheme, host and port. Use `localhost` if you
  open `http://localhost:3400/admin`; `127.0.0.1` is a different origin and a `POST` from it is
  rejected with `403 CSRF_ORIGIN_REJECTED`.
- Plain HTTP is accepted only for loopback origins.
- Leave `release:` commented until a GitHub App exists. Enabling it requires an object store.
- `worker:` and `upload:` keep their defaults for a development setup.

## `.env.local`

The file holds the process environment; see [environment.md](../runbooks/environment.md) for every
variable. For the console you need all five:

```sh
APIV3_CONFIG=backend/apiv3.yaml
APIV3_DATABASE_URL=postgres://app:PASSWORD@127.0.0.1:55432/apiv3_dev
APIV3_REDIS_URL=redis://127.0.0.1:56379

APIV3_GITHUB_ID=your-oauth-app-client-id
APIV3_GITHUB_SECRET=your-oauth-app-client-secret
APIV3_SESSION_KEY=<64 hex digits>
APIV3_MIRROR_KEY=<different 64 hex digits>
```

Generate the two keys separately and never reuse one for both:

```sh
openssl rand -hex 32   # APIV3_SESSION_KEY
openssl rand -hex 32   # APIV3_MIRROR_KEY
```

`APIV3_DATABASE_URL`'s password must match `POSTGRES_PASSWORD` in `compose.yaml`.

## How the variables reach the binaries

The Rust binaries read the **process environment** and never look for `.env.local` themselves.
`bun run <script>` does not inject `.env.local` into its child processes either: verified with Bun
1.5, `bun -e 'console.log(process.env.X)'` sees the file while `bun run script` does not. That is
why the `ctl`, `dev`, `worker` and `start` scripts run through `scripts/env.mjs`, which loads
`.env.local` into the environment of the command it starts. Use the scripts normally:

```sh
bun run ctl migrate
bun run dev
```

Variables already exported in the shell take precedence over the file, and a missing `.env.local` is
ignored, so the same scripts work in CI. When calling a binary directly
(`cargo run --bin apiv3ctl -- migrate` or `target/release/apiv3-web`), export the file first:

```sh
set -a; . ./.env.local; set +a
```

`scripts/env.mjs` is Node.js, so it also works on shells that cannot source a file, including
Windows shells.

## Check what you have

```sh
bun run doctor
bun run ctl check
bun run ctl check web
```

`doctor` inspects the toolchain, `.env.local`, `backend/apiv3.yaml`, the object directory, service
connectivity and the console settings, then prints a fix for each problem. `ctl check` validates
only the YAML. `ctl check web` constructs the Web service and catches missing console credentials or
a bad session key.

Next: [create the schema and run Web](04-first-run.md).
