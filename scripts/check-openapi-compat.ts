import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";

type JsonObject = Record<string, unknown>;

type OpenApiDocument = {
    paths?: Record<string, Record<string, JsonObject>>;
    components?: {
        schemas?: Record<string, JsonObject>;
    };
};

const HTTP_METHODS = new Set(["get", "post", "put", "patch", "delete", "head", "options"]);

function resolveSchema(
    schema: JsonObject | undefined,
    doc: OpenApiDocument,
    visited = new Set<string>(),
): JsonObject | undefined {
    if (!schema) {
        return undefined;
    }
    const ref = schema.$ref;
    if (typeof ref === "string" && ref.startsWith("#/components/schemas/")) {
        const name = ref.slice("#/components/schemas/".length);
        if (visited.has(name)) {
            return schema;
        }
        visited.add(name);
        return resolveSchema(doc.components?.schemas?.[name], doc, visited);
    }
    return schema;
}

function getJsonContentSchema(
    container: JsonObject | undefined,
    doc: OpenApiDocument,
): JsonObject | undefined {
    const content = container?.content as Record<string, JsonObject> | undefined;
    const jsonMedia = content?.["application/json"];
    return resolveSchema(jsonMedia?.schema as JsonObject | undefined, doc);
}

function normalizeTypes(schema: JsonObject): Set<string> {
    const types = new Set<string>();
    if (typeof schema.type === "string") {
        types.add(schema.type);
    } else if (Array.isArray(schema.type)) {
        for (const item of schema.type) {
            if (typeof item === "string") {
                types.add(item);
            }
        }
    }
    if (schema.nullable === true) {
        types.add("null");
    }
    return types;
}

function formatTypeSet(types: Set<string>): string {
    return Array.from(types).sort().join("|");
}

function getUnionBranches(schema: JsonObject): JsonObject[] | null {
    if (Array.isArray(schema.anyOf)) {
        return schema.anyOf as JsonObject[];
    }
    if (Array.isArray(schema.oneOf)) {
        return schema.oneOf as JsonObject[];
    }
    return null;
}

function compareResponseSchema(
    baseSchemaRaw: JsonObject | undefined,
    nextSchemaRaw: JsonObject | undefined,
    baseDoc: OpenApiDocument,
    nextDoc: OpenApiDocument,
    location: string,
    breaking: string[],
    depth = 0,
): void {
    if (depth > 8 || !baseSchemaRaw) {
        return;
    }
    const baseSchema = resolveSchema(baseSchemaRaw, baseDoc);
    const nextSchema = resolveSchema(nextSchemaRaw, nextDoc);
    if (!baseSchema) {
        return;
    }
    if (!nextSchema) {
        breaking.push(`${location}: response schema removed`);
        return;
    }

    const baseTypes = normalizeTypes(baseSchema);
    const nextTypes = normalizeTypes(nextSchema);
    if (baseTypes.size > 0 && nextTypes.size > 0) {
        const removedTypes = Array.from(baseTypes).filter((t) => !nextTypes.has(t));
        const addedTypes = Array.from(nextTypes).filter((t) => !baseTypes.has(t));
        if (removedTypes.length > 0 || addedTypes.length > 0) {
            breaking.push(
                `${location}: response type changed from "${formatTypeSet(baseTypes)}" to "${formatTypeSet(
                    nextTypes)}"`,
            );
            return;
        }
    }

    if (Array.isArray(baseSchema.enum)) {
        if (!Array.isArray(nextSchema.enum)) {
            breaking.push(`${location}: response enum constraint removed`);
        } else {
            const baseEnum = new Set(baseSchema.enum.map((value) => JSON.stringify(value)));
            for (const value of nextSchema.enum) {
                if (!baseEnum.has(JSON.stringify(value))) {
                    breaking.push(
                        `${location}: new response enum value ${JSON.stringify(value)} added`,
                    );
                }
            }
        }
    }

    const baseUnion = getUnionBranches(baseSchema);
    const nextUnion = getUnionBranches(nextSchema);
    if (baseUnion && nextUnion) {
        if (nextUnion.length !== baseUnion.length) {
            breaking.push(
                `${location}: response union branch count changed from ${baseUnion.length} to ${nextUnion.length}`,
            );
        } else {
            for (let i = 0; i < baseUnion.length; i += 1) {
                compareResponseSchema(
                    baseUnion[i],
                    nextUnion[i],
                    baseDoc,
                    nextDoc,
                    `${location}[union:${i}]`,
                    breaking,
                    depth + 1,
                );
            }
        }
    } else if (baseUnion && !nextUnion) {
        breaking.push(`${location}: response union schema replaced with non-union schema`);
    }

    if (
        baseTypes.has("object") &&
        baseSchema.properties &&
        typeof baseSchema.properties === "object"
    ) {
        const baseProps = baseSchema.properties as Record<string, JsonObject>;
        const nextProps = (
            nextSchema.properties ?? {}
        ) as Record<string, JsonObject>;
        const baseRequired = new Set(
            Array.isArray(baseSchema.required)
                ? (
                    baseSchema.required as string[]
                )
                : [],
        );
        for (const [propName, propSchema] of Object.entries(baseProps)) {
            if (!(
                propName in nextProps
            )) {
                if (baseRequired.has(propName)) {
                    breaking.push(`${location}.${propName}: required response field removed`);
                }
                continue;
            }
            compareResponseSchema(
                propSchema,
                nextProps[propName],
                baseDoc,
                nextDoc,
                `${location}.${propName}`,
                breaking,
                depth + 1,
            );
        }
    }
    if (baseTypes.has("array") && baseSchema.items) {
        compareResponseSchema(
            baseSchema.items as JsonObject,
            nextSchema.items as JsonObject | undefined,
            baseDoc,
            nextDoc,
            `${location}[]`,
            breaking,
            depth + 1,
        );
    }
}

