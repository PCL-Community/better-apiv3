import {closeSync, lstatSync, openSync} from "node:fs";
import {dirname} from "node:path";
import {DatabaseSync} from "node:sqlite";
import {HOUR} from "./config.mjs";
import {HEAD, json, requireThat, SCOPE, sha256, timestamp} from "./protocol.mjs";
import {checkTime} from "./validate.mjs";

function identity(config) {
    return JSON.stringify([...SCOPE.map((field) => config.scope[field]), config.key.algorithm]);
}

function secure(path, directory) {
    const info = lstatSync(path);
    requireThat(
        (
            directory
                ? info.isDirectory()
                : info.isFile()
        ) &&
        info.uid === process.geteuid() &&
        !(
        info.mode && 0o077
        ),
        "unsafe signing state permissions",
    );
}

export function initializeLedger(config) {
    secure(dirname(config.stateFile), true);
    closeSync(openSync(config.stateFile, "wx", 0o600));
    const db = new DatabaseSync(config.stateFile);
    try {
        db.exec(
            "CREATE TABLE signer(identity TEXT PRIMARY KEY) STRICT;"
            +
            "CREATE TABLE records("
            +
            "epoch INTEGER, sequence INTEGER, policy INTEGER NOT NULL, pin TEXT NOT NULL,"
            +
            "digest TEXT NOT NULL, release TEXT NOT NULL, kind TEXT NOT NULL, approval TEXT NOT NULL,"
            +
            "idx TEXT NOT NULL, version INTEGER NOT NULL, revision TEXT NOT NULL, created INTEGER NOT NULL,"
            +
            "issued INTEGER NOT NULL, expires INTEGER NOT NULL, run INTEGER NOT NULL, attempt INTEGER NOT NULL,"
            +
            "payload BLOB NOT NULL, signature TEXT, sent INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(epoch, sequence)) STRICT;"
            +
            "CREATE UNIQUE INDEX publication ON records(release) WHERE kind = 'publish';"
            +
            "CREATE INDEX builds ON records(revision);",
        );
        db.prepare("INSERT INTO signer VALUES (?)").run(identity(config));
    } finally {
        db.close();
    }
}

function transaction(db, body) {
    db.exec("BEGIN IMMEDIATE");
    try {
        const result = body();
        db.exec("COMMIT");
        return result;
    } catch (error) {
        db.exec("ROLLBACK");
        throw error;
    }
}

export class Ledger {
    constructor(config) {
        secure(dirname(config.stateFile), true);
        secure(config.stateFile, false);
        this.config = config;
        this.db = new DatabaseSync(config.stateFile);
        this.db.exec("PRAGMA synchronous=FULL; PRAGMA busy_timeout=5000");
        requireThat(
            this.db.prepare("SELECT identity FROM signer").get()?.identity === identity(config),
            "incorrect signing state for device",
        );
    }

    latest() {
        return this.db.prepare("SELECT * FROM records ORDER BY epoch DESC, sequence DESC LIMIT 1")
            .get();
    }

