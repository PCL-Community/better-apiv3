import {
    composeReleaseNotes,
    hasReleaseNotes,
    releaseMarkdown,
    splitReleaseNotes,
} from "@/lib/release-notes";
import { renderSafeSparkleReleaseNotesHtml } from "@/modules/sparkle/xml";
import { describe, expect, it } from "vitest";

describe("localized release text", () => {
    it("preserves paragraphs and literal markup in the signed description", () => {
        const description = `${"更新".repeat(250)}\n\nA & B < 2.5 > 1\n</summary>\n&lt;\n结束`;
        const markdown = "## Changes\n\n- Fixed **launch**";
        const notes = composeReleaseNotes(description, markdown);
        expect(splitReleaseNotes(notes)).toEqual({ description, markdown });
        expect(releaseMarkdown(notes)).toBe(markdown);
    });

    it("distinguishes a deliberate blank description from an unmarked changelog", () => {
        const plain = "More details\n\nSecond paragraph";
        const notes = composeReleaseNotes("", plain);
        expect(notes).toBe(`<summary></summary>\n\n${plain}`);
        expect(releaseMarkdown(notes)).toBe(plain);
        expect(releaseMarkdown(plain)).toBe(plain);
        expect(hasReleaseNotes(composeReleaseNotes(" \n", " "))).toBe(false);
        expect(hasReleaseNotes(notes)).toBe(true);
        expect(splitReleaseNotes("## Changes\n<summary>Details</summary>").description).toBe("");
    });

    it("publishes a description on its own as literal text in Sparkle", () => {
        const html = renderSafeSparkleReleaseNotesHtml({
            title: "App",
            locale: "en-US",
            version: "1.0.0",
            notesMarkdown: composeReleaseNotes("**Faster** <launch> & sync", ""),
        });
        expect(html).toContain("**Faster** &lt;launch&gt; &amp; sync");
    });
});
