import { loadLocalEnvironment } from "@/infrastructure/config/env";
import { loadConfig, readSettings } from "@/infrastructure/config/loader";
import { parseArgs } from "node:util";

function check() {
    const { values } = parseArgs({
        options: {
            config: { type: "string" },
            service: { type: "string" },
            "file-only": { type: "boolean" },
            help: { type: "boolean", short: "h" },
        },
    });
    if (values.help) {
        console.log(
            "Usage: bun run config:check [--config <path>] [--service web|worker] [--file-only]",
        );
        return;
    }
    const service = values.service;
    if (service !== undefined && service !== "web" && service !== "worker") {
        throw new Error("Expected --service web or --service worker");
    }
    if (values.config !== undefined && !values.config.trim()) {
        throw new Error("Expected a non-empty --config path");
    }
    if (values["file-only"]) {
        const { path } = readSettings(
            values.config ?? (process.env.APIV3_CONFIG_FILE?.trim() || "config.yaml"),
        );
        console.log(`Valid configuration file: ${path}`);
        return;
    }
    loadLocalEnvironment();
    const vars = {
        ...process.env,
        APIV3_CONFIG_FILE: values.config ?? process.env.APIV3_CONFIG_FILE,
    };
    const services = service ? ([service] as const) : (["web", "worker"] as const);
    for (const name of services) {
        const { path, config } = loadConfig(name, vars);
        const { poolSize, statementTimeout } = config.database;
        console.log(
            `${name}: ${path ?? "built-in defaults"} (database pool: ${poolSize}, statement timeout: ${statementTimeout}ms)`,
        );
    }
    console.log("Configuration valid. No connections opened.");
}

try {
    check();
} catch (error) {
    console.error(error instanceof Error ? error.message : "Configuration check failed");
    process.exitCode = 1;
}