    check(job, now) {
        const {config, db} = this;
        const {head, approval} = job;
        checkTime(job, config, now);
        const last = this.latest();
        if (last) {
            requireThat(
                head.epoch >= last.epoch &&
                (
                    head.epoch > last.epoch ||
                    head.policyVersion > last.policy ||
                    (
                        head.policyVersion === last.policy && config.pin === last.pin
                    )
                ),
                "policy rollback or changed pins",
            );
            if (head.epoch === last.epoch) {
                requireThat(head.sequence >= last.sequence, "sequence rollback");
                if (head.sequence === last.sequence) {
                    requireThat(
                        last.digest === job.digest &&
                        last.run === job.runId &&
                        last.attempt === job.runAttempt,
                        "sequence already used for different content",
                    );
                    const previous = this.db
                        .prepare(
                            "SELECT revision FROM records WHERE epoch < ? OR " +
                            "(epoch = ? AND sequence < ?) ORDER BY epoch DESC, sequence DESC LIMIT 1",
                        )
                        .get(head.epoch, head.epoch, head.sequence);
                    return {retry: last, previousCommit: previous?.revision};
                }
            }
            requireThat(timestamp(head.issuedAt) >= last.issued, "issuance rollback");
        }
        const published = db
            .prepare(
                "SELECT * FROM records WHERE kind != 'prepare' ORDER BY epoch DESC, sequence DESC LIMIT 1",
            )
            .get();
        if (job.preparation) {
            const prepared = db
                .prepare("SELECT * FROM records WHERE epoch=? AND sequence=? AND kind='prepare'")
                .get(head.epoch, job.preparation.sequence);
            requireThat(
                prepared?.signature &&
                prepared.pin === config.pin &&
                prepared.release === job.id &&
                prepared.idx === head.index.sha256 &&
                prepared.approval === head.authorizationSha256 &&
                prepared.run === job.runId &&
                prepared.attempt === job.runAttempt &&
                prepared.expires > now &&
                (
                    !published ||
                    published.sequence < prepared.sequence ||
                    (
                        published.kind !== "publish" &&
                        !db
                            .prepare(
                                "SELECT 1 FROM records WHERE kind='publish' AND epoch=? AND sequence>?",
                            )
                            .get(head.epoch, prepared.sequence)
                    )
                ),
                "stale or mismatched publication preparation",
            );
        }
        if (head.operation === "renew" || head.operation === "pause") {
            const last = published;
            requireThat(
                last?.sent &&
                last.signature &&
                last.epoch === head.epoch &&
                last.policy === head.policyVersion &&
                last.release === job.id &&
                last.idx === head.index.sha256 &&
                last.approval === head.authorizationSha256 &&
                last.run === job.runId &&
                last.attempt === job.runAttempt &&
                last.expires > now &&
                (
                    head.operation === "pause" ||
                    (
                        last.kind !== "pause" && last.expires - now <= config.renewHours * HOUR
                    )
                ) &&
                last.expires < timestamp(head.expiresAt),
                "renewal requires the latest acknowledged publication in its renewal window",
            );
        } else {
            requireThat(
                (
                    config.schedule || !published || approval.versionCode > published.version
                ) &&
                !db.prepare("SELECT 1 FROM records WHERE release = ? AND kind = 'publish'")
                    .get(job.id),
                "repeated or older publication",
            );
            if (config.schedule && !job.preparation) {
                const prev = db
                    .prepare(
                        "SELECT created FROM records WHERE kind = 'publish' " +
                        "ORDER BY epoch DESC, sequence DESC LIMIT 1",
                    )
                    .get();
                requireThat(
                    !db
                        .prepare("SELECT 1 FROM records WHERE revision = ? AND kind='publish'")
                        .get(approval.commit) &&
                    (
                        !prev || now - prev.created >= config.minIntervalHours * HOUR
                    ),
                    "duplicate or too frequent scheduled build",
                );
            }
        }
        return {previousCommit: published?.revision};
    }

    reserve(job, snapshot, now) {
        const {db, config} = this;
        const {head, approval} = job;
        transaction(db, () => {
            const current = this.check(job, now);
            if (current.retry) {
                return;
            }
            requireThat(
                current.previousCommit === snapshot.previousCommit,
                "state changed while checking build",
            );
            db.prepare(
                "INSERT INTO records(epoch, sequence, policy, pin, digest, release, kind, approval, idx,"
                +
                " version, revision, created, issued, expires, run, attempt, payload) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
            ).run(
                head.epoch,
                head.sequence,
                head.policyVersion,
                config.pin,
                job.digest,
                job.id,
                head.operation,
                head.authorizationSha256,
                head.index.sha256,
                approval.versionCode,
                approval.commit,
                now,
                timestamp(head.issuedAt),
                timestamp(head.expiresAt),
                job.runId,
                job.runAttempt,
                job.bytes,
            );
        });
    }

    pending(now) {
        const last = this.latest();
        if (
            !last?.signature ||
            last.sent ||
            last.expires <= now ||
            last.expires > this.config.validUntil ||
            last.pin !== this.config.pin ||
            last.epoch !== this.config.scope.epoch ||
            last.policy !== this.config.scope.policyVersion
        ) {
            return;
        }
        requireThat(sha256(last.payload) === last.digest, "damaged pending signature");
        const head = json(last.payload);
        return {
            head,
            id: head.releaseId,
            bytes: last.payload,
            digest: last.digest,
            sig: last.signature,
        };
    }

    sign(job, signWithDevice, now) {
        const {db, config} = this;
        return transaction(db, () => {
            checkTime(job, config, now);
            const record = this.latest();
            requireThat(
                record?.digest === job.digest && record.pin === config.pin,
                "missing or stale reservation",
            );
            if (record.signature) {
                return {keyid: config.keyid, sig: record.signature};
            }
            const result = signWithDevice(config.device, config.key, HEAD, job.bytes);
            db.prepare("UPDATE records SET signature = ? WHERE epoch = ? AND sequence = ?").run(
                result.sig,
                record.epoch,
                record.sequence,
            );
            return result;
        });
    }

    acknowledge(job) {
        this.db
            .prepare(
                "UPDATE records SET sent = 1 WHERE epoch = ? AND sequence = ? AND digest = ? " +
                "AND signature IS NOT NULL",
            )
            .run(job.head.epoch, job.head.sequence, job.digest);
    }
}
