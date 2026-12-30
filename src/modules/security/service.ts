import { ABSOLUTE_SESSION_MS } from "@/infrastructure/auth/session";
import type { AuthSession } from "@/infrastructure/auth/types";
import { type Database, getDb } from "@/infrastructure/db";
import {
    account,
    passkeyChallenges,
    passkeyEnrollments,
    passkeys,
    session,
    user,
} from "@/infrastructure/db/schema";
import { getConfig, getEnv } from "@/infrastructure/config";
import { ApiError } from "@/infrastructure/http/errors";
import { notifySessionEnded } from "@/modules/access/notifications";
import { recordAudit } from "@/modules/audit/service";
import {
    generateRegistrationOptions,
    verifyAuthenticationResponse,
    verifyRegistrationResponse,
    type AuthenticationResponseJSON,
    type RegistrationResponseJSON,
} from "@simplewebauthn/server";
import { and, asc, desc, eq, gt, ne } from "drizzle-orm";
import { createHash, randomBytes } from "node:crypto";

import { assertCurrentPolicy } from "./policy";

type Tx = Parameters<Parameters<Database["transaction"]>[0]>[0];
type Purpose = "register" | "confirm";
type StoredKey = typeof passkeys.$inferSelect;

export function digest(...fields: unknown[]) {
    return createHash("sha256").update(JSON.stringify(fields)).digest("base64url");
}

export function relyingParty() {
    const origin = new URL(getEnv().APP_ORIGIN);
    return {
        expectedOrigin: origin.origin,
        expectedRPID: origin.hostname,
        requireUserVerification: true,
    };
}

async function lockUser(tx: Tx, userId: string) {
    const [row] = await tx
        .select({ id: user.id })
        .from(user)
        .where(eq(user.id, userId))
        .for("update");
    if (!row) {
        throw ApiError.unauthorized();
    }
}

async function lockSession(tx: Tx, auth: AuthSession) {
    await lockUser(tx, auth.user.id);
    const [row] = await tx
        .select({ id: session.id })
        .from(session)
        .where(
            and(
                eq(session.id, auth.session.id),
                eq(session.userId, auth.user.id),
                gt(session.expiresAt, new Date()),
                gt(session.createdAt, new Date(Date.now() - ABSOLUTE_SESSION_MS)),
            ),
        )
        .for("share");
    if (!row) {
        throw ApiError.unauthorized();
    }
}

export async function listKeys(userId: string, db: Pick<Database, "select"> = getDb()) {
    return db.select().from(passkeys).where(eq(passkeys.userId, userId)).orderBy(asc(passkeys.id));
}

export async function securitySummary(auth: AuthSession) {
    const userId = auth.user.id;
    const [keys, sessions, [enrollment], [github]] = await Promise.all([
        listKeys(userId),
        getDb()
            .select({
                id: session.id,
                userAgent: session.userAgent,
                createdAt: session.createdAt,
                updatedAt: session.updatedAt,
            })
            .from(session)
            .where(
                and(
                    eq(session.userId, userId),
                    gt(session.expiresAt, new Date()),
                    gt(session.createdAt, new Date(Date.now() - ABSOLUTE_SESSION_MS)),
                ),
            )
            .orderBy(desc(session.updatedAt)),
        getDb()
            .select({ expiresAt: passkeyEnrollments.expiresAt })
            .from(passkeyEnrollments)
            .where(eq(passkeyEnrollments.userId, userId)),
        getDb()
            .select({ id: account.accountId })
            .from(account)
            .where(and(eq(account.userId, userId), eq(account.providerId, "github")))
            .limit(1),
    ]);
    return {
        keys: keys.map(({ id, label, createdAt, usedAt }) => ({
            id,
            label,
            createdAt: createdAt.toISOString(),
            usedAt: usedAt?.toISOString() ?? null,
        })),
        sessions: sessions.map(({ id, userAgent, createdAt, updatedAt }) => ({
            id: digest(userId, id),
            current: id === auth.session.id,
            userAgent: userAgent?.slice(0, 256) ?? null,
            createdAt: createdAt.toISOString(),
            updatedAt: updatedAt.toISOString(),
        })),
        required: Boolean(getConfig().security.requirePasskey || enrollment || keys.length),
        setupGithubId:
            !keys.length
            && (!enrollment || enrollment.expiresAt <= new Date())
            && github
            && /^\d+$/.test(github.id)
                ? github.id
                : null,
    };
}

