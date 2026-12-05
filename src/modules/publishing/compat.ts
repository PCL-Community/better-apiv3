import { type Manifest, ManifestSchema } from "./manifest";

export type LegacyManifest = {
    assets: Array<{
        file_name: string;
        version: { channel: string; name: string; code: number };
        upd_time: string;
        downloads: string[];
        patches: string[];
        sha256: string;
        size: number;
    }>;
};

export function projectLegacyManifest(manifest: Manifest): LegacyManifest {
    return {
        assets: manifest.assets.map((asset) => (
            {
                file_name: asset.file_name,
                version: asset.version,
                upd_time: asset.upd_time,
                downloads: asset.downloads,
                patches: asset.patches,
                sha256: asset.sha256,
                size: asset.size,
            }
        )),
    };
}

export function parseManifestBytes(bytes: Uint8Array): Manifest {
    const parsed = ManifestSchema.safeParse(JSON.parse(new TextDecoder().decode(bytes)));
    if (!parsed.success) {
        throw new Error(
            parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join(
                "; "),
        );
    }
    return parsed.data;
}