function compareRequestSchema(
    baseSchemaRaw: JsonObject | undefined,
    nextSchemaRaw: JsonObject | undefined,
    baseDoc: OpenApiDocument,
    nextDoc: OpenApiDocument,
    location: string,
    breaking: string[],
    depth = 0,
): void {
    if (depth > 8) {
        return;
    }
    const baseSchema = resolveSchema(baseSchemaRaw, baseDoc);
    const nextSchema = resolveSchema(nextSchemaRaw, nextDoc);
    if (!nextSchema) {
        return;
    }

    if (baseSchema) {
        const baseTypes = normalizeTypes(baseSchema);
        const nextTypes = normalizeTypes(nextSchema);
        if (baseTypes.size > 0 && nextTypes.size > 0) {
            const removedTypes = Array.from(baseTypes).filter((t) => !nextTypes.has(t));
            if (removedTypes.length > 0) {
                breaking.push(
                    `${location}: request type narrowed from "${formatTypeSet(baseTypes)}" to "${formatTypeSet(
                        nextTypes)}"`,
                );
                return;
            }
        }

        if (Array.isArray(baseSchema.enum) && Array.isArray(nextSchema.enum)) {
            const nextEnum = new Set(nextSchema.enum.map((value) => JSON.stringify(value)));
            for (const value of baseSchema.enum) {
                if (!nextEnum.has(JSON.stringify(value))) {
                    breaking.push(
                        `${location}: request enum value ${JSON.stringify(value)} removed`,
                    );
                }
            }
        } else if (!Array.isArray(baseSchema.enum) && Array.isArray(nextSchema.enum)) {
            breaking.push(`${location}: request schema narrowed to enum`);
        }

        const baseUnion = getUnionBranches(baseSchema);
        const nextUnion = getUnionBranches(nextSchema);
        if (baseUnion && nextUnion && nextUnion.length < baseUnion.length) {
            breaking.push(
                `${location}: request union branches narrowed from ${baseUnion.length} to ${nextUnion.length}`,
            );
        }
    }

    const nextTypes = normalizeTypes(nextSchema);
    if (nextTypes.has("object")) {
        const baseRequired = new Set(
            Array.isArray(baseSchema?.required)
                ? (
                    baseSchema.required as string[]
                )
                : [],
        );
        const nextRequired = Array.isArray(nextSchema.required)
            ? (
                nextSchema.required as string[]
            )
            : [];
        for (const field of nextRequired) {
            if (!baseRequired.has(field)) {
                breaking.push(`${location}.${field}: new required request field added`);
            }
        }

        const baseProps = (
            baseSchema?.properties ?? {}
        ) as Record<string, JsonObject>;
        const nextProps = (
            nextSchema.properties ?? {}
        ) as Record<string, JsonObject>;
        for (const [propName, baseProp] of Object.entries(baseProps)) {
            if (propName in nextProps) {
                compareRequestSchema(
                    baseProp,
                    nextProps[propName],
                    baseDoc,
                    nextDoc,
                    `${location}.${propName}`,
                    breaking,
                    depth + 1,
                );
            }
        }
    }

    if (nextTypes.has("array") && baseSchema?.items && nextSchema.items) {
        compareRequestSchema(
            baseSchema.items as JsonObject,
            nextSchema.items as JsonObject,
            baseDoc,
            nextDoc,
            `${location}[]`,
            breaking,
            depth + 1,
        );
    }
}

