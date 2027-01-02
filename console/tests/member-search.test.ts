import assert from "node:assert/strict";
import { test } from "bun:test";

import {
    memberSearchTokens,
    parseMemberSearch,
    setMemberQualifier,
} from "../src/features/organizations/member-search";

test("member search maps user, effective role and status to existing filters", () => {
    assert.deepEqual(parseMemberSearch("user:墨渊 AND role:owner status:active"), {
        filters: { user: "墨渊", role: "owner", status: "active" },
    });
    assert.deepEqual(parseMemberSearch('user:"John Smith" role:viewer status:disabled'), {
        filters: { user: "John Smith", role: "viewer", status: "disabled" },
    });
    assert.equal(parseMemberSearch("test@example.org").filters.user, "test@example.org");
    assert.equal(parseMemberSearch("John Smith").filters.user, "John Smith");
    assert.deepEqual(parseMemberSearch("").filters, { user: "", role: "all", status: "all" });
});

test("incomplete or unsupported filters are not silently accepted", () => {
    for (const [source, issue] of [
        ["role:", "value"],
        ["role:admin", "role"],
        ["status:closed", "status"],
        ["name:test", "field"],
        ['user:"John', "quote"],
        ["role:owner role:viewer", "duplicate"],
        ["AND role:owner", "operator"],
        ["user:test AND", "operator"],
        ["user:test AND AND role:owner", "operator"],
    ])
        assert.equal(parseMemberSearch(source!).issue, issue, source);
});

test("visual filters replace qualifiers without losing user text", () => {
    assert.equal(
        setMemberQualifier('user:"John Smith" AND role:viewer status:active', "role", "owner"),
        'user:"John Smith" status:active role:owner',
    );
    assert.equal(
        setMemberQualifier("test@example.org status:disabled", "status", "all"),
        "test@example.org",
    );
    assert.equal(setMemberQualifier("role:owner", "status", "active"), "role:owner status:active");
    assert.equal(setMemberQualifier("role:owner role:viewer", "role", "all"), "");
});

test("autocomplete token ranges preserve quoted names and surrounding qualifiers", () => {
    assert.deepEqual(memberSearchTokens('user:"John Smith" ro status:active'), [
        { text: 'user:"John Smith"', start: 0, end: 17 },
        { text: "ro", start: 18, end: 20 },
        { text: "status:active", start: 21, end: 34 },
    ]);
});
