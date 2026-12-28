import { getDb } from "@/infrastructure/db";
import { releaseNotes, releases } from "@/infrastructure/db/schema";
import { parseBuildSpec } from "@/modules/automation/profile";
import { createPublicApp } from "@/server/public-app";
import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import { createOrganization, createProject, truncateAll } from "../helpers/db";

describe("release builds and public visibility", () => {
    const app = createPublicApp();
    beforeEach(truncateAll);
    it("keeps unactivated notes private and exposes service readiness", async () => {
        const org = { id: randomUUID(), slug: "release", name: "Release" };
        await createOrganization(org);
        const project = await createProject({
            id: randomUUID(),
            organizationId: org.id,
            slug: "client",
        });
        const [row] = await getDb()
            .insert(releases)
            .values({
                organizationId: org.id,
                projectId: project.id,
                version: "1.0.1",
                versionCode: 12,
                state: "processing",
            })
            .returning();
        await getDb()
            .insert(releaseNotes)
            .values({ releaseId: row!.id, locale: "zh-CN", notesMarkdown: "draft" });
        const response = await app.request(`/v3/release/client/releases/${row!.id}/notes`);
        expect(response.status).toBe(404);
        const ready = await app.request("/v3/ready");
        expect(ready.status).toBe(200);
        expect(await ready.json()).toMatchObject({ status: "ready", checks: { postgres: "ok" } });
        const deployment = await app.request("/v3/ready?scope=deployment");
        const { checks } = (await deployment.json()) as { checks: Record<string, string> };
        expect(deployment.status).toBe(
            Object.values(checks).every((value) => value === "ok") ? 200 : 503,
        );
    });
    it("distinguishes repository packages from in-app update targets", () => {
        const yaml = Buffer.from(/* language=YAML */ `version: 1
build:
  workflow: release.yml
  versionFile: meta.json
  basePointer: /base
  codePointer: /code
platforms:
  linux:
    architectures: [ arm64, x64 ]
    packages: [ tar-gz, rpm, deb ]
    direct: tar-gz`);
        expect(parseBuildSpec(yaml)).toMatchObject({
            repositories: ["apt", "rpm"],
            targets: [
                { arch: "arm64", packageFormat: "tar-gz" },
                { arch: "x64", packageFormat: "tar-gz" },
            ],
        });
        expect(() =>
            parseBuildSpec(Buffer.from(yaml.toString().replace("arm64, x64", "universal"))),
        ).toThrow(/universal/);
        expect(() =>
            parseBuildSpec(Buffer.from(yaml.toString().replace("direct: tar-gz", "direct: deb"))),
        ).toThrow();
    });
});