export async function endSessions(auth: AuthSession, target: string, requestId: string) {
    const userId = auth.user.id;
    await getDb().transaction(async (tx) => {
        await lockSession(tx, auth);
        const others = and(eq(session.userId, userId), ne(session.id, auth.session.id));
        let where = others;
        if (target !== "others") {
            const candidates = await tx.select({ id: session.id }).from(session).where(others);
            const match = candidates.find(({ id }) => digest(userId, id) === target);
            if (!match) {
                throw ApiError.notFound();
            }
            where = and(others, eq(session.id, match.id));
        }
        const rows = await tx.delete(session).where(where).returning({ id: session.id });
        await recordAudit(tx, {
            actorUserId: userId,
            action: "security.sessions_revoked",
            targetType: "user",
            targetId: userId,
            metadata: { count: rows.length },
            requestId,
        });
    });
    await notifySessionEnded(userId);
}

export async function issueEnrollment(githubId: string, recover: boolean) {
    const code = randomBytes(24).toString("base64url");
    const userId = await getDb().transaction(async (tx) => {
        const [owner] = await tx
            .select({ id: account.userId })
            .from(account)
            .where(and(eq(account.providerId, "github"), eq(account.accountId, githubId)));
        if (!owner) {
            throw new Error("Sign in with this GitHub account first.");
        }
        const id = owner.id;
        await lockUser(tx, id);
        const keys = await listKeys(id, tx);
        if (keys.length && !recover) {
            throw new Error(
                "A passkey is already registered. Use it to add another, or explicitly request recovery.",
            );
        }
        if (recover) {
            await tx.delete(passkeys).where(eq(passkeys.userId, id));
            await tx.delete(session).where(eq(session.userId, id));
        }
        const grant = { codeHash: digest(id, code), expiresAt: new Date(Date.now() + 600_000) };
        await tx
            .insert(passkeyEnrollments)
            .values({ userId: id, ...grant })
            .onConflictDoUpdate({ target: passkeyEnrollments.userId, set: grant });
        await recordAudit(tx, {
            action: recover ? "security.recovery_started" : "security.enrollment_started",
            targetType: "user",
            targetId: id,
            metadata: { source: "security:enroll", removed: keys.length },
        });
        return id;
    });
    if (recover) {
        await notifySessionEnded(userId);
    }
    return code;
}

export async function saveChallenge(
    tx: Pick<Database, "insert">,
    auth: AuthSession,
    purpose: Purpose,
    challenge: string,
    binding: string,
) {
    const fields = { challenge, binding, expiresAt: new Date(Date.now() + 120_000) };
    await tx
        .insert(passkeyChallenges)
        .values({ sessionId: auth.session.id, purpose, ...fields })
        .onConflictDoUpdate({
            target: [passkeyChallenges.sessionId, passkeyChallenges.purpose],
            set: fields,
        });
}

function invalidProof() {
    return ApiError.forbidden("INVALID_PASSKEY", "无法验证通行密钥，请重新确认操作");
}

async function consumeChallenge(tx: Tx, auth: AuthSession, purpose: Purpose, binding: string) {
    const [row] = await tx
        .delete(passkeyChallenges)
        .where(
            and(
                eq(passkeyChallenges.sessionId, auth.session.id),
                eq(passkeyChallenges.purpose, purpose),
                eq(passkeyChallenges.binding, binding),
                gt(passkeyChallenges.expiresAt, new Date()),
            ),
        )
        .returning({ challenge: passkeyChallenges.challenge });
    if (!row) {
        throw ApiError.conflict("CHALLENGE_CHANGED", "确认已失效，请重试");
    }
    return row.challenge;
}

export async function verifyStepUp(
    auth: AuthSession,
    proof: AuthenticationResponseJSON,
    binding: string,
    requestId: string,
) {
    const result = await getDb().transaction(async (tx) => {
        await lockSession(tx, auth);
        const challenge = await consumeChallenge(tx, auth, "confirm", binding);
        const [key] = await tx
            .select()
            .from(passkeys)
            .where(and(eq(passkeys.userId, auth.user.id), eq(passkeys.credentialId, proof.id)))
            .for("update");
        if (!key) {
            return null;
        }
        const verified = await verifyAuthenticationResponse({
            ...relyingParty(),
            expectedChallenge: challenge,
            response: proof,
            credential: {
                id: key.credentialId,
                publicKey: new Uint8Array(Buffer.from(key.publicKey, "base64url")),
                counter: key.counter,
            },
        }).catch(() => null);
        if (!verified?.verified) {
            return null;
        }
        await tx
            .update(passkeys)
            .set({ usedAt: new Date(), counter: verified.authenticationInfo.newCounter })
            .where(eq(passkeys.id, key.id));
        await recordAudit(tx, {
            actorUserId: auth.user.id,
            action: "security.confirmed",
            targetType: "passkey",
            targetId: key.id,
            requestId,
        });
        return key.id;
    });
    if (!result) {
        throw invalidProof();
    }
    return result;
}

