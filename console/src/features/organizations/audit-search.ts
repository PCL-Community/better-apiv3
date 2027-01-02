import { memberSearchTokens, type SearchIssue } from "./member-search";

// Known target types from the audit target_type mapping and event namespaces.
// These are suggestions, not a validation allowlist: custom types remain searchable.
export const auditTargetTypes = [
    "access_rule",
    "announcement",
    "channel",
    "distribution",
    "draft",
    "lobby",
    "member",
    "mirror",
    "organization",
    "project",
    "release",
    "target",
] as const;

// Audit event names emitted by backend/src/access.rs and backend/src/console/.
// Completion is a convenience, not an allowlist; unknown values remain searchable.
export const auditActions = [
    "announcement.archived",
    "announcement.created",
    "announcement.deleted",
    "announcement.published",
    "announcement.translation_copied",
    "announcement.translation_deleted",
    "announcement.translation_updated",
    "announcement.updated",
    "automation.activate",
    "automation.cancel",
    "automation.pause",
    "automation.queued",
    "distribution.activated",
    "distribution.key",
    "distribution.retired",
    "distribution.revoked",
    "distribution.settings",
    "draft.deleted",
    "draft.saved",
    "lobby.credential_issued",
    "lobby.credential_revoked",
    "lobby.service_created",
    "lobby.service_deleted",
    "lobby.service_updated",
    "mirror.deleted",
    "mirror.saved",
    "mirror.sync",
    "organization.access",
    "organization.access_rule_created",
    "organization.access_rule_deleted",
    "organization.bootstrap_owner",
    "organization.grants_synced",
    "organization.member_added",
    "organization.member_updated",
    "project.channel_created",
    "project.channel_deleted",
    "project.channel_updated",
    "project.created",
    "project.target_created",
    "project.target_deleted",
    "project.target_updated",
    "project.updated",
    "release.command",
    "release.delegation",
    "release.device",
    "release.device_revoked",
    "release.keys",
    "release.policy",
    "release.publish",
    "release.repository",
] as const;

export function auditActionCompletions(prefix: string) {
    return auditActions.filter((action) => action.startsWith(prefix));
}

export function parseAuditSearch(source: string): {
    filters: { action: string; targetType: string };
    issue?: Exclude<SearchIssue, "role" | "status">;
} {
    const filters = { action: "", targetType: "" };
    const seen = new Set<string>();
    const words: string[] = [];
    const tokens = memberSearchTokens(source);
    let previousAnd = true;
    for (const [index, { text }] of tokens.entries()) {
        if (text === "AND") {
            if (previousAnd || index === tokens.length - 1) {
                return { filters, issue: "operator" };
            }
            previousAnd = true;
            continue;
        }
        previousAnd = false;
        if ((text.match(/"/g)?.length ?? 0) % 2) {
            return { filters, issue: "quote" };
        }
        const colon = text.indexOf(":");
        if (colon < 0) {
            words.push(text.replace(/^"|"$/g, ""));
            continue;
        }
        const field = text.slice(0, colon);
        const value = text.slice(colon + 1).replace(/^"|"$/g, "");
        if (field !== "action" && field !== "target") {
            return { filters, issue: "field" };
        }
        if (seen.has(field)) {
            return { filters, issue: "duplicate" };
        }
        seen.add(field);
        if (!value) {
            return { filters, issue: "value" };
        }
        if (field === "action") {
            words.push(value);
        } else {
            filters.targetType = value;
        }
    }
    filters.action = words.join(" ").trim();
    return { filters };
}
