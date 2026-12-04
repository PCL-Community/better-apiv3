import type { ZodType } from "zod";

export function encodeCursor(value: Record<string, unknown>): string {
    return Buffer.from(JSON.stringify(value), "utf8").toString("base64url");
}

export function decodeCursor<T>(cursor: string, schema: ZodType<T>): T | null {
    try {
        const parsed = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")) as unknown;
        const result = schema.safeParse(parsed);
        return result.success
            ? result.data
            : null;
    } catch {
        return null;
    }
}
