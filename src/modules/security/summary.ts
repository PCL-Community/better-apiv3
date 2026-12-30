import { getDb } from "@/infrastructure/db";
import {
    accessRules,
    automationChannels,
    buildProfiles,
    channels,
    organizationMembers,
    signingKeys,
    user,
} from "@/infrastructure/db/schema";
import { and, eq } from "drizzle-orm";
import { createHash } from "node:crypto";
import { z } from "zod";

import type { sensitiveAction } from "./policy";

type Field =
    | "account"
    | "role"
    | "status"
    | "repository"
    | "branch"
    | "devices"
    | "policyVersion"
    | "key"
    | "channel"
    | "passkey"
    | "workflow";
type Change = { field: Field; before?: string; after?: string };

function devices(value: unknown) {
    if (!Array.isArray(value)) {
        return;
    }
    return value
        .slice(0, 64)
        .filter((key): key is string => typeof key === "string")
        .map((key) =>
            createHash("sha256").update(Buffer.from(key, "base64")).digest("hex").slice(0, 16),
        )
        .join(", ");
}

export async function describeChange(
    action: NonNullable<ReturnType<typeof sensitiveAction>>,
    path: string,
    body: string,
    keys: Array<{ id: string; label: string }>,
) {
    const [, , , , org, , target, , child] = path.split("/");
    const data = body ? z.record(z.string(), z.unknown()).parse(JSON.parse(body)) : {};
    const db = getDb();
    const changes: Change[] = [];
    function add(field: Field, before: unknown, after: unknown) {
        const safe = (v: unknown) =>
            typeof v === "boolean" || typeof v === "number" || typeof v === "string"
                ? String(v).slice(0, 1200)
                : undefined;
        const prev = safe(before),
            next = safe(after);
        if (prev !== next) {
            changes.push({ field, before: prev, after: next });
        }
    }
    if (action === "register") {
        add("passkey", null, data.label);
    }
    if (action === "remove") {
        add("passkey", keys.find((k) => k.id === path.split("/").at(-1))?.label, null);
    }
    if (action === "members" && org) {
        const [member] = target
            ? await db
                  .select({
                      role: organizationMembers.role,
                      name: user.name,
                      disabledAt: organizationMembers.disabledAt,
                  })
                  .from(user)
                  .innerJoin(
                      organizationMembers,
                      and(
                          eq(organizationMembers.userId, user.id),
                          eq(organizationMembers.organizationId, org),
                      ),
                  )
                  .where(eq(user.id, target))
            : [];
        add("account", null, member?.name ?? data.githubId ?? target);
        if (data.role) {
            add("role", member?.role, data.role);
        }
        if (data.disabled !== undefined) {
            add("status", !member?.disabledAt, !data.disabled);
        }
    }
    if (action === "rules" && org) {
        const [rule] = target
            ? await db
                  .select()
                  .from(accessRules)
                  .where(
                      and(
                          eq(accessRules.id, z.uuid().parse(target)),
                          eq(accessRules.organizationId, org),
                      ),
                  )
            : [];
        const github = (item: Record<string, unknown>) =>
            item.githubUserId
            ?? [item.githubOrgSlug, item.githubTeamSlug].filter(Boolean).join("/");
        add("account", rule ? github(rule) : undefined, rule ? undefined : github(data));
        add("role", rule?.role, data.role);
    }
    if (action === "keys" && target) {
        const [key] = child
            ? await db
                  .select({ id: signingKeys.keyId, state: signingKeys.state })
                  .from(signingKeys)
                  .where(
                      and(
                          eq(signingKeys.id, z.uuid().parse(child)),
                          eq(signingKeys.projectId, target),
                      ),
                  )
            : [];
        add("key", null, key?.id ?? data.keyId ?? data.usage);
        add("status", key?.state, data.state);
    }
    if (action === "repository" && target) {
        const [row] = await db
            .select()
            .from(buildProfiles)
            .where(eq(buildProfiles.projectId, target));
        add("repository", row?.profile.repository, data.repository);
        add("branch", row?.profile.ref, data.ref);
    }
    if (action === "policy" && target && child) {
        const [row] = await db
            .select({ name: channels.name, settings: automationChannels.settings })
            .from(channels)
            .leftJoin(automationChannels, eq(automationChannels.channelId, channels.id))
            .where(and(eq(channels.projectId, target), eq(channels.id, z.uuid().parse(child))));
        const previous = row?.settings;
        add("channel", null, row?.name);
        add("repository", previous?.repository, data.repository);
        add("branch", previous?.ref, data.ref);
        add("workflow", previous?.workflow, data.workflow);
        add("devices", devices(previous?.approvalKeys), devices(data.approvalKeys));
        add("status", previous?.enabled, data.enabled);
        add("policyVersion", previous?.policyVersion, data.policyVersion);
    }
    if (action === "delegation" && Array.isArray(data.fingerprints)) {
        for (const fingerprint of data.fingerprints.slice(0, 2)) {
            add("key", null, fingerprint);
        }
    }
    return changes;
}
