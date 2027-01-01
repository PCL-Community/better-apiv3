import type { components, operations } from "@/api";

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
