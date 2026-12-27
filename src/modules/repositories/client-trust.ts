import { getDb } from "@/infrastructure/db";
import { signingKeys } from "@/infrastructure/db/schema";
import { and, eq } from "drizzle-orm";
import { createHash } from "node:crypto";
import { getPublicRepoKeyring } from "./public-service";
import { requireActiveRepoOpenPgpKeys } from "./service";

export async function repositoryTrust(
    org: string, project: string, projectId: string, format: "apt" | "rpm",
) {
    const keys = await requireActiveRepoOpenPgpKeys(projectId, format);
    const keyring = await getPublicRepoKeyring({
        org,
        project,
        format,
        encoding: format === "apt"
            ? "binary"
            : "armor",
    });
    const packageKeys = format === "rpm"
        ? await getDb().select({ fingerprint: signingKeys.fingerprint })
            .from(signingKeys).where(and(
                eq(signingKeys.projectId, projectId),
                eq(signingKeys.usage, "rpm_package"),
                eq(signingKeys.state, "active"),
            ))
        : [];
    return {
        keySha256: createHash("sha256").update(keyring.bytes).digest("hex"),
        fingerprints: keys.map(k => k.fingerprint.toUpperCase()).sort(),
        packageFingerprints: packageKeys.map(k => k.fingerprint.toUpperCase()).sort(),
    };
}
