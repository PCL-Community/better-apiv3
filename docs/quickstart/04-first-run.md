# Create the schema and run Web

Run every command from the repository root. The scripts load `.env.local` themselves; no export is
needed in the shell.

```sh
bun install --frozen-lockfile --ignore-scripts

bun run doctor
bun run ctl check
bun run ctl migrate
bun run ctl storage-init
```

`doctor` checks the tools, configuration, environment variables and service connections in one pass.
Fix everything it reports before continuing.

What each step does:

- `ctl check` validates `backend/apiv3.yaml`.
- `ctl migrate` creates the schema. Migrations are embedded in the binary, recorded with SHA-256
  checksums, and refuse to run against a different schema. An unfinished restore blocks startup.
- `ctl storage-init` creates the content-addressed shard layout under `object_root`.

Then start the Web process:

```sh
bun run dev
```

`dev` builds the console into `console/dist` (a Next.js static export) and then runs
`cargo run --bin apiv3-web` in debug mode. Watch for `Listening on 127.0.0.1:3400`.

## Verify

In a second terminal:

```sh
curl -fsS http://127.0.0.1:3400/v3/health
curl -fsS http://127.0.0.1:3400/v3/ready
curl -fsS http://127.0.0.1:3400/v3/openapi.json | head
curl -fsS -o /dev/null -w '%{http_code}\n' http://localhost:3400/admin
```

- `/v3/health` reports the process is alive.
- `/v3/ready` checks PostgreSQL, Redis and storage; `/v3/ready?scope=deployment` checks the same set
  from a deployment point of view.
- `/v3/openapi.json` is the public contract, also served at `/docs` when the console is enabled.
- `/admin` must answer `200` and `/` must redirect to `/admin`. A `404` with `ROUTE_NOT_FOUND` means
  `console:` is still commented out in the YAML: restart Web after enabling it.

## Working loop

- Editing Next.js pages or messages: run `bun run dev` again (or `bun run console:build`) so the
  export in `console/dist` is rebuilt. Web serves the files it loaded at startup.
- Editing Rust: restart `bun run dev`. To skip the console rebuild between Rust-only changes, run
  `bun run dev:web` instead; run `bun run console:build` when the page assets change.
- Editing `backend/apiv3.yaml`: restart Web; a new `namespace` should also come with a fresh
  database.

`bun run dev` runs only the public API and the console. Job execution, scheduled channels, mirrors
and retention need the worker. Build release binaries once and start the worker in another terminal:

```sh
bun run build
bun run worker
```

The worker and Web must share `namespace`, storage settings and the release configuration. Until the
worker runs, the console still works for browsing sample or manual data, but no scheduled jobs are
processed.

Next: [sign in and create the first organization](05-sign-in-and-bootstrap.md).
