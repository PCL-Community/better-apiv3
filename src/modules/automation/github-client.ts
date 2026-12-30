import { getEnv } from "@/infrastructure/config";
import { operationSignal } from "@/infrastructure/http/admission";
import { DependencyGuard } from "@/infrastructure/http/dependency";
import { SignJWT } from "jose";
import { createPrivateKey } from "node:crypto";
import { readFile } from "node:fs/promises";
import { z } from "zod";
import { GitHubError, invalidCredentials } from "./github-errors";

const remoteReads = new DependencyGuard(24);
const identity = z.strictObject({
    appId: z.int().positive(),
    slug: z.string().regex(/^[a-z0-9][a-z0-9-]{0,99}$/),
    privateKeyFile: z.string().startsWith("/"),
});
const credentials = z
    .strictObject({ build: identity, release: identity.optional() })
    .refine(
        ({ build, release }) =>
            !release
            || (release.appId !== build.appId
                && release.slug !== build.slug
                && release.privateKeyFile !== build.privateKeyFile),
    );
export type AppIdentity = z.infer<typeof identity>;

export function headers(token: string) {
    return {
        authorization: `Bearer ${token}`,
        accept: "application/vnd.github+json",
        "x-github-api-version": "2026-03-10",
        "user-agent": "apiv3-release-worker",
    };
}

export async function githubRequest(
    token: string,
    path: string,
    method = "GET",
    body?: unknown,
    signal?: AbortSignal,
): Promise<unknown> {
    const timeout = operationSignal(25_000);
    const run = async () => {
        const r = await fetch(`https://api.github.com${path}`, {
            method,
            headers: { ...headers(token), "content-type": "application/json" },
            redirect: "error",
            body: body === undefined ? undefined : JSON.stringify(body),
            signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        });
        if (!r.ok) {
            await r.body?.cancel();
            throw new GitHubError(r.status);
        }
        return r.status === 204 ? null : r.json();
    };
    return method === "GET"
        ? remoteReads.run(run, (error) =>
              error instanceof GitHubError ? error.status >= 500 : !timeout.aborted,
          )
        : run();
}

export async function readApps() {
    const path = getEnv().AUTOMATION_GITHUB_APPS_FILE;
    if (!path) {
        return null;
    }
    try {
        return credentials.parse(JSON.parse(await readFile(path, "utf8")));
    } catch {
        throw invalidCredentials();
    }
}

export async function appJwt(app: AppIdentity) {
    try {
        const key = createPrivateKey(await readFile(app.privateKeyFile));
        const now = Math.floor(Date.now() / 1000);
        return await new SignJWT({})
            .setProtectedHeader({ alg: "RS256" })
            .setIssuedAt(now - 60)
            .setExpirationTime(now + 480)
            .setIssuer(String(app.appId))
            .sign(key);
    } catch {
        throw invalidCredentials();
    }
}
