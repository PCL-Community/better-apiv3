import { execFileSync } from "node:child_process";
import { isAbsolute } from "node:path";
import { requireThat } from "./protocol.mjs";

const limits = { timeout: 10000, maxBuffer: 1024 * 1024, env: { PATH: "/usr/bin:/bin" } };

export function xpath(input, expression) {
    requireThat(!input.includes("<!ENTITY") && !input.includes("<![INCLUDE"), "invalid XML");
    return execFileSync("/usr/bin/xmllint", ["--nonet", "--xpath", expression, "-"], {
        ...limits,
        input,
        encoding: "utf8",
    }).trimEnd();
}

export async function verifySparkle(path, metadata, policy) {
    requireThat(
        isAbsolute(path)
            && /^(?:x64|arm64)$/.test(metadata.arch)
            && /^[1-9][0-9]*$/.test(metadata.sparkleVersion),
        "invalid Sparkle archive metadata",
    );
    const list = execFileSync("/usr/bin/unzip", ["-Z1", path], limits)
        .toString()
        .trimEnd()
        .split("\n");
    const files = list.filter((entry) => !entry.startsWith("__MACOSX/"));
    const root = files[0]?.split("/")[0];
    const contents = `${root}/Contents/`;
    requireThat(
        /^[^\\/?*\[\]]+\.app$/.test(root)
            && new Set(files).size === files.length
            && files.every(
                (name) =>
                    name.startsWith(`${root}/`)
                    && !name.includes("\\")
                    && !name.split("/").includes(".."),
            )
            && files.includes(`${contents}Info.plist`)
            && files.includes(`${contents}_CodeSignature/CodeResources`)
            && files.includes(`${contents}Frameworks/Sparkle.framework/Versions/B/Sparkle`),
        "unexpected application archive",
    );
    const read = (file, maxBuffer) =>
        execFileSync("/usr/bin/unzip", ["-p", path, contents + file], { ...limits, maxBuffer });
    const plist = read("Info.plist", 256 * 1024);
    const field = (name) =>
        xpath(
            plist,
            `string(/plist/dict/key[text()='${name}']/following-sibling::*[1][self::string])`,
        );
    const executable = field("CFBundleExecutable");
    requireThat(
        /^[a-zA-Z0-9_. -]+$/.test(executable)
            && field("CFBundleIdentifier") === policy.bundleId
            && field("CFBundleVersion") === String(metadata.sparkleVersion)
            && field("CFBundleShortVersionString") === metadata.version.split("-")[0]
            && field("SUPublicEDKey") === policy.publicKey,
        "unapproved application",
    );
    const binary = read(`MacOS/${executable}`, 16 * 1024 * 1024);
    requireThat(
        binary.readUInt32LE(0) === 0xfeedfacf
            && binary.readUInt32LE(4) === (metadata.arch === "arm64" ? 0x0100000c : 0x01000007),
        "unexpected application CPU",
    );
}
