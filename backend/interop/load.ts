import type { Release, Manifest } from "./fixtures.ts";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { Client } from "pg";

const sha = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
const payload = <T>(obj: { payload: string }): T =>
    JSON.parse(Buffer.from(obj.payload, "base64").toString("utf8"));

type ChannelHead = Pick<Release, "projectId" | "channelId" | "releaseId"> & {
    epoch: number;
    sequence: number;
    policyVersion: number;
    operation: string;
    index: { sha256: string };
};

async function open() {
    const address = process.env.APIV3_TEST_DATABASE_URL;
    assert(address, "Set APIV3_TEST_DATABASE_URL");

    const url = new URL(address);
    assert(["postgresql:", "postgres:"].includes(url.protocol));
    assert(
        url.hostname === "127.0.0.1"
            && url.pathname === "/apiv3_test"
            && url.port
            && !url.search
            && !url.hash,
        "Use an isolated apiv3_test on 127.0.0.1 with an explicit port",
    );

    const db = new Client({ connectionString: address, connectionTimeoutMillis: 3000 });
    await db.connect();

    return db;
}

async function dataset(dir: string) {
    const read = (key: string) => readFile(join(dir, `${key}.json`));

    const index = await read("index");
    const release: Release = JSON.parse(index.toString("utf8"));
    const manifest: Manifest = JSON.parse((await read("manifest")).toString("utf8"));
    assert.equal(release.project, "app");
    assert.equal(release.channel, "stable");
    assert.equal(sha(index), manifest.hash);

    const delegations = [await read("delegation")];

    if (!manifest.content) {
        delegations.push(await read("rotated"));
    }

    assert.equal(sha(delegations[0]), manifest.delegation);

    return { index, release, delegations, read, manifest };
}

async function load(dir: string, replica?: string) {
    const data = await dataset(dir);
    const { index, release, delegations, read, manifest } = data;
    assert.equal(manifest.org, manifest.content ? "sample-content" : "sample");

    const { orgId, projectId, channelId, releaseId } = release;

    const db = await open();

    try {
        await db.query("BEGIN");
        await db.query("INSERT INTO organizations(id,slug) VALUES ($1,$2)", [orgId, manifest.org]);
        await db.query("INSERT INTO projects(id,organization_id,slug) VALUES ($1,$2,'app')", [
            projectId,
            orgId,
        ]);
        await db.query("INSERT INTO channels(id,project_id,slug) VALUES ($1,$2,'stable')", [
            channelId,
            projectId,
        ]);
        await db.query(
            "INSERT INTO release_indexes(project_id,channel_id,release_id,body,published_at) VALUES ($1,$2,$3,$4,now())",
            [projectId, channelId, releaseId, index],
        );

        for (const [i, bundle] of delegations.entries()) {
            const { revision, expiresAt } = payload<{ revision: number; expiresAt: string }>(
                JSON.parse(bundle.toString("utf8")).delegation,
            );
            assert.equal(manifest.content ? 2 : i + 1, revision);

            await db.query(
                "INSERT INTO delegations(project_id,revision,bundle,expires_at) VALUES ($1,$2,$3,$4)",
                [projectId, revision, bundle, expiresAt],
            );
        }

        for (const key of manifest.content ? ["head"] : ["head", "renewed", "paused", "expired"]) {
            const bytes = await read(key);
            const h = payload<ChannelHead>(JSON.parse(bytes.toString("utf8")));
            assert.equal(h.projectId, projectId);
            assert.equal(h.channelId, channelId);
            assert.equal(h.releaseId, releaseId);
            assert.equal(h.index.sha256, sha(index));

            await db.query(
                `INSERT INTO signed_heads(project_id,channel_id,epoch,sequence,policy_version,action,
                                  release_id,index_digest,envelope) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
                [
                    projectId,
                    channelId,
                    h.epoch,
                    h.sequence,
                    h.policyVersion,
                    h.operation,
                    releaseId,
                    h.index.sha256,
                    bytes,
                ],
            );
        }

        await db.query(
            "INSERT INTO active_heads(channel_id,project_id,epoch,sequence,delegation_digest) VALUES ($1,$2,1,1,$3)",
            [channelId, projectId, sha(delegations[0])],
        );

        if (manifest.content) {
            const { loadContent } = await import("./load-content.ts");
            await loadContent(db, dir, release);
        }

        await db.query("COMMIT");

        if (replica && !manifest.content) {
            await checkHeads(db, data, replica);
        }
    } finally {
        await db.end();
    }
}

async function checkHeads(
    db: Client,
    { release, delegations, index, manifest, read }: Awaited<ReturnType<typeof dataset>>,
    replica: string,
) {
    const origins = [manifest.origin, replica];

    for (const origin of origins) {
        assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
    }

    const select = async (sequence: number, revision: number) => {
        const result = await db.query(
            `UPDATE active_heads a SET sequence=$1,delegation_digest=$2
            FROM signed_heads h
            WHERE a.channel_id=$3 AND a.project_id=$4 AND a.epoch=1
              AND h.channel_id=a.channel_id AND h.epoch=1 AND h.sequence=$1
              AND h.index_digest=$5 AND h.release_id=$6`,
            [
                sequence,
                sha(delegations[revision - 1]),
                release.channelId,
                release.projectId,
                sha(index),
                release.releaseId,
            ],
        );

        assert.equal(result.rowCount, 1);
    };

    let etag: string | null = null;

    try {
        for (const [key, sequence, revision] of [
            ["head", 1, 1],
            ["head", 1, 2],
            ["renewed", 2, 2],
            ["paused", 3, 2],
            ["expired", 4, 2],
        ] as const) {
            await select(sequence, revision);
            const headers: Record<string, string> = etag ? { "If-None-Match": etag } : {};
            const path = "/v3/sample/app/channels/stable/head";
            const response = await fetch(origins[0] + path, { headers });

            if (key === "expired") {
                assert.equal(response.status, 503);
                assert.equal((await response.json()).code, "HEAD_EXPIRED");
                continue;
            }

            assert.equal(response.status, 200);
            assert.deepEqual(Buffer.from(await response.arrayBuffer()), await read(key));
            etag = response.headers.get("etag");
            assert.ok(etag);

            const cached = await fetch(origins[1] + path, { headers: { "If-None-Match": etag } });
            assert.equal(cached.status, 304);
            assert.equal(cached.headers.get("x-apiv3-delegation"), sha(delegations[revision - 1]));
        }
    } finally {
        await select(1, 1);
    }
}

await load(process.argv[2], process.argv[3]);
