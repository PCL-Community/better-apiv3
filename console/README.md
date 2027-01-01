# Console

The administration console: a static single-page application built with Vite, React, Tailwind CSS v4
and shadcn/ui on Base UI. The Rust Web process serves the exported `dist` directory; none of this
runs on the server.

## Scripts

| Command                           | Purpose                                             |
| --------------------------------- | --------------------------------------------------- |
| `bun run --cwd console dev`       | Vite development server                             |
| `bun run --cwd console build`     | Type-check and export to `console/dist`             |
| `bun run --cwd console lint`      | ESLint                                              |
| `bun run --cwd console typecheck` | TypeScript project build check                      |
| `bun run --cwd console test`      | Node unit tests                                     |
| `bun run --cwd console contracts` | Regenerate `src/api.d.ts` from `openapi/admin.json` |

Run commands from the repository root with `bun run console:build`, `console:test` and the other
root scripts. The interface contract is generated from the Rust OpenAPI document; see
`docs/quickstart/` for the local stack and `temp/console-rewrite-research.md` for the migration
inventory.
