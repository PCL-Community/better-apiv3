import type { Client } from "pg";
import type { Content, Release } from "./fixtures.ts";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

export async function loadContent(db: Client, dir: string, release: Release) {
    const { projectId, channelId, releaseId, version, versionCode } = release;
    const { notes, announcements, service, observation, feedTitle, feeds }: Content = JSON.parse(
        await readFile(join(dir, "content.json"), "utf8"),
    );

    await db.query(
        "UPDATE projects SET default_locale='zh-CN', locales=ARRAY['zh-CN','en-US','fr-CA'] WHERE id=$1",
        [projectId],
    );
    await db.query(
        "INSERT INTO release_descriptions(id,project_id,version,version_code,published_at) VALUES ($1,$2,$3,$4,now())",
        [releaseId, projectId, version, versionCode],
    );

    for (const note of notes) {
        await db.query("INSERT INTO release_notes(release_id,locale,markdown) VALUES ($1,$2,$3)", [
            releaseId,
            note.locale,
            note.notesMarkdown,
        ]);
    }

    for (const item of announcements) {
        await db.query(
            `INSERT INTO announcements(id,project_id,state,pinned,published_at,scope_channels,scope_platforms,scope_packages)
                          VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
            [
                item.id,
                projectId,
                item.state,
                item.pinned,
                item.publishedAt,
                item.scopeChannels,
                item.scopePlatforms,
                item.scopePackages,
            ],
        );

        for (const t of item.translations) {
            await db.query(
                `INSERT INTO announcement_translations(announcement_id,locale,title,body_markdown,actions,reviewed_at)
                            VALUES ($1,$2,$3,$4,$5,$6)`,
                [
                    item.id,
                    t.locale,
                    t.title,
                    t.bodyMarkdown,
                    JSON.stringify(t.actions),
                    t.reviewedAt,
                ],
            );
        }
    }

    await db.query(
        "INSERT INTO lobby_services(id,project_id,slug,name,critical,stale_after_seconds) VALUES ($1,$2,$3,$4,$5,$6)",
        [
            service.id,
            projectId,
            service.slug,
            service.name,
            service.critical,
            service.staleAfterSeconds,
        ],
    );
    await db.query(
        "INSERT INTO lobby_observations(service_id,observed_at,status,reason) VALUES ($1,$2,$3,$4)",
        [service.id, observation.observedAt, observation.status, observation.reason],
    );

    await db.query("INSERT INTO sparkle_feeds(project_id,enabled,title) VALUES ($1,true,$2)", [
        projectId,
        feedTitle,
    ]);

    for (const feed of feeds) {
        assert(["arm64", "x64"].includes(feed.arch));

        const xml = await readFile(join(dir, `${feed.arch}.xml`));
        assert.equal(createHash("sha256").update(xml).digest("hex"), feed.digest);

        const signature = (scheme: "ml-dsa-87" | "rsa-4096") => {
            const entry = feed.signatures.find((s) => s.scheme === scheme);
            assert.ok(entry);
            return Buffer.from(entry.signatureBase64, "base64");
        };

        await db.query(
            `INSERT INTO sparkle_publications(project_id,channel_id,release_id,arch,package_format,revision,kind,xml,mldsa,rsa,expires_at,verified_at,published_at,is_current)
                VALUES($1,$2,$3,$4,'macos-app',1,'release',$5,$6,$7,$8,now(),now(),true)`,
            [
                projectId,
                channelId,
                releaseId,
                feed.arch,
                xml,
                signature("ml-dsa-87"),
                signature("rsa-4096"),
                feed.expiresAt,
            ],
        );
    }
}
