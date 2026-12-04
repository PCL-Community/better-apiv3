import { buildAdminDocument, buildPublicDocument } from "@/server/openapi";
import { readFile } from "node:fs/promises";
import { isDeepStrictEqual } from "node:util";

async function readJson(path: string): Promise<unknown> {
    return JSON.parse(await readFile(path, "utf8")) as unknown;
}

function firstDifference(left: unknown, right: unknown, path = "$"): string | null {
    if (Object.is(left, right)) {
        return null;
    }

    if (typeof left !== typeof right) {
        return `${path}: type ${typeof left} vs ${typeof right}`;
    }

    if (left === null || right === null) {
        return `${path}: ${JSON.stringify(left)} vs ${JSON.stringify(right)}`;
    }

    if (Array.isArray(left) || Array.isArray(right)) {
        if (!Array.isArray(left) || !Array.isArray(right)) {
            return `${path}: array vs non-array`;
        }
        if (left.length !== right.length) {
            return `${path}: length ${left.length} vs ${right.length}`;
        }
        for (let index = 0; index < left.length; index += 1) {
            const difference = firstDifference(left[index], right[index], `${path}[${index}]`);
            if (difference) {
                return difference;
            }
        }
        return null;
    }

    if (typeof left === "object" && typeof right === "object") {
        const leftObject = left as Record<string, unknown>;
        const rightObject = right as Record<string, unknown>;

        for (const key of Object.keys(leftObject)) {
            if (!(
                key in rightObject
            )) {
                return `${path}.${key}: missing in committed file`;
            }
            const difference = firstDifference(leftObject[key], rightObject[key], `${path}.${key}`);
            if (difference) {
                return difference;
            }
        }

        for (const key of Object.keys(rightObject)) {
            if (!(
                key in leftObject
            )) {
                return `${path}.${key}: unexpected in committed file`;
            }
        }
        return null;
    }

    return `${path}: ${JSON.stringify(left)} vs ${JSON.stringify(right)}`;
}

async function checkDocument(label: string, generated: unknown, path: string): Promise<boolean> {
    let committed: unknown;
    try {
        committed = await readJson(path);
    } catch (error) {
        console.error(`${path} cannot be read as JSON:`, error);
        return false;
    }

    // Match what `openapi:export` writes: JSON.stringify drops undefined
    // properties that exist on the in-memory document. Then compare parsed
    // JSON, not raw bytes. Whitespace, indentation, trailing newlines and
    // object key order must not make this check fail.
    const normalizedGenerated = JSON.parse(JSON.stringify(generated)) as unknown;
    if (isDeepStrictEqual(normalizedGenerated, committed)) {
        console.log(`${label}: up to date`);
        return true;
    }

    const difference = firstDifference(normalizedGenerated, committed);
    console.error(`${label}: ${path} is out of date.`);
    if (difference) {
        console.error(`First difference: ${difference}`);
    }
    console.error("Run `bun run openapi:export` and commit the result.");
    return false;
}

async function main(): Promise<void> {
    const results = await Promise.all([
        checkDocument("public", buildPublicDocument(), "openapi/public.json"),
        checkDocument("admin", buildAdminDocument(), "openapi/admin.json"),
    ]);

    if (results.some((result) => !result)) {
        process.exitCode = 1;
    }
}

main().catch((error) => {
    console.error(error);
    process.exit(1);
});
