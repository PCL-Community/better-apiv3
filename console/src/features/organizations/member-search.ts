import { orgRoleValues, type OrgRole } from "./roles";

export type MemberFilters = {
    user: string;
    role: OrgRole | "all";
    status: "all" | "active" | "disabled";
};
export type SearchIssue =
    "quote" | "field" | "role" | "status" | "duplicate" | "value" | "operator";

type Token = { text: string; start: number; end: number };
export function memberSearchTokens(source: string): Token[] {
    return [...source.matchAll(/(?:[^\s"]|"[^"]*"?)+/g)].map((match) => ({
        text: match[0],
        start: match.index,
        end: match.index + match[0].length,
    }));
}

export function parseMemberSearch(source: string): { filters: MemberFilters; issue?: SearchIssue } {
    const filters: MemberFilters = { user: "", role: "all", status: "all" };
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
        if (!["user", "role", "status"].includes(field)) {
            return { filters, issue: "field" };
        }
        if (seen.has(field)) {
            return { filters, issue: "duplicate" };
        }
        seen.add(field);
        if (!value) {
            return { filters, issue: "value" };
        }
        if (field === "user") {
            words.push(value);
        }
        if (field === "role") {
            const role = orgRoleValues.find((role) => role === value);
            if (!role) {
                return { filters, issue: "role" };
            }
            filters.role = role;
        }
        if (field === "status") {
            if (value !== "active" && value !== "disabled") {
                return { filters, issue: "status" };
            }
            filters.status = value;
        }
    }
    filters.user = words.join(" ").trim();
    return { filters };
}

export function setMemberQualifier(source: string, field: "role" | "status", value: string) {
    const tokens = memberSearchTokens(source)
        .map(({ text }) => text)
        .filter((text) => text !== "AND" && !text.startsWith(`${field}:`));
    if (value !== "all") {
        tokens.push(`${field}:${value}`);
    }
    return tokens.join(" ");
}
