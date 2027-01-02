import assert from "node:assert/strict";
import { test } from "bun:test";

import { parseRuleSearch, setRuleKind } from "../src/features/organizations/rule-search";

test("rule search maps target and kind to existing server filters", () => {
    assert.deepEqual(parseRuleSearch("target:lab/team-55 AND kind:github_team"), {
        filters: { target: "lab/team-55", kind: "github_team" },
    });
    assert.deepEqual(parseRuleSearch('target:"My Team"'), {
        filters: { target: "My Team", kind: "all" },
    });
    assert.equal(parseRuleSearch("LAB/team-55").filters.target, "LAB/team-55");
    assert.equal(parseRuleSearch("12345 kind:github_user").filters.target, "12345");
    assert.deepEqual(parseRuleSearch("").filters, { target: "", kind: "all" });
});

test("rule syntax rejects unsupported member qualifiers and invalid input", () => {
    for (const [source, issue] of [
        ["user:test", "field"],
        ["role:owner", "field"],
        ["status:active", "field"],
        ["kind:team", "kind"],
        ["kind:", "value"],
        ['target:"lab', "quote"],
        ["target:a target:b", "duplicate"],
        ["kind:github_org kind:github_team", "duplicate"],
        ["AND target:lab", "operator"],
        ["target:lab AND", "operator"],
    ])
        assert.equal(parseRuleSearch(source!).issue, issue, source);
});

test("kind dropdown preserves target and updates syntax", () => {
    assert.equal(
        setRuleKind('target:"my lab/team" AND kind:github_org', "github_team"),
        'target:"my lab/team" kind:github_team',
    );
    assert.equal(setRuleKind("target:123 kind:github_user", "all"), "target:123");
    assert.equal(setRuleKind("", "github_org"), "kind:github_org");
});