export function diffPublicOpenApi(baseDoc: OpenApiDocument, nextDoc: OpenApiDocument): string[] {
    const breaking: string[] = [];
    const basePaths = baseDoc.paths ?? {};
    const nextPaths = nextDoc.paths ?? {};

    for (const [pathKey, baseItem] of Object.entries(basePaths)) {
        const nextItem = nextPaths[pathKey];
        if (!nextItem) {
            breaking.push(`Path removed: ${pathKey}`);
            continue;
        }
        for (const [method, baseOp] of Object.entries(baseItem)) {
            if (!HTTP_METHODS.has(method.toLowerCase())) {
                continue;
            }
            const nextOp = nextItem[method];
            if (!nextOp) {
                breaking.push(`Operation removed: ${method.toUpperCase()} ${pathKey}`);
                continue;
            }

            // Check newly added required parameters
            const baseParams = new Map<string, JsonObject>();
            for (const param of
            (
                baseOp.parameters as JsonObject[] | undefined
            ) ?? []) {
                baseParams.set(`${String(param.in)}:${String(param.name)}`, param);
            }
            for (const param of
            (
                nextOp.parameters as JsonObject[] | undefined
            ) ?? []) {
                const key = `${String(param.in)}:${String(param.name)}`;
                const prev = baseParams.get(key);
                if (param.required === true && (
                    !prev || prev.required !== true
                )) {
                    breaking.push(
                        `${method.toUpperCase()} ${pathKey}: newly required parameter ${key}`,
                    );
                }
            }

            // Check request body for newly required fields
            const baseReqBody = baseOp.requestBody as JsonObject | undefined;
            const nextReqBody = nextOp.requestBody as JsonObject | undefined;
            if (nextReqBody?.required === true && baseReqBody?.required !== true) {
                breaking.push(`${method.toUpperCase()} ${pathKey}: requestBody became required`);
            }
            compareRequestSchema(
                getJsonContentSchema(baseReqBody, baseDoc),
                getJsonContentSchema(nextReqBody, nextDoc),
                baseDoc,
                nextDoc,
                `${method.toUpperCase()} ${pathKey} requestBody`,
                breaking,
            );

            // Check 2xx responses
            const baseResponses = (
                baseOp.responses ?? {}
            ) as Record<string, JsonObject>;
            const nextResponses = (
                nextOp.responses ?? {}
            ) as Record<string, JsonObject>;
            for (const [statusCode, baseResp] of Object.entries(baseResponses)) {
                if (!statusCode.startsWith("2")) {
                    continue;
                }
                const nextResp = nextResponses[statusCode];
                if (!nextResp) {
                    breaking.push(
                        `${method.toUpperCase()} ${pathKey}: ${statusCode} response removed`,
                    );
                    continue;
                }
                compareResponseSchema(
                    getJsonContentSchema(baseResp, baseDoc),
                    getJsonContentSchema(nextResp, nextDoc),
                    baseDoc,
                    nextDoc,
                    `${method.toUpperCase()} ${pathKey} ${statusCode}`,
                    breaking,
                );
            }
        }
    }

    return breaking;
}

