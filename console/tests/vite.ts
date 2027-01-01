import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { resolve } from "node:path";
import { after } from "node:test";
import { createServer, normalizePath, type ViteDevServer } from "vite";

const root = resolve(import.meta.dirname, "..");
const component = normalizePath(resolve(root, "src/features/projects/project-settings-form.tsx"));
const style = normalizePath(resolve(root, "src/app/globals.css"));
let server: ViteDevServer;
let revision = 0;

export async function serve(origin: string, api: string) {
    assert.match(origin, /^http:\/\/localhost:\d+$/);
    assert.match(api, /^http:\/\/127\.0\.0\.1:\d+$/);

    const cacheDir = await mkdtemp(resolve(root, "node_modules/.vite-test-"));
    after(async () => {
        try {
            await server?.close();
        } finally {
            await rm(cacheDir, { recursive: true, force: true });
        }
    });

    server = await createServer({
        root,
        cacheDir,
        logLevel: "error",
        server: {
            port: Number(new URL(origin).port),
            host: "127.0.0.1",
        },
        plugins: [
            {
                name: "local-test-fixtures",
                enforce: "pre",
                configResolved({ server }) {
                    assert.ok(server.proxy);
                    for (const rule of Object.values(server.proxy)) {
                        assert.ok(typeof rule === "object");
                        rule.target = api;
                    }
                    server.proxy["^/login/oauth/(?:authorize|access_token)(?:\\?|$)"] = {
                        target: api,
                    };
                },
                transform(code, id) {
                    if (id === component) {
                        return `${code}\ndocument.documentElement.dataset.formRevision = "${revision}";`;
                    }
                    if (id === style) {
                        return `${code}\n:root { --test-revision: ${revision}; }`;
                    }
                },
            },
        ],
    });
    await server.listen();
}

export async function refresh(source: "react" | "css") {
    const client = server.environments.client;
    const module = client.moduleGraph.getModuleById(source === "react" ? component : style);
    assert.ok(module);
    revision++;
    await client.reloadModule(module);
    return String(revision);
}
