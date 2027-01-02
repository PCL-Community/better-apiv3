import assert from "node:assert/strict";
import { test } from "bun:test";
import {
    auditActionCompletions,
    auditActions,
    auditTargetTypes,
    parseAuditSearch,
} from "../src/features/organizations/audit-search";

test("audit search maps action and target type without changing exact-match semantics", () => {
    assert.deepEqual(parseAuditSearch("action:project.created AND target:project"), {
        filters: { action: "project.created", targetType: "project" },
    });
    assert.deepEqual(parseAuditSearch("organization.member_updated"), {
        filters: { action: "organization.member_updated", targetType: "" },
    });
    assert.deepEqual(parseAuditSearch("").filters, { action: "", targetType: "" });
    assert.equal(parseAuditSearch("user:me").issue, "field");
    assert.equal(parseAuditSearch("action:").issue, "value");
    assert.equal(parseAuditSearch('target:"project').issue, "quote");
    assert.equal(parseAuditSearch("target:a target:b").issue, "duplicate");
    assert.equal(parseAuditSearch("action:a AND").issue, "operator");
});

test("audit actions complete every prefix without restricting exact search values", () => {
    assert.deepEqual(auditActionCompletions(""), [...auditActions]);
    assert.ok(auditActionCompletions("project.").includes("project.created"));
    assert.ok(auditActionCompletions("project.").every((action) => action.startsWith("project.")));
    assert.deepEqual(auditActionCompletions("project.channel_c"), ["project.channel_created"]);
    assert.deepEqual(auditActionCompletions("unknown."), []);
    assert.equal(new Set(auditActions).size, auditActions.length);
    assert.equal(parseAuditSearch("action:custom.operation").filters.action, "custom.operation");
});

test("audit target completion offers known types without restricting custom types", () => {
    assert.ok(auditTargetTypes.includes("project"));
    assert.ok(auditTargetTypes.includes("channel"));
    assert.equal(parseAuditSearch("target:custom_type").filters.targetType, "custom_type");
});
