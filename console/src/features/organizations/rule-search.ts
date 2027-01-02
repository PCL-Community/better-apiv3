import { memberSearchTokens } from "./member-search";
import type { SearchIssue } from "./member-search";

export const ruleKinds = ["github_user", "github_org", "github_team"] as const;
export type RuleKind = (typeof ruleKinds)[number];
export function parseRuleSearch(source: string): {
    filters: { target: string; kind: RuleKind | "all" };
    issue?: Exclude<SearchIssue, "role" | "status"> | "kind";
} {
    const filters: { target: string; kind: RuleKind | "all" } = { target: "", kind: "all" };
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
        if (field !== "target" && field !== "kind") {
            return { filters, issue: "field" };
        }
        if (seen.has(field)) {
            return { filters, issue: "duplicate" };
        }
        seen.add(field);
        if (!value) {
            return { filters, issue: "value" };
        }
        if (field === "target") {
            words.push(value);
        } else {
            const kind = ruleKinds.find((kind) => kind === value);
            if (!kind) {
                return { filters, issue: "kind" };
            }
            filters.kind = kind;
        }
    }
    filters.target = words.join(" ").trim();
    return { filters };
}

export function setRuleKind(source: string, kind: RuleKind | "all") {
    const tokens = memberSearchTokens(source)
        .map(({ text }) => text)
        .filter((text) => text !== "AND" && !text.startsWith("kind:"));
    if (kind !== "all") {
        tokens.push(`kind:${kind}`);
    }
    return tokens.join(" ");
}
