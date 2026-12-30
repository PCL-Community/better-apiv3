import * as runtime from "@/infrastructure/config";
import {
    closeDatabase,
    enableWebDatabaseIsolation,
    getPool,
    inDatabaseScope,
} from "@/infrastructure/db";
import { afterAll, expect, it, vi } from "vitest";

import { createTestAdminApp, jsonHeaders, makeSession } from "../helpers/app";
import { addMember, createOrganization, createUser, truncateAll } from "../helpers/db";

afterAll(async () => {
    await closeDatabase();
    vi.restoreAllMocks();
});

it("commits a member suspension while public and ordinary connections are busy", async () => {
    const config = runtime.getConfig();
    vi.spyOn(runtime, "getConfig").mockReturnValue({
        ...config,
        database: { ...config.database, poolSize: 3 },
    });
    enableWebDatabaseIsolation();
    await truncateAll();
    const organizationId = crypto.randomUUID();
    await createOrganization({ id: organizationId, name: "Test", slug: "capacity" });
    for (const role of ["owner", "maintainer"] as const) {
        await createUser({ id: role, name: role, email: `${role}@example.test` });
        await addMember({ organizationId, userId: role, role });
    }
    const ordinary = await getPool().connect();
    const read = await inDatabaseScope("public", () => getPool().connect());
    try {
        const app = createTestAdminApp(makeSession({ userId: "owner" }));
        const result = await app.request(
            `/api/v3/organizations/${organizationId}/members/maintainer`,
            { method: "PATCH", headers: jsonHeaders, body: JSON.stringify({ disabled: true }) },
        );
        expect(result.status).toBe(200);
        expect(await result.json()).toMatchObject({ effectiveRole: null });
    } finally {
        ordinary.release();
        read.release();
    }
    const app = createTestAdminApp(makeSession({ userId: "maintainer" }));
    expect((await app.request(`/api/v3/organizations/${organizationId}`)).status).toBe(404);
});
