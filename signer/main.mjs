import {renameSync, writeFileSync} from "node:fs";
import {setTimeout as sleep} from "node:timers/promises";
import {authorize, loadConfig, readToken} from "./config.mjs";
import {DeviceError, signWithHardware} from "./device.mjs";
import {verifyBuild} from "./github.mjs";
import {request} from "./http.mjs";
import {initializeLedger, Ledger} from "./ledger.mjs";
import {checkSignature, HEAD, json, load, pae, Rejected, requireThat} from "./protocol.mjs";
import {checkTime, validate} from "./validate.mjs";

function signerHeaders(config) {
    return {
        authorization: `Bearer ${readToken(config.apiTokenFile)}`,
        "x-signing-key-id": config.keyid,
        "x-signing-epoch": String(config.scope.epoch),
        "x-signing-policy": String(config.scope.policyVersion),
    };
}

async function refresh(config) {
    const bytes = await request(
        `${config.base}/signing/${config.scope.channelId}/delegation`,
        {
            headers: signerHeaders(config),
            allowEmpty: true, limit: 512 * 1024,
        },
    );
    if (!bytes) {
        return;
    }
    const next = authorize(load(config.rootsFile), json(bytes), config, Date.now());
    requireThat(
        next.policy.keys.every(k => config.policy.keys.some(p => p.keyid === k.keyid)),
        "delegation cannot change pinned keys",
    );
    requireThat(
        next.delegationRevision > config.delegationRevision ||
        (
            next.delegationRevision
            === config.delegationRevision
            && next.delegationHash
            === config.delegationHash
        ),
        "delegation rollback",
    );
    if (next.delegationRevision === config.delegationRevision) {
        return;
    }
    const path = `${config.stateFile}.delegation`;
    const temp = `${path}.${crypto.randomUUID()}`;
    writeFileSync(temp, bytes, {flag: "wx", mode: 0o600, flush: true});
    renameSync(temp, path);
    Object.assign(config, next);
}

async function poll(config, ledger) {
    const path = `${config.base}/signing/${config.scope.channelId}/`;
    const headers = signerHeaders(config);
    const bytes = await request(`${path}next`, {headers, allowEmpty: true, limit: 8 * 1024 * 1024});
    let job, signature;
    if (bytes) {
        job = validate(json(bytes), config);
        const snapshot = ledger.check(job, Date.now());
        if (
            (
                job.head.operation === "prepare" || job.head.operation === "publish"
            ) &&
            !job.preparation &&
            !snapshot.retry?.signature
        ) {
            await verifyBuild(job, config, snapshot.previousCommit);
        }
        ledger.reserve(job, snapshot, Date.now());
        signature = ledger.sign(job, signWithHardware, Date.now());
        checkTime(job, config, Date.now());
    } else {
        job = ledger.pending(Date.now());
        if (!job) {
            return;
        }
        signature = {keyid: config.keyid, sig: job.sig};
    }
    checkSignature(config.key, pae(HEAD, job.bytes), signature);
    const ack = await request(path + job.id, {
        headers: {...headers, "content-type": "application/json"},
        body: JSON.stringify(signature),
    });
    requireThat(json(ack)?.ok === true, "missing submission acknowledgement");
    ledger.acknowledge(job);
    console.info("Submitted", job.id, job.head.operation, job.head.sequence, job.digest);
}

async function main([command, file, ...rest]) {
    process.umask(0o077);
    requireThat(
        file && !rest.length && ["init", "run"].includes(command),
        "Usage: node signer/main.mjs init|run CONFIG",
    );
    const config = loadConfig(
        file,
        command === "init"
            ? Date.now()
            : 0,
    );
    if (command === "init") {
        initializeLedger(config);
        return;
    }
    const ledger = new Ledger(config);
    let failures = 0;
    try {
        let nextRefresh = 0;
        for (; ;) {
            try {
                if (Date.now() >= nextRefresh) {
                    await refresh(config);
                    nextRefresh = Date.now() + 60_000;
                }
                requireThat(Date.now() < config.validUntil, "delegation expired");
                await poll(config, ledger);
                failures = 0;
            } catch (error) {
                if (error instanceof DeviceError || error?.code === "ERR_SQLITE_ERROR") {
                    throw error;
                }
                console.error(error instanceof Rejected
                    ? error.message
                    : "Request or validation failed");
                failures = Math.min(5, failures + 1);
            }
            await sleep(1000 * config.pollSeconds * 2 ** failures);
        }
    } finally {
        ledger.db.close();
    }
}

main(process.argv.slice(2)).catch((error) => {
    console.error(
        error instanceof Rejected || error instanceof DeviceError
            ? error.message
            : "Signer startup or state error",
    );
    process.exitCode = 1;
});
