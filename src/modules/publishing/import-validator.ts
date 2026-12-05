import { ManifestSchema } from "./manifest";

export type ManifestImportError = {
    path: string;
    message: string;
};

const MAX_CHANGELOG_LENGTH = 100 * 1024;
const UNSAFE_HTML_PATTERN = /<\s*script\b|javascript\s*:|on[a-z]+\s*=/i;

/**
 * Lightweight RFC 8259 JSON lexer/parser to detect duplicate keys at any object nesting level,
 * because JavaScript's `JSON.parse` silently keeps the last duplicate key.
 */
export function findDuplicateJsonKeys(raw: string): ManifestImportError[] {
    const errors: ManifestImportError[] = [];
    let index = 0;
    const len = raw.length;

    function skipWs(): void {
        while (index < len) {
            const ch = raw.charCodeAt(index);
            if (ch === 32 || ch === 9 || ch === 10 || ch === 13) {
                index += 1;
            } else {
                break;
            }
        }
    }

    function parseString(): string {
        // Assumes raw[index] === '"'
        index += 1;
        let out = "";
        while (index < len) {
            const ch = raw[index]!;
            if (ch === "\"") {
                index += 1;
                return out;
            }
            if (ch === "\\") {
                index += 1;
                if (index >= len) {
                    throw new SyntaxError("Unterminated escape");
                }
                const esc = raw[index]!;
                if (esc === "u") {
                    const hex = raw.slice(index + 1, index + 5);
                    if (!/^[0-9a-fA-F]{4}$/.test(hex)) {
                        throw new SyntaxError("Invalid unicode escape");
                    }
                    out += String.fromCharCode(parseInt(hex, 16));
                    index += 5;
                } else {
                    const map: Record<string, string> = {
                        "\"": "\"",
                        "\\": "\\",
                        "/": "/",
                        b: "\b",
                        f: "\f",
                        n: "\n",
                        r: "\r",
                        t: "\t",
                    };
                    if (!(
                        esc in map
                    )) {
                        throw new SyntaxError("Invalid escape");
                    }
                    out += map[esc]!;
                    index += 1;
                }
            } else {
                out += ch;
                index += 1;
            }
        }
        throw new SyntaxError("Unterminated string");
    }

    function parseValue(path: string): void {
        skipWs();
        if (index >= len) {
            throw new SyntaxError("Unexpected end of JSON");
        }
        const ch = raw[index]!;
        if (ch === "{") {
            parseObject(path);
        } else if (ch === "[") {
            parseArray(path);
        } else if (ch === "\"") {
            parseString();
        } else if (ch === "t" && raw.startsWith("true", index)) {
            index += 4;
        } else if (ch === "f" && raw.startsWith("false", index)) {
            index += 5;
        } else if (ch === "n" && raw.startsWith("null", index)) {
            index += 4;
        } else {
            // Number
            const start = index;
            while (index < len && /[-0-9eE+.]/.test(raw[index]!)) {
                index += 1;
            }
            if (index === start) {
                throw new SyntaxError(`Unexpected token at ${index}`);
            }
        }
    }

    function parseObject(path: string): void {
        index += 1; // '{'
        skipWs();
        if (raw[index] === "}") {
            index += 1;
            return;
        }
        const seen = new Set<string>();
        while (index < len) {
            skipWs();
            if (raw[index] !== "\"") {
                throw new SyntaxError("Expected string key");
            }
            const key = parseString();
            const childPath = path
                ? `${path}.${key}`
                : key;
            if (seen.has(key)) {
                errors.push({ path: childPath, message: `检测到重复 JSON 键：${key}` });
            } else {
                seen.add(key);
            }
            skipWs();
            if (raw[index] !== ":") {
                throw new SyntaxError("Expected ':'");
            }
            index += 1;
            parseValue(childPath);
            skipWs();
            if (raw[index] === ",") {
                index += 1;
                continue;
            }
            if (raw[index] === "}") {
                index += 1;
                return;
            }
            throw new SyntaxError("Expected ',' or '}'");
        }
        throw new SyntaxError("Unterminated object");
    }

    function parseArray(path: string): void {
        index += 1; // '['
        skipWs();
        if (raw[index] === "]") {
            index += 1;
            return;
        }
        let itemIdx = 0;
        while (index < len) {
            parseValue(`${path}[${itemIdx}]`);
            itemIdx += 1;
            skipWs();
            if (raw[index] === ",") {
                index += 1;
                continue;
            }
            if (raw[index] === "]") {
                index += 1;
                return;
            }
            throw new SyntaxError("Expected ',' or ']'");
        }
        throw new SyntaxError("Unterminated array");
    }

    parseValue("");
    return errors;
}

