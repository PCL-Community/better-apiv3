import { closeDatabase } from "@/infrastructure/db";

import { resetTestDatabase } from "../scripts/reset-test-db";

export default async function setup() {
    await resetTestDatabase();
}

export async function teardown() {
    await closeDatabase();
}
