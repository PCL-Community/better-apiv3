# Administration console

## Development

Follow the [workspace setup](../README.md#develop-locally) for PostgreSQL, credentials and GitHub
OAuth. Run commands from the repository root.

- `bun run dev` builds Rust Web, starts its API on `127.0.0.1:3401` and runs Vite at
  [localhost:3400](http://localhost:3400/admin). Open the Vite address. It preserves the browser
  origin and proxies `/control`, `/v3` and `/api/v3` to Rust. Keep `console.origin` set to
  `http://localhost:3400` and the OAuth callback at `http://localhost:3400/control/callback`. Leave
  both ports free and use a loopback address for metrics. Ctrl+C stops both processes.
- React and CSS changes apply through HMR. No asset build is required. To restart Rust independently
  while editing the API, run `bun run dev:api` and `bun run dev:console` in separate terminals. The
  [launcher](../scripts/dev.ts) starts Vite without loading project environment files or forwarding
  service credentials.
- `bun run dev:web` builds the console and serves the bundle through Rust. Use this to check direct
  links, static assets and the production content security policy. Restart the command after editing
  assets. `bun run demo` uses an isolated bundle and sample database.

## Adding a page

1. Add a [file route](src/routes) with `createFileRoute`. Place authenticated pages under `admin`
   and use its pathless `_shell` layout for the shared navigation. Keep URL validation, loader
   dependencies and page composition in the route. Read organization and project context from the
   parent matches. Use the shared [layouts](src/layouts) for breadcrumbs and page titles.
2. Let the [Router](src/app/router.tsx) prepare data through the same query options used by the
   component. Keep query definitions, mutations, form state, display models and local styles in
   [features](src/features). Include scope, filters and cursor in the query key. Invalidate the
   affected resources after a mutation. Use the [query client](src/app/query-client.ts) defaults for
   writes, including disabled retries.
3. Use TanStack links for internal navigation. Primer controls accept the
   [link adapter](src/components/router-link.tsx) via `as`. Use regular anchors for files and
   external destinations. Add copy to the [dictionaries](messages). The
   [locale store](src/i18n/locale.ts) updates the interface without remounting the page.
4. Vite updates [the route tree](src/routeTree.gen.ts) automatically. Run
   `bun run --cwd console routes` to regenerate it without starting Vite. Include the generated tree
   with route changes. [The build](vite.config.ts) emits `pages.json` from the same routes.
   [Rust Web](../backend/src/console/pages.rs) reads this manifest and `index.html` on startup so
   deep links and refreshes work without a separate list of page paths in Rust.

The [admin parent](src/routes/admin/route.tsx) checks the account on protected navigation.
[Session changes](src/features/security/session.ts) clear cached data for the affected scope. Rust
authorizes every operation. Keep passkey confirmation, device authorization and signing separate
from cached page data.

## Contracts and checks

- Define management payloads and responses in [Rust](../backend/src/console/schema.rs). Run
  `bun run openapi:export` and include the [documents](../openapi) and
  [generated types](src/api/generated/api.d.ts) with API changes. Use
  [contract helpers](src/api/contract.ts) to derive request, response and query parameter types.
- Run `bun run openapi:check`, `bun run typecheck`, `bun run lint` and `bun run console:test`.
  `bun run test:interop` runs the [browser scenarios](tests) against Rust Web with isolated data,
  including Vite refresh and the bundled console. See the
  [integration prerequisites](../backend/README.md#verify-changes). Node.js 26 runs the browser
  tests and signing fixtures.
- `bun run console:build` writes `console/dist`. The demo uses `console/dist-demo`. Deploy the
  entire output with the matching Rust binary. Both builds include the reference viewer at `/docs`.
