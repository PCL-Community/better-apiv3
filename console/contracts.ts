import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import openapiTS, { astToString, COMMENT_HEADER } from "openapi-typescript";
import { format, resolveConfig } from "prettier";
import ts from "typescript";

const args = process.argv.slice(2);
if (args.length > 1 || (args.length === 1 && args[0] !== "--check")) {
    throw new Error("Usage: bun contracts.ts [--check]");
}

const schema = new URL("../openapi/admin.json", import.meta.url);
const filepath = fileURLToPath(new URL("./src/api/generated/api.d.ts", import.meta.url));
const options = { ...(await resolveConfig(filepath)), filepath };

const types = await openapiTS(schema, { defaultNonNullable: false });
const generated = await format(COMMENT_HEADER + astToString(types), options);

function printDeclarations(text: string) {
    // Prettier preserves optional blank lines between declarations.
    const source = ts.createSourceFile(filepath, text, ts.ScriptTarget.Latest);
    return ts.createPrinter().printFile(source);
}

if (args[0] === "--check") {
    const current = await format(await readFile(filepath, "utf8"), options);

    if (printDeclarations(current) !== printDeclarations(generated)) {
        throw new Error(
            "Regenerate console/src/api/generated/api.d.ts with bun run openapi:export",
        );
    }
} else {
    await writeFile(filepath, generated);
}
