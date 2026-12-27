import {https} from "./config.mjs";
import {exact, requireThat, SHA} from "./protocol.mjs";

function samePins(actual, expected) {
    return Array.isArray(actual) && Array.isArray(expected)
           && actual.every(k => typeof k === "string" && /^(?:[0-9A-F]{40}|[0-9A-F]{64})$/.test(k))
           && JSON.stringify(actual.toSorted()) === JSON.stringify(expected.toSorted());
}

export function checkPackage(target, file, approval, repository, pins) {
    const pin = pins?.[repository];
    const packages = target.repositoryPackages;
    requireThat(
        pin && Array.isArray(packages) && packages.length === approval.repositories.length,
        "missing trusted repository configuration",
    );
    const matches = packages.filter(p => p.repository === repository);
    requireThat(matches.length === 1, "missing package descriptor");
    const p = matches[0];
    exact(p, [
        "arch",
        "repository",
        "file",
        "sha256",
        "packageName",
        "packageVersion",
        "nativeArch",
        "baseUrl",
        "channel",
        "component",
        "repoId",
        "keySha256",
        "fingerprints",
        "packageFingerprints",
        "requirePackageSig",
    ]);
    const rpm = repository === "rpm";
    const nativeArch = rpm
        ? {x64: "x86_64", arm64: "aarch64"}
        : {x64: "amd64", arm64: "arm64"};
    requireThat(
        p.arch
        === target.arch
        && p.arch
        === file.arch
        && p.nativeArch
        === nativeArch[p.arch]
        && p.file
        === file.name
        && p.sha256
        === file.sha256
        && p.channel
        === approval.channel
        && typeof p.packageName
        === "string"
        && pin.packages?.includes(p.packageName)
        && typeof p.packageVersion
        === "string"
        && /^[A-Za-z0-9][A-Za-z0-9+~.:_-]{0,127}$/.test(p.packageVersion)
        && https(p.baseUrl)
        && p.baseUrl
        === pin.baseUrl
        && p.component
        === (
            pin.component ?? null
        )
        && p.repoId
        === (
            pin.repoId ?? null
        )
        && p.requirePackageSig
        === (
        rpm && (
            pin.requirePackageSig ?? true
        )
        )
        && typeof p.keySha256
        === "string"
        && SHA.test(p.keySha256)
        && p.keySha256
        === pin.keySha256
        && samePins(p.fingerprints, pin.fingerprints)
        && p.fingerprints.length
        > 0
        && samePins(p.packageFingerprints, pin.packageFingerprints ?? [])
        && (
            !p.requirePackageSig || p.packageFingerprints.length > 0
        ),
        "unauthorized repository package",
    );
}
