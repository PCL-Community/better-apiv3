import { execFile } from "node:child_process";
import { isAbsolute } from "node:path";
import { z } from "zod";

const sparkleResponse = z.strictObject({
    signatures: z
        .array(
            z.strictObject({
                keyId: z.string().regex(/^[0-9a-f]{64}$/),
                scheme: z.enum(["ml-dsa-87", "rsa-4096"]),
                signature: z.base64().max(16384),
            }),
        )
        .length(2),
});

const repoResponse = z.union([
    z.strictObject({ inRelease: z.string().min(1), releaseGpg: z.string().min(1) }),
    z.strictObject({ ascSignature: z.string().min(1) }),
]);

type SignRequest = {
    projectId: string;
    channelId: string;
    planId: string;
    publicationId: string;
    sha256: string;
    bytes: Uint8Array;
};

async function sign(
    request: SignRequest
        & (
            | { destination: "apt" | "rpm"; fingerprints: string[] }
            | { destination: "sparkle"; required: { keyId: string; scheme: string }[] }
        ),
) {
    const executable = process.env.APIV3_DISTRIBUTION_SIGNER;
    if (!executable || !isAbsolute(executable)) {
        throw new Error("需要配置 APIV3_DISTRIBUTION_SIGNER 的绝对路径");
    }
    if (request.bytes.length > 2 * 1024 * 1024) {
        throw new Error("分发索引超过签名大小限制");
    }
    const requestBody = JSON.stringify({
        ...request,
        bytes: Buffer.from(request.bytes).toString("base64"),
    });
    return new Promise<unknown>((resolve, reject) => {
        const child = execFile(
            executable,
            [],
            {
                timeout: 60000,
                killSignal: "SIGKILL",
                env: {
                    NODE_ENV: process.env.NODE_ENV,
                    PATH: "/usr/local/bin:/usr/bin:/bin",
                    LANG: "C",
                },
                encoding: "utf8",
                maxBuffer: 4 * 1024 * 1024,
            },
            (error, stdout) => {
                if (error) {
                    reject(new Error(`${request.destination} 签名服务未完成签名`));
                    return;
                }
                try {
                    resolve(JSON.parse(stdout));
                } catch {
                    reject(new Error("签名服务返回了无效的响应"));
                }
            },
        );
        child.stdin?.on("error", () => reject(new Error("无法发送签名请求")));
        child.stdin?.end(requestBody);
    });
}

export async function signRepoEntry(
    request: SignRequest & {
        destination: "apt" | "rpm";
        fingerprints: string[];
    },
) {
    return repoResponse.parse(await sign(request));
}

export async function signAppcast(
    request: SignRequest & {
        destination: "sparkle";
        required: { keyId: string; scheme: string }[];
    },
) {
    return sparkleResponse.parse(await sign(request)).signatures;
}
