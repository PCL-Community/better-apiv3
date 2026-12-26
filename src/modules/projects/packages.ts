import type { Arch, Platform } from "@/infrastructure/db/schema/enums";

export const packagePresets: Record<Platform, readonly [string, ...string[]]> = {
    windows: ["portable"],
    linux: ["tar-gz", "deb", "rpm"],
    macos: ["macos-app", "macos-dmg"],
};

export function isRepoPackage(format: string): boolean {
    return format === "deb" || format === "rpm";
}

export function supportsPackageRepo(platform: Platform, arch: Arch): boolean {
    return platform === "linux" && (
        arch === "x64" || arch === "arm64"
    );
}
