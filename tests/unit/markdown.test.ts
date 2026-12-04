import { renderMarkdown } from "@/lib/markdown";
import { describe, expect, it } from "vitest";

describe("renderMarkdown", () => {
    it("removes raw script tags", () => {
        const html = renderMarkdown("<script>alert(1)</script>\n\n**safe**");
        expect(html).not.toContain("<script");
        expect(html).toContain("<strong>safe</strong>");
    });

    it("removes javascript links", () => {
        const html = renderMarkdown("[click](javascript:alert(1))");
        expect(html).not.toContain("javascript:");
        expect(html).toContain("click");
    });

    it("adds safe link attributes", () => {
        const html = renderMarkdown("[site](https://example.com)");
        expect(html).toContain("href=\"https://example.com\"");
        expect(html).toContain("rel=\"nofollow noopener noreferrer\"");
        expect(html).toContain("target=\"_blank\"");
    });
});
