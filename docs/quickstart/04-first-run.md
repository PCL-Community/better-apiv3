# Initialize the database and start Web

Run these commands from the repository root after configuring the environment.

```sh
bun run doctor
bun run ctl check
bun run ctl migrate
bun run ctl storage-init
bun run dev
```

Resolve any failed checks before proceeding. On an empty database, `doctor` reports pending
migrations as a warning. The migration command records the checksum of each applied SQL file. The
storage command prepares the local directory or the configured bucket.

`bun run dev` starts Rust on `127.0.0.1:3401` and Vite on `http://localhost:3400`. Wait for both
addresses, then open [the console](http://localhost:3400/admin). Use the Vite address for pages and
API requests. Vite proxies the API to Rust. The API port alone serves no pages.

To validate a static build, run `bun run console:build`, then `bun run ctl check web`. This checks
the credentials, `index.html` and `pages.json`.

## Verify the running service

Open a second terminal.

```sh
curl -fsS http://localhost:3400/v3/health
curl -fsS http://localhost:3400/v3/ready
curl -fsS 'http://localhost:3400/v3/ready?scope=deployment'
curl -fsS -o /dev/null http://localhost:3400/v3/openapi.json
curl -fsS -o /dev/null -w '%{http_code}\n' http://localhost:3400/admin
```

- Health checks that Web is running. Read readiness checks PostgreSQL and any configured storage.
  Deployment readiness requires PostgreSQL, Redis and storage to be healthy.
- With `console` enabled, open `/admin` in a browser to sign in. The
  [public reference](http://localhost:3400/docs) opens the API documentation.
- The public contract at `/v3/openapi.json` also works with the console disabled.

## Development commands

| Change                      | Command                                                                               |
| --------------------------- | ------------------------------------------------------------------------------------- |
| React components or CSS     | Save the file. Vite applies the edit in the open browser.                             |
| Rust or service settings    | Restart `bun run dev`, or use `bun run dev:api` and `bun run dev:console` separately. |
| Bundled Web server          | Stop Vite and run `bun run dev:web` to build and serve the static console.            |
| Code ready for verification | Run `bun run check` for formatting, lint, type checks, OpenAPI and unit tests         |

The optional [VS Code workspace](../../better-apiv3.code-workspace) includes tasks for these
commands. Cargo's development profile keeps line tables and uses the default incremental build
settings. Set `CARGO_INCREMENTAL=0` when disk space is limited.

## Worker

Scheduled releases, mirror jobs and retention require a worker. Build the release binaries, then run
the worker in a separate terminal with the same database, namespace, storage and release settings as
Web.

```sh
bun run build
bun run worker
```

To run the release build of Web, stop the development server and use `bun run start`.

[Sign in and create the first organization](05-sign-in-and-bootstrap.md)
