import assert from "node:assert/strict";
import { test } from "bun:test";
import { normalizeProjectLocale } from "../src/i18n/locales.ts";
import {
    composeReleaseNotes,
    hasReleaseNotes,
    releaseMarkdown,
    splitReleaseNotes,
} from "../src/lib/release-notes.ts";
import { repositorySource } from "../src/features/repositories/client-config.ts";

test("the launcher description survives a draft round trip without becoming changelog markup", () => {
    const description = "Speed < 10 ms & literal &amp;\n\n</summary> 是普通文本。";
    const markdown = "## Changes\n\n- Speed up downloads.";
    const notes = composeReleaseNotes(description, markdown);

    assert.deepEqual(splitReleaseNotes(notes), { description, markdown });
    assert.equal(releaseMarkdown(notes), markdown);
    assert.equal(hasReleaseNotes(composeReleaseNotes(" ", "\n")), false);
});

test("a plain description stays plain when published without a detailed changelog", () => {
    const description = "*Preview* [notes]";
    assert.equal(
        releaseMarkdown(composeReleaseNotes(description, "")),
        "\\*Preview\\* \\[notes\\]",
    );
    assert.equal(releaseMarkdown("## Markdown only"), "## Markdown only");
});

test("the project editor accepts custom language tags and normalizes regional and script subtags", () => {
    assert.equal(normalizeProjectLocale(" sr_latn_rs "), "sr-Latn-RS");
    assert.equal(normalizeProjectLocale("zh-hant"), "zh-Hant");
    assert.equal(normalizeProjectLocale("fr-ca"), "fr-CA");
    assert.equal(normalizeProjectLocale("fr ca"), null);
});

test("copying Linux client settings keeps Debian components out of RPM configuration", () => {
    const base = "https://updates.example.org/v3/community/launcher";
    const apt = repositorySource(base, "stable", "apt", "main");
    const rpm = repositorySource(base, "beta", "rpm", "main");

    assert.equal(apt.baseUrl, `${base}/deb`);
    assert.equal(apt.component, "main");
    assert.equal(apt.keyring, "/etc/apt/keyrings/better-apiv3-community-launcher.gpg");
    assert.equal(rpm.baseUrl, `${base}/rpm`);
    assert.equal(rpm.repoId, "better-apiv3-community-launcher-beta");
    assert.equal(rpm.component, null);
});
