import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { LineCounter, parseDocument } from "yaml";
import type { z } from "zod";

import { environment } from "./env";
import { type Service, settingsSchema } from "./schema";

function validate<T>(source: string, schema: z.ZodType<T>, input: unknown) {
    const result = schema.safeParse(input);
    if (!result.success) {
        const problems = result.error.issues.flatMap((issue) => {
            if (issue.code === "unrecognized_keys") {
                return issue.keys.map(
                    (key) => [...issue.path, key].join(".") + ": Unknown setting",
                );
            }
            return [(issue.path.join(".") || "document") + ": " + issue.message];
        });
        throw new Error(`Invalid configuration in ${source}\n  ${problems.join("\n  ")}`);
    }
    return result.data;
}

export function readSettings(file?: string, cwd = process.cwd()) {
    const path = resolve(cwd, file || "config.yaml");
    let contents: string;
    try {
        contents = readFileSync(/* turbopackIgnore: true */ path, "utf8");
    } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (!file && code === "ENOENT") {
            return { path: undefined, settings: settingsSchema.parse({}) };
        }
        throw new Error(`Cannot read configuration file ${path} (${code})`, { cause: error });
    }
    const lineCounter = new LineCounter();
    const document = parseDocument(contents, {
        lineCounter,
        prettyErrors: false,
        uniqueKeys: true,
    });
    const problem = document.errors[0] ?? document.warnings[0];
    if (problem) {
        const { line, col } = lineCounter.linePos(problem.pos[0]);
        throw new Error(`Invalid YAML in ${path}:${line}:${col} (${problem.code})`);
    }
    let input: unknown;
    try {
        input = document.contents === null ? {} : document.toJS({ maxAliasCount: 0 });
    } catch (error) {
        throw new Error(`Cannot expand YAML in ${path}. Use direct values without aliases.`, {
            cause: error,
        });
    }
    return { path, settings: validate(path, settingsSchema, input) };
}

export function loadConfig(
    service: Service,
    variables: Record<string, string | undefined>,
    cwd = process.cwd(),
) {
    const { path, settings } = readSettings(variables.APIV3_CONFIG_FILE?.trim(), cwd);
    const env = validate("environment", environment, variables);
    const database = settings.database[service];
    if (service === "worker") {
        if (!env.REDIS_URL) {
            throw new Error("REDIS_URL is required for the worker");
        }
        if (env.AUTOMATION_GITHUB_APPS_FILE && database.poolSize < 2) {
            throw new Error(
                "database.worker.poolSize must be at least 2 when release automation is enabled",
            );
        }
    }
    return { path, service, env, config: { ...settings, database } };
}
