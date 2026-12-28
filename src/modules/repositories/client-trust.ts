import { getDb } from "@/infrastructure/db";
import { repoKeyrings } from "@/infrastructure/db/schema";
import { createHash } from "node:crypto";
import { activeRepoKeyring, keyringProjectId } from "./public-service";

export async function repositoryTrust(
    org: string,
    project: string,
    projectId: string,
    format: "apt" | "rpm",
) {
    if ((await keyringProjectId(org, project)) !== projectId) {
        throw new Error("软件源项目已变更");
    }
    const { rows, bytes } = await activeRepoKeyring(
        projectId,
        format,
        format === "apt" ? "binary" : "armor",
    );
    const keySha256 = createHash("sha256").update(bytes).digest("hex");
    await getDb()
        .insert(repoKeyrings)
        .values({
            projectId,
            format,
            sha256: keySha256,
            bytesBase64: Buffer.from(bytes).toString("base64"),
        })
        .onConflictDoNothing();
    const keys = rows.filter((k) => k.usage !== "rpm_package");
    const packageKeys = rows.filter((k) => k.usage === "rpm_package");
    return {
        keySha256,
        fingerprints: keys.map((k) => k.fingerprint.toUpperCase()).sort(),
        packageFingerprints: packageKeys.map((k) => k.fingerprint.toUpperCase()).sort(),
    };
}
