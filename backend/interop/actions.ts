import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { packageFixture } from "./distribution.ts";

const { API_TEST_ORIGIN: origin, WORKFLOW_INPUTS } = process.env;
assert.ok(origin && WORKFLOW_INPUTS);
assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);

type WorkflowInputs = {
    plan_id: string;
    plan_sha256: string;
    channel: string;
    version: string;
    build_spec: string;
};

type BuildSpec = {
    targets: Array<{ platform: string; arch: string; packageFormat: string }>;
    github: boolean;
    repositories: Array<"rpm" | "apt">;
    sparkle: boolean;
    macBuildNumber: number;
};

type Artifact = {
    name: string;
    target?: BuildSpec["targets"][number] & { format: string };
    installerFor?: string;
    publish?: boolean;
    arch?: string;
    repository?: "apt" | "rpm";
};

const { plan_id, plan_sha256, channel, version, build_spec }: WorkflowInputs =
    JSON.parse(WORKFLOW_INPUTS);
const { targets, github, repositories, sparkle, macBuildNumber }: BuildSpec =
    JSON.parse(build_spec);
const sha = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

async function send(path: string, audience: string, fields: object, body: Buffer<ArrayBuffer>) {
    const metadata = Buffer.from(
        JSON.stringify({ ...fields, bytes: body.length, sha256: sha(body) }),
    );
    const oidc = new URL("/oidc", origin);
    oidc.searchParams.set("audience", `${audience}:${sha(metadata)}`);

    for (let attempt = 0; ; attempt++) {
        const { value } = await (await fetch(oidc)).json();
        const response = await fetch(origin + path, {
            method: path === "/sign-package" ? "POST" : "PUT",
            headers: {
                authorization: `Bearer ${value}`,
                "content-type": "application/octet-stream",
                "x-artifact-metadata": metadata.toString("base64url"),
            },
            body,
        });

        if (response.status === 503 && attempt < 10) {
            assert.equal((await response.json()).code, "RUN_RECOVERY_PENDING");
            await delay(100);
            continue;
        }

        if (!response.ok) {
            throw new Error(`${path} returned ${response.status}: ${await response.text()}`);
        }

        return Buffer.from(await response.arrayBuffer());
    }
}

function sign(
    kind: "rpm" | "sparkle",
    arch: string,
    body: Buffer<ArrayBuffer>,
    sparkleVersion?: string,
) {
    return send(
        "/sign-package",
        "apiv3:package:v1",
        { kind, arch, channel, version, sparkleVersion, plan: plan_id, approval: plan_sha256 },
        body,
    );
}

function upload(file: Artifact, body: Buffer<ArrayBuffer>) {
    return send(
        `/api/v3/automation/plans/${plan_id}/files`,
        `apiv3:v1:${plan_id}:${plan_sha256}`,
        { publish: github, ...file },
        body,
    );
}

const published = new Map<string, string>();

async function artifact(file: Artifact, body: Buffer<ArrayBuffer>) {
    await upload(file, body);

    if (github) {
        published.set(file.name, sha(body));
    }
}

for (const target of targets) {
    const { platform, arch, packageFormat } = target;
    const base = `desktop-${platform}-${arch}`;
    const gzip = packageFormat === "tar-gz";
    const name = `${base}${gzip ? ".tar.gz" : ".zip"}`;
    const file = { name, target: { ...target, format: gzip ? "tar_gz" : "zip" } };
    let body;

    if (sparkle && platform === "macos") {
        const sparkleVersion = String(macBuildNumber);
        body = await packageFixture({ name, arch, version, sparkleVersion });
        const signature = await sign("sparkle", arch, body, sparkleVersion);
        Object.assign(file, {
            arch,
            sparkle: true,
            sparkleVersion,
            sparkleSignature: signature.toString("base64"),
        });

        await artifact(
            { name: `${base}.dmg`, installerFor: name, publish: true },
            Buffer.from(`Installer for ${name}`),
        );
    } else {
        body = Buffer.concat([Buffer.from(gzip ? [31, 139] : [80, 75, 3, 4]), Buffer.from(base)]);
    }

    await artifact(file, body);

    if (target === targets[0]) {
        await upload(file, body);
    }

    if (platform === "linux") {
        for (const repository of repositories) {
            const name = `${base}${repository === "apt" ? ".deb" : ".rpm"}`;
            const bytes = await packageFixture({ name, arch, version, repository });
            const data = repository === "rpm" ? await sign("rpm", arch, bytes) : bytes;
            await artifact({ name, arch, repository }, data);
        }
    }
}

if (github) {
    const sums = Array.from(published, ([name, hash]) => `${hash}  ${name}\n`).join("");
    await artifact({ name: "SHA256SUMS" }, Buffer.from(sums));
    await artifact({ name: "SHA256SUMS.launcher" }, Buffer.from(sums));

    for (const [name, digest] of published) {
        await upload({ name: `${name}.sigstore.json` }, Buffer.from(JSON.stringify({ digest })));
    }
}