function isSafeHttpsUrl(value: string): boolean {
    try {
        const parsed = new URL(value);
        return parsed.protocol === "https:";
    } catch {
        return false;
    }
}

export function validateImportedManifest(raw: string): ManifestImportError[] {
    const errors: ManifestImportError[] = [];

    if (raw.includes("\u0000") || raw.includes("\uFFFD")) {
        errors.push({ path: "", message: "清单包含非法字符或损坏的 UTF-8 编码" });
        return errors;
    }

    let parsed: unknown;
    try {
        parsed = JSON.parse(raw);
    } catch {
        errors.push({ path: "", message: "不是合法 JSON" });
        return errors;
    }

    try {
        errors.push(...findDuplicateJsonKeys(raw));
    } catch {
        // JSON.parse already succeeded, fallback safely
    }

    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        errors.push({ path: "", message: "清单根节点必须是 JSON 对象" });
        return errors;
    }

    const doc = parsed as Record<string, unknown>;

    // Validate v3 manifest format strictly when schemaVersion === 3
    if (doc.schemaVersion === 3) {
        const v3 = ManifestSchema.safeParse(doc);
        if (!v3.success) {
            for (const issue of v3.error.issues) {
                errors.push({
                    path: issue.path.join("."),
                    message: issue.message,
                });
            }
        }
        return errors;
    }

    // Legacy / v2 manifest import validation
    if (!Array.isArray(doc.assets)) {
        errors.push({ path: "assets", message: "assets 必须是数组" });
        return errors;
    }

    const fileNames = new Set<string>();
    for (let i = 0; i < doc.assets.length; i += 1) {
        const asset = doc.assets[i] as Record<string, unknown> | null;
        if (!asset || typeof asset !== "object") {
            errors.push({ path: `assets[${i}]`, message: "产物条目必须是对象" });
            continue;
        }
        const fileName =
            typeof asset.file_name === "string"
                ? asset.file_name
                : typeof asset.fileName === "string"
                    ? asset.fileName
                    : null;
        if (fileName) {
            if (fileNames.has(fileName)) {
                errors.push({
                    path: `assets[${i}].file_name`,
                    message: `存在重复的 file_name：${fileName}`,
                });
            }
            fileNames.add(fileName);
        }

        const downloads = asset.downloads;
        if (Array.isArray(downloads)) {
            const seenUrls = new Set<string>();
            for (let j = 0; j < downloads.length; j += 1) {
                const entry = downloads[j];
                const url =
                    typeof entry === "string"
                        ? entry
                        : entry && typeof entry === "object" && typeof (
                            entry as { url?: unknown }
                        ).url === "string"
                            ? (
                                entry as { url: string }
                            ).url
                            : null;
                if (!url) {
                    continue;
                }
                if (!isSafeHttpsUrl(url)) {
                    errors.push({
                        path: `assets[${i}].downloads[${j}]`,
                        message: "下载地址必须使用 https://",
                    });
                }
                if (seenUrls.has(url)) {
                    errors.push({
                        path: `assets[${i}].downloads[${j}]`,
                        message: `存在重复的下载地址：${url}`,
                    });
                }
                seenUrls.add(url);
            }
        }
    }

    const schemaVersion =
        typeof doc.schema_version === "number"
            ? doc.schema_version
            : typeof doc.schemaVersion === "number"
                ? doc.schemaVersion
                : 1;
    if (schemaVersion >= 2 && doc.patch_meta !== undefined) {
        if (!doc.patch_meta || typeof doc.patch_meta !== "object"
            || Array.isArray(doc.patch_meta)) {
            errors.push({ path: "patch_meta", message: "patch_meta 必须是对象" });
        } else {
            for (const key of Object.keys(doc.patch_meta as Record<string, unknown>)) {
                if (fileNames.size > 0 && !fileNames.has(key)) {
                    errors.push({
                        path: `patch_meta.${key}`,
                        message: `patch_meta 引用了不存在的产物：${key}`,
                    });
                }
            }
        }
    }

    const changelog =
        typeof doc.changelog === "string"
            ? doc.changelog
            : typeof doc.notes === "string"
                ? doc.notes
                : null;
    if (changelog !== null) {
        if (Buffer.byteLength(changelog, "utf8") > MAX_CHANGELOG_LENGTH) {
            errors.push({ path: "changelog", message: "changelog 不能超过 100 KiB" });
        }
        if (UNSAFE_HTML_PATTERN.test(changelog)) {
            errors.push({ path: "changelog", message: "changelog 包含不安全的脚本或 HTML 属性" });
        }
    }

    return errors;
}
