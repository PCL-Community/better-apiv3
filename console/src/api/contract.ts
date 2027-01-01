import type { components, operations } from "@/api/generated/api";

export type Schema = components["schemas"];

export type Payload<Operation extends keyof operations> = operations[Operation] extends {
    requestBody: { content: { "application/json": infer Body } };
}
    ? Body
    : never;

export type ResultOf<Operation extends keyof operations> =
    operations[Operation]["responses"] extends {
        200: { content: { "application/json": infer Data } };
    }
        ? Data
        : never;

export type QueryOf<Operation extends keyof operations> = NonNullable<
    operations[Operation]["parameters"]["query"]
>;

export function queryString(params: Record<string, string | number | boolean | undefined>) {
    const query = new URLSearchParams();
    for (const [name, value] of Object.entries(params)) {
        if (value !== undefined && value !== "") {
            query.set(name, String(value));
        }
    }
    return query.size ? `?${query}` : "";
}
