import createDOMPurify from "dompurify";
import { marked } from "marked";

const purifier = createDOMPurify(window);
purifier.addHook("afterSanitizeAttributes", (element) => {
    if (element.tagName === "A") {
        const url = element.getAttribute("href");
        if (!url || !/^(?:https?:\/\/|mailto:)/i.test(url)) {
            element.removeAttribute("href");
        } else {
            element.setAttribute("target", "_blank");
            element.setAttribute("rel", "nofollow noopener noreferrer");
        }
    }
    if (element.tagName === "IMG" && !/^https:\/\//i.test(element.getAttribute("src") ?? "")) {
        element.removeAttribute("src");
    }
    if (element.tagName !== "CODE") {
        element.removeAttribute("class");
    }
});

export function renderMarkdown(text: string) {
    const html = marked.parse(text, { async: false, gfm: true, breaks: true });
    return purifier.sanitize(html, {
        ALLOWED_TAGS: [
            "p",
            "br",
            "strong",
            "em",
            "del",
            "code",
            "pre",
            "blockquote",
            "ul",
            "ol",
            "li",
            "h1",
            "h2",
            "h3",
            "h4",
            "h5",
            "h6",
            "a",
            "hr",
            "table",
            "thead",
            "tbody",
            "tr",
            "th",
            "td",
            "img",
        ],
        ALLOWED_ATTR: ["href", "title", "src", "alt", "class"],
        ALLOW_DATA_ATTR: false,
        ALLOW_ARIA_ATTR: false,
    });
}