function parseArgs(argv: string[]): {
    basePath?: string;
    gitRef?: string;
    currentPath: string;
    replacements: Map<string, string>;
    removedFields: Set<string>;
    strict: boolean;
} {
    let basePath: string | undefined;
    let gitRef: string | undefined;
    let currentPath = "openapi/public.json";
    const replacements = new Map<string, string>();
    const removedFields = new Set<string>();
    let strict = false;
    for (let i = 0; i < argv.length; i += 1) {
        const arg = argv[i];
        if (arg === "--base" && argv[i + 1]) {
            basePath = argv[i + 1];
            i += 1;
        } else if (arg === "--git-ref" && argv[i + 1]) {
            gitRef = argv[i + 1];
            i += 1;
        } else if (arg === "--current" && argv[i + 1]) {
            currentPath = argv[i + 1]!;
            i += 1;
        } else if (arg === "--replace-get") {
            const from = argv[++i];
            const to = argv[++i];
            if (!from?.startsWith("/") || !to?.startsWith("/") || replacements.has(from)) {
                throw new Error("--replace-get requires a distinct old GET path and its new path");
            }
            replacements.set(from, to);
        } else if (arg === "--remove-response-field") {
            const field = argv[++i];
            if (!field || !/^GET \/\S+ 2\d\d\.\S+$/.test(field)) {
                throw new Error(
                    "--remove-response-field requires a GET path, response code and field path");
            }
            removedFields.add(field);
        } else if (arg === "--strict") {
            strict = true;
        }
    }
    return { basePath, gitRef, currentPath, strict, replacements, removedFields };
}

async function loadBaseline(
    basePath: string | undefined,
    gitRef: string | undefined,
): Promise<OpenApiDocument | null> {
    if (basePath) {
        return JSON.parse(await readFile(basePath, "utf8")) as OpenApiDocument;
    }
    const ref = gitRef ?? "HEAD";
    try {
        const raw = execFileSync("git", ["show", `${ref}:openapi/public.json`], {
            encoding: "utf8",
            stdio: ["ignore", "pipe", "pipe"],
        });
        return JSON.parse(raw) as OpenApiDocument;
    } catch {
        return null;
    }
}

async function main(): Promise<void> {
    const args = parseArgs(process.argv.slice(2));
    const currentDoc = JSON.parse(await readFile(args.currentPath, "utf8")) as OpenApiDocument;
    const baseDoc = await loadBaseline(args.basePath, args.gitRef);
    if (!baseDoc) {
        if (args.strict) {
            console.error("Could not load baseline openapi/public.json for compatibility check.");
            process.exit(1);
        }
        console.log("No baseline openapi/public.json found; skipping compatibility diff.");
        return;
    }
    for (const [from, to] of args.replacements) {
        const oldPath = baseDoc.paths?.[from];
        if (!oldPath || currentDoc.paths?.[from]) {
            continue;
        }
        if (Object.keys(oldPath).length !== 1 || !oldPath.get ||
            baseDoc.paths?.[to] || !currentDoc.paths?.[to]?.get) {
            throw new Error(`Expected a new GET ${to} replacing only GET ${from}`);
        }
        console.warn(`Declared breaking change: GET ${from} replaced by GET ${to}`);
        delete baseDoc.paths![from];
    }
    const breaking = diffPublicOpenApi(baseDoc, currentDoc).filter((change) => {
        const suffix = ": required response field removed";
        if (change.endsWith(suffix) && args.removedFields.has(change.slice(0, -suffix.length))) {
            console.warn(`Declared breaking change: ${change}`);
            return false;
        }
        return true;
    });
    if (breaking.length > 0) {
        console.error("Breaking changes detected in public OpenAPI contract:");
        for (const item of breaking) {
            console.error(`  - ${item}`);
        }
        process.exit(1);
    }
    console.log("Public OpenAPI check passed (no undeclared breaking changes).");
}

if (import.meta.url === `file://${process.argv[1]}`) {
    main().catch((error) => {
        console.error(error);
        process.exit(1);
    });
}
