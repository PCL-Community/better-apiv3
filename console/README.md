# Administration console

Run commands from the [workspace root](../README.md). Start with `bun run demo` for sample data. For
a development database, [configure Web](../README.md#develop-locally) and run `bun run dev`. After
changing the front end, rebuild it with `bun run console:build` and restart Web. Web loads the HTML
and derives its content security policy at startup.

## How a page opens

1. [Web](../backend/src/console/pages.rs) serves the [entry document](index.html) for known page
   URLs. Direct links and refreshes use the same document.
2. [React](src/main.tsx) mounts the [console](src/client/console.tsx) with the saved language, color
   mode and a per-tab query client. [TanStack Router](src/client/routes.tsx) checks the account on
   protected navigation, then loads the requested [page](src/views). The previous page stays visible
   during navigation. The public API reference at `/docs` works anonymously.
3. [TanStack Query](src/client/queries.ts) shares requests within a page. Loaders receive the
   authenticated account and a scoped reader. Pass that reader to the [API adapters](src/client) and
   return data for rendering. The display components use [Primer](src/components),
   [domain controls](src/modules) and [translations](messages).
4. After a write, use the response to update the affected data or refresh the corresponding
   resource. Permissions and account changes require a fresh account check. The
   [request helper](src/lib/api.ts) handles errors and passkey confirmation. Rust makes the
   authorization decisions and applies each change.

When adding a page, register both the browser route and the Web entry URL. Check direct links, back
and forward navigation, authentication, loading and error states in the browser.

## Contracts and builds

- The Rust [OpenAPI generator](../backend/src/openapi.rs) defines the wire contracts. Run
  `bun run openapi:export` after changing the API. Commit the [documents](../openapi) and
  [generated types](src/client/api.d.ts) together. [Contract helpers](src/client/contract.ts) expose
  request, response and schema types to adapters.
- `bun run openapi:check` verifies the generated files. Run `bun run typecheck`, `bun run lint` and
  `bun run console:test` for local checks. `bun run test:interop` runs the browser scenarios in
  [tests](tests) against Rust Web with isolated data and checks the public API. Use Node.js 26 for
  browser integration, signing fixtures and load tests. Bun runs the UI build, demo launcher,
  contract generation, type checks and unit tests.
- [Vite](vite.config.ts) writes production assets to `console/dist` and demo assets to
  `console/dist-demo`. Each includes the API reference viewer. Only public build settings belong in
  the browser bundle. Set database, OAuth and signing credentials on the corresponding
  [Rust services](../docs/runbooks/environment.md).
