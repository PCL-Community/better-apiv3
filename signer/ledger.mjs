import { closeSync, lstatSync, openSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { HOUR } from "./config.mjs";
import { HEAD, json, requireThat, SCOPE, sha256, timestamp } from "./protocol.mjs";
import { checkTime } from "./validate.mjs";

function identity(config) {
    return JSON.stringify([...SCOPE.map((field) => config.scope[field]), config.key.algorithm]);
}

function secure(path, directory) {
    const info = lstatSync(path);
    requireThat(
        (directory ? info.isDirectory() : info.isFile())
            && info.uid === process.geteuid()
            && (info.mode & 0o077) === 0,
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
                + "CREATE TABLE records("
                + "epoch INTEGER, sequence INTEGER, policy INTEGER NOT NULL, pin TEXT NOT NULL,"
                + "digest TEXT NOT NULL, release TEXT NOT NULL, kind TEXT NOT NULL, approval TEXT NOT NULL,"
                + "idx TEXT NOT NULL, version INTEGER NOT NULL, revision TEXT NOT NULL, created INTEGER NOT NULL,"
                + "issued INTEGER NOT NULL, expires INTEGER NOT NULL, run INTEGER NOT NULL, attempt INTEGER NOT NULL,"
                + "payload BLOB NOT NULL, signature TEXT, sent INTEGER NOT NULL DEFAULT 0,"
                + "submitted INTEGER NOT NULL DEFAULT 0, activated INTEGER NOT NULL DEFAULT 0,"
                + "abandoned INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(sequence)) STRICT;"
                + "CREATE INDEX activations ON records(sequence) WHERE activated = 1;"
                + "CREATE INDEX policies ON records(epoch, policy, sequence);"
                + "CREATE UNIQUE INDEX publication ON records(release) WHERE kind = 'publish';"
                + "CREATE INDEX builds ON records(revision);",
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
        return this.db.prepare("SELECT * FROM records ORDER BY sequence DESC LIMIT 1").get();
    }

    observe({ head, current }) {
        if (!current) {
            return;
        }
        const active = this.db
            .prepare(
                "UPDATE records SET activated = 1, submitted = 1, sent = 1 "
                    + "WHERE epoch = ? AND sequence = ? AND policy = ? AND pin = ? "
                    + "AND digest = ? AND signature = ? AND kind != 'prepare' AND abandoned = 0 "
                    + "AND NOT EXISTS (SELECT 1 FROM records WHERE activated = 1 AND sequence > ?) "
                    + "RETURNING *",
            )
            .get(
                head.epoch,
                current.sequence,
                head.policyVersion,
                this.config.pin,
                current.digest,
                current.signature,
                current.sequence,
            );
        requireThat(active, "active head rollback or missing local signature");
        return active;
    }

    unconfirmed(job) {
        if (
            !this.config.schedule
            || job.preparation
            || job.approval.mode !== "scheduled"
            || !["prepare", "publish"].includes(job.head.operation)
        ) {
            return;
        }
        return this.db
            .prepare(
                "SELECT release AS id, digest, revision FROM records WHERE kind = 'publish' "
                    + "AND submitted = 1 AND sent = 0 AND activated = 0 AND abandoned = 0 "
                    + "AND revision = ? AND release <> ? AND sequence < ? ORDER BY sequence DESC LIMIT 1",
            )
            .get(job.approval.commit, job.id, job.head.sequence);
    }

    reconcile(job, receipt) {
        transaction(this.db, () => {
            const prior = this.unconfirmed(job);
            requireThat(
                prior
                    && receipt?.id === prior.id
                    && receipt.digest === prior.digest
                    && receipt.commit === prior.revision
                    && job.current?.digest !== prior.digest,
                "cannot confirm abandoned Nightly publication",
            );
            this.db.prepare("UPDATE records SET abandoned = 1 WHERE digest = ?").run(prior.digest);
        });
    }

    check(job, now) {
        const { config, db } = this;
        const { head, approval } = job;
        checkTime(job, config, now);
        const active = this.observe(job);
        const maintenance = head.operation === "renew" || head.operation === "pause";
        if (maintenance) {
            requireThat(
                active
                    && active.release === job.id
                    && active.idx === head.index.sha256
                    && active.approval === head.authorizationSha256
                    && active.run === job.runId
                    && active.attempt === job.runAttempt
                    && active.expires > now
                    && (head.operation === "pause"
                        || (active.kind !== "pause"
                            && active.expires - now <= config.renewHours * HOUR))
                    && active.expires < timestamp(head.expiresAt),
                "renewal requires the active dual-signed publication in its renewal window",
            );
        }
        const previousCommit = db
            .prepare(
                "SELECT revision FROM records WHERE kind = 'publish' AND submitted = 1 AND abandoned = 0 "
                    + "AND sequence < ? ORDER BY sequence DESC LIMIT 1",
            )
            .get(head.sequence)?.revision;
        const last = this.latest();
        if (last) {
            if (!maintenance) {
                const highest = db
                    .prepare(
                        "SELECT epoch, policy, pin FROM records ORDER BY epoch DESC, policy DESC, sequence DESC LIMIT 1",
                    )
                    .get();
                requireThat(
                    head.epoch >= highest.epoch
                        && head.policyVersion >= highest.policy
                        && (head.epoch > highest.epoch
                            || head.policyVersion > highest.policy
                            || config.pin === highest.pin),
                    "policy rollback or changed pins",
                );
            }
            requireThat(head.sequence >= last.sequence, "sequence rollback");
            if (head.sequence === last.sequence) {
                requireThat(
                    !last.abandoned
                        && last.digest === job.digest
                        && last.pin === config.pin
                        && last.run === job.runId
                        && last.attempt === job.runAttempt,
                    "sequence already used for different content",
                );
                return { retry: last, previousCommit };
            }
            requireThat(timestamp(head.issuedAt) >= last.issued, "issuance rollback");
        }
        const published = db
            .prepare("SELECT * FROM records WHERE kind = 'publish' ORDER BY sequence DESC LIMIT 1")
            .get();
        if (job.preparation) {
            const prepared = db
                .prepare("SELECT * FROM records WHERE epoch=? AND sequence=? AND kind='prepare'")
                .get(head.epoch, job.preparation.sequence);
            requireThat(
                prepared?.signature
                    && prepared.pin === config.pin
                    && prepared.release === job.id
                    && prepared.idx === head.index.sha256
                    && prepared.approval === head.authorizationSha256
                    && prepared.run === job.runId
                    && prepared.attempt === job.runAttempt
                    && prepared.expires > now
                    && (!published
                        || published.epoch < head.epoch
                        || published.sequence < prepared.sequence),
                "stale or mismatched publication preparation",
            );
        }
        if (!maintenance) {
            requireThat(
                (config.schedule || !published || approval.versionCode > published.version)
                    && !db
                        .prepare("SELECT 1 FROM records WHERE release = ? AND kind = 'publish'")
                        .get(job.id),
                "repeated or older publication",
            );
            if (config.schedule && !job.preparation) {
                requireThat(
                    !db
                        .prepare(
                            "SELECT 1 FROM records WHERE revision = ? AND kind='publish' "
                                + "AND submitted = 1 AND abandoned = 0",
                        )
                        .get(approval.commit)
                        && (!published
                            || now - published.created >= config.minIntervalHours * HOUR),
                    "duplicate or too frequent scheduled build",
                );
            }
        }
        return { previousCommit };
    }

    reserve(job, snapshot, now) {
        const { db, config } = this;
        const { head, approval } = job;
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
                    + " version, revision, created, issued, expires, run, attempt, payload) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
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
            !last?.signature
            || last.abandoned
            || last.sent
            || last.expires <= now
            || last.expires > this.config.validUntil
            || last.pin !== this.config.pin
            || last.epoch !== this.config.scope.epoch
            || last.policy !== this.config.scope.policyVersion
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
            submitted: !!last.submitted,
        };
    }

    sign(job, signWithDevice, now) {
        const { db, config } = this;
        return transaction(db, () => {
            checkTime(job, config, now);
            const record = this.latest();
            requireThat(
                record?.digest === job.digest && !record.abandoned && record.pin === config.pin,
                "missing or stale reservation",
            );
            if (record.signature) {
                return { keyid: config.keyid, sig: record.signature };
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

    beginSubmission(job) {
        const { changes } = this.db
            .prepare(
                "UPDATE records SET submitted = 1 WHERE epoch = ? AND sequence = ? AND digest = ? "
                    + "AND signature IS NOT NULL AND abandoned = 0 AND NOT EXISTS "
                    + "(SELECT 1 FROM records WHERE sequence > ?)",
            )
            .run(job.head.epoch, job.head.sequence, job.digest, job.head.sequence);
        requireThat(changes === 1, "missing or stale signature");
    }

    acknowledge(job) {
        this.db
            .prepare(
                "UPDATE records SET submitted = 1, sent = 1 WHERE epoch = ? AND sequence = ? AND digest = ? "
                    + "AND signature IS NOT NULL",
            )
            .run(job.head.epoch, job.head.sequence, job.digest);
    }
}