function registrationBinding(keys: StoredKey[], label: string, codeHash: string | null) {
    return digest(
        keys.map((k) => k.id),
        label,
        codeHash,
    );
}

export async function startRegistration(auth: AuthSession, label: string, code?: string) {
    return getDb().transaction(async (tx) => {
        await lockSession(tx, auth);
        const keys = await listKeys(auth.user.id, tx);
        if (keys.length >= 10) {
            throw ApiError.conflict("PASSKEY_LIMIT", "最多可登记 10 个通行密钥");
        }
        let codeHash = null;
        if (!keys.length) {
            codeHash = digest(auth.user.id, code);
            const [grant] = await tx
                .select()
                .from(passkeyEnrollments)
                .where(
                    and(
                        eq(passkeyEnrollments.userId, auth.user.id),
                        eq(passkeyEnrollments.codeHash, codeHash),
                        gt(passkeyEnrollments.expiresAt, new Date()),
                    ),
                );
            if (!grant) {
                throw ApiError.forbidden("ENROLLMENT_REQUIRED", "设置码无效或已过期");
            }
        } else {
            await assertCurrentPolicy(tx, null);
        }
        const options = await generateRegistrationOptions({
            rpID: relyingParty().expectedRPID,
            rpName: "better-apiv3",
            userName: auth.user.email,
            userID: new Uint8Array(createHash("sha256").update(auth.user.id).digest()),
            userDisplayName: auth.user.name,
            attestationType: "none",
            authenticatorSelection: { userVerification: "required", residentKey: "preferred" },
            excludeCredentials: keys.map((k) => ({ id: k.credentialId })),
            timeout: 120_000,
        });
        await saveChallenge(
            tx,
            auth,
            "register",
            options.challenge,
            registrationBinding(keys, label, codeHash),
        );
        return options;
    });
}

export async function finishRegistration(
    auth: AuthSession,
    label: string,
    response: RegistrationResponseJSON,
    requestId: string,
) {
    const added = await getDb().transaction(async (tx) => {
        await lockSession(tx, auth);
        const keys = await listKeys(auth.user.id, tx);
        const [grant] = await tx
            .select()
            .from(passkeyEnrollments)
            .where(
                and(
                    eq(passkeyEnrollments.userId, auth.user.id),
                    gt(passkeyEnrollments.expiresAt, new Date()),
                ),
            );
        if (!keys.length && !grant) {
            throw invalidProof();
        }
        const challenge = await consumeChallenge(
            tx,
            auth,
            "register",
            registrationBinding(keys, label, grant?.codeHash ?? null),
        );
        const result = await verifyRegistrationResponse({
            ...relyingParty(),
            response,
            expectedChallenge: challenge,
        }).catch(() => null);
        if (!result?.verified) {
            return false;
        }
        const { credential } = result.registrationInfo;
        const [key] = await tx
            .insert(passkeys)
            .values({
                userId: auth.user.id,
                label,
                credentialId: credential.id,
                publicKey: Buffer.from(credential.publicKey).toString("base64url"),
                counter: credential.counter,
            })
            .onConflictDoNothing()
            .returning({ id: passkeys.id });
        if (!key) {
            return false;
        }
        await tx.delete(passkeyEnrollments).where(eq(passkeyEnrollments.userId, auth.user.id));
        await recordAudit(tx, {
            actorUserId: auth.user.id,
            action: "security.passkey_added",
            targetType: "passkey",
            targetId: key.id,
            requestId,
        });
        return true;
    });
    if (!added) {
        throw invalidProof();
    }
}

export async function removePasskey(auth: AuthSession, id: string, requestId: string) {
    await getDb().transaction(async (tx) => {
        await lockSession(tx, auth);
        await assertCurrentPolicy(tx, null);
        const keys = await listKeys(auth.user.id, tx);
        if (!keys.some((key) => key.id === id)) {
            throw ApiError.notFound();
        }
        if (keys.length < 2) {
            throw ApiError.conflict("LAST_PASSKEY", "请先登记另一个通行密钥");
        }
        await tx.delete(passkeys).where(eq(passkeys.id, id));
        await recordAudit(tx, {
            actorUserId: auth.user.id,
            action: "security.passkey_removed",
            targetType: "passkey",
            targetId: id,
            requestId,
        });
    });
}
