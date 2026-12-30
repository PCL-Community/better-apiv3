import { closeDatabase } from "@/infrastructure/db";
import { closeRedis } from "@/infrastructure/redis";
import { issueEnrollment } from "@/modules/security/service";
import { parseArgs } from "node:util";

async function main() {
    const { values } = parseArgs({
        options: { "github-id": { type: "string" }, recover: { type: "boolean" } },
        strict: true,
    });
    const id = values["github-id"];
    if (!id || !/^\d+$/.test(id)) {
        throw new Error("Usage: bun run security:enroll --github-id <id> [--recover]");
    }
    if (!process.stdout.isTTY) {
        throw new Error("Run in an interactive terminal to display the one-time code.");
    }
    const code = await issueEnrollment(id, values.recover ?? false);
    console.log(
        "GitHub ID %s. Open Account security and add a passkey within 10 minutes.\nSetup code: %s",
        id,
        code,
    );
}
main()
    .catch((error) => {
        console.error(
            error instanceof Error && !error.cause
                ? error.message
                : "Could not prepare passkey enrollment.",
        );
        process.exitCode = 1;
    })
    .finally(async () => {
        await closeDatabase();
        await closeRedis();
    });
