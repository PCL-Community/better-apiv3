import assert from "node:assert/strict";
import { test } from "bun:test";

import {
    filterCompletions,
    filterQueryTokens,
    formatFilterQuery,
    parseFilterQuery,
    type FilterField,
} from "../src/components/filter-query";

const fields: FilterField[] = [
    { key: "q", label: "Search", maxLength: 256 },
    {
        key: "state",
        label: "State",
        options: [
            { value: "published", label: "Published" },
            { value: "draft", label: "Draft" },
        ],
    },
    { key: "channel", label: "Channel", options: [{ value: "channel-id", label: "Stable" }] },
];

test("configurable filters map text and qualifiers without leaking query syntax to API values", () => {
    assert.deepEqual(
        parseFilterQuery(
            'nightly q:"build + 测试" AND state:published channel:channel-id',
            fields,
            "q",
        ),
        {
            filters: { q: "nightly build + 测试", state: "published", channel: "channel-id" },
        },
    );
    assert.deepEqual(parseFilterQuery("", fields, "q").filters, { q: "", state: "", channel: "" });
});

test("configurable filter validation catches malformed input only when called", () => {
    for (const [query, issue] of [
        ['q:"unfinished', "quote"],
        ["state:", "value"],
        ["state:unknown", "value"],
        ["state:draft state:published", "duplicate"],
        ["unknown:value", "field"],
        ["AND state:draft", "operator"],
        ["state:draft AND", "operator"],
        ["state:draft AND AND q:test", "operator"],
        ["x".repeat(257), "length"],
    ]) {
        assert.equal(parseFilterQuery(query, fields, "q").issue, issue, query);
    }
    assert.equal(parseFilterQuery("plain text", fields).issue, "field");
});

test("suggestion catalogs can allow future values while enum fields reject them", () => {
    const catalog: FilterField[] = [
        {
            key: "action",
            label: "Action",
            options: [{ value: "project.created" }],
            allowCustomValue: true,
        },
    ];
    assert.equal(parseFilterQuery("action:future.event", catalog).filters.action, "future.event");
    assert.equal(parseFilterQuery("state:future", fields).issue, "value");
    assert.equal(
        parseFilterQuery("", [{ key: "channel", label: "Channel", required: true }]).issue,
        "value",
    );
});

test("query serialization round trips literal quotes, slashes, spaces and colon-bearing text", () => {
    for (const q of [
        "build + 测试",
        "path:C:\\releases\\file",
        'literal "quotes"',
        "AND",
        "",
        "https://example.org/a:b",
    ]) {
        const source = formatFilterQuery({ q, state: "published" });
        assert.deepEqual(parseFilterQuery(source, fields, "q"), {
            filters: { q, state: "published", channel: "" },
        });
    }
    assert.equal(
        parseFilterQuery('"https://example.org/a:b"', fields, "q").filters.q,
        "https://example.org/a:b",
    );
});

test("completion excludes used fields but permits editing a field at the cursor", () => {
    assert.deepEqual(
        filterCompletions("state:draft ", 12, fields).candidates.map(({ value }) => value),
        ["q:", "channel:"],
    );
    assert.deepEqual(
        filterCompletions("state:draft", 2, fields).candidates.map(({ value }) => value),
        ["state:"],
    );
    assert.deepEqual(
        filterCompletions("sta", 3, fields).candidates.map(({ value }) => value),
        ["state:"],
    );
    assert.deepEqual(
        filterCompletions("state:", 6, fields).candidates.map(({ value }) => value),
        ["state:published", "state:draft"],
    );
    assert.deepEqual(
        filterCompletions("state:pub", 9, fields).candidates.map(({ value }) => value),
        ["state:published"],
    );
});

test("completion preserves quoted token ranges and supports any caller key and catalog depth", () => {
    const source = 'q:"a \\"quoted\\" name" state:pub';
    const tokens = filterQueryTokens(source);
    assert.equal(tokens.length, 2);
    for (const token of tokens) {
        assert.equal(source.slice(token.start, token.end), token.text);
    }
    const custom = [
        {
            key: "event_type",
            label: "Event",
            options: [
                { value: "project.channel.created" },
                { value: "project.updated" },
                { value: "release.created" },
            ],
        },
    ];
    assert.equal(filterCompletions("event_type:", 11, custom).candidates.length, 3);
    assert.deepEqual(
        filterCompletions("event_type:project.ch", 21, custom).candidates.map(({ value }) => value),
        ["event_type:project.channel.created"],
    );
});
