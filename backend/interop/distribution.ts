import { execFileSync } from "node:child_process";
import { chmod, copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

const env = process.env;

const run = (cmd: string, args: string[], cwd: string) =>
    execFileSync(cmd, args, {
        cwd,
        stdio: ["ignore", "pipe", "pipe"],
        env: { ...env, HOME: process.cwd() },
    });

type Package = { name: string; arch: string; version: string } & (
    | { repository: "apt" | "rpm"; sparkleVersion?: never }
    | { sparkleVersion: string; repository?: never }
);

export async function packageFixture({
    name,
    arch,
    version: release,
    repository,
    sparkleVersion,
}: Package) {
    const target = resolve(name);
    const work = resolve("packages", arch);
    const version = release
        .replace("-nightly.", `+nightly.${env.APIV3_TEST_RUN}.`)
        .replace("-", "~");

    if (sparkleVersion) {
        const contents = `${work}/Desktop.app/Contents`;

        for (const name of ["MacOS", "_CodeSignature", "Frameworks/Sparkle.framework/Versions/B"]) {
            await mkdir(`${contents}/${name}`, { recursive: true });
        }

        await writeFile(
            `${contents}/Info.plist`,
            [
                '<?xml version="1.0" encoding="UTF-8"?>',
                '<plist version="1.0"><dict>',
                ...Object.entries({
                    CFBundleIdentifier: "org.example.desktop",
                    CFBundleExecutable: "Desktop",
                    CFBundleVersion: sparkleVersion,
                    CFBundleShortVersionString: release.split("-")[0],
                    SUPublicEDKey: env.APIV3_ARCHIVE_KEY,
                }).map(([k, v]) => `<key>${k}</key><string>${v}</string>`),
                "</dict></plist>",
            ].join("\n"),
        );

        const binary = Buffer.alloc(64);
        binary.writeUInt32LE(0xfeedfacf);
        binary.writeUInt32LE(arch === "arm64" ? 0x0100000c : 0x01000007, 4);

        await writeFile(`${contents}/MacOS/Desktop`, binary);
        await writeFile(`${contents}/_CodeSignature/CodeResources`, "fixture");
        await writeFile(`${contents}/Frameworks/Sparkle.framework/Versions/B/Sparkle`, "fixture");

        run("zip", ["-qr", target, "Desktop.app"], work);
    } else if (repository === "apt") {
        await mkdir(`${work}/deb/DEBIAN`, { recursive: true });
        await mkdir(`${work}/deb/usr/share/sample-desktop`, { recursive: true });
        await writeFile(
            `${work}/deb/usr/share/sample-desktop/version`,
            `${version}
`,
        );

        await writeFile(
            `${work}/deb/DEBIAN/control`,
            [
                "Package: sample-desktop",
                `Version: ${version}-1`,
                "Architecture: " + (arch === "x64" ? "amd64" : "arm64"),
                "Maintainer: Test <test@example.invalid>",
                "Description: Synthetic package",
                "",
            ].join("\n"),
        );

        for (const directory of ["DEBIAN", "usr", "usr/share", "usr/share/sample-desktop"]) {
            await chmod(`${work}/deb/${directory}`, 0o755);
        }

        await chmod(`${work}/deb/DEBIAN/control`, 0o644);
        await chmod(`${work}/deb/usr/share/sample-desktop/version`, 0o644);
        run("dpkg-deb", ["--root-owner-group", "--build", "deb", target], work);
    } else if (repository === "rpm") {
        await mkdir(work, { recursive: true });
        const native = arch === "x64" ? "x86_64" : "aarch64";

        await writeFile(
            `${work}/sample.spec`,
            [
                "Name: sample-desktop",
                `Version: ${version}`,
                "Release: 1",
                "Summary: Synthetic package",
                "License: MIT",
                "AutoReqProv: no",
                "",
                "%description",
                "Synthetic package",
                "",
                "%install",
                "mkdir -p %{buildroot}/usr/share/sample-desktop",
                "echo '%{version}' > %{buildroot}/usr/share/sample-desktop/version",
                "",
                "%files",
                "%attr(0644, root, root) /usr/share/sample-desktop/version",
                "",
            ].join("\n"),
        );

        run(
            "rpmbuild",
            ["--define", `_topdir ${work}`, "--target", native, "-bb", "sample.spec"],
            work,
        );

        await copyFile(`${work}/RPMS/${native}/sample-desktop-${version}-1.${native}.rpm`, target);
    } else {
        throw new Error(`Unsupported package: ${name}`);
    }

    return readFile(target);
}
