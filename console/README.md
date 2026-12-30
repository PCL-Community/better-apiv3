# Administration console

Run commands from the [workspace root](../README.md). Start with `bun run demo` for sample data. For
a development database, [configure Web](../README.md#develop-locally) and run `bun run dev`. After
changing the front end, rebuild it with `bun run console:build` and restart Web. Web loads the HTML
and derives its content security policy at startup.

## How a page opens

1. [Web](../backend/src/console/pages.rs) serves the exported Next.js entry document for a known
   page URL. The entry document is shared by direct links, refreshes and initial visits.
2. [The Next.js entry](src/app/page.tsx) loads the [console](src/client/console.tsx) in the browser.
   The console selects the saved language and color mode, loads the current account and renders the
   shared admin layout.
3. [The route table](src/client/routes.ts) loads a [page](src/views), passing the path parameters
   and query string. Page components use [Primer components](src/components), domain-specific
   controls in [modules](src/modules) and translations from [messages](messages).
4. [Client adapters](src/client) obtain current data from the Rust control API. The
   [request helper](src/lib/api.ts) handles navigation, errors and passkey confirmation. Access
   decisions and changes to persistent state run on the server.

When adding a page, register both the browser route and the Web entry URL. Check direct links, back
and forward navigation, authentication, loading and error states in the browser.

## Contracts and builds

- The Rust [OpenAPI generator](../backend/src/openapi.rs) defines the wire contracts. Run
  `bun run openapi:export` after changing the API. Commit the [documents](../openapi) and
  [generated types](src/client/api.d.ts) together. [Contract helpers](src/client/contract.ts) expose
  request, response and schema types to adapters.
- `bun run openapi:check` verifies the generated files. Run `bun run typecheck`, `bun run lint` and
  `bun run console:test` for local checks. `bun run test:interop` runs the browser scenarios in
  [tests](tests) against Rust Web with isolated data and checks the public API.
- [The build script](build.mjs) exports production assets to `console/dist` and demo assets to
  `console/dist-demo`. Each includes the API reference viewer. Only public build settings belong in
  the browser bundle. Set database, OAuth and signing credentials on the corresponding
  [Rust services](../docs/runbooks/environment.md).
