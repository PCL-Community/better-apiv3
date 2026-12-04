import { marked } from "marked";
import sanitizeHtml from "sanitize-html";

const ALLOWED_TAGS = [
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
];

export function renderMarkdown(markdown: string): string {
    const rendered = marked.parse(markdown, {
        async: false,
        gfm: true,
        breaks: true,
    }) as string;

    return sanitizeHtml(rendered, {
        allowedTags: ALLOWED_TAGS,
        allowedAttributes: {
            a: ["href", "title", "target", "rel"],
            img: ["src", "alt", "title"],
            code: ["class"],
        },
        allowedSchemes: ["http", "https", "mailto"],
        allowedSchemesByTag: {
            img: ["https"],
        },
        allowProtocolRelative: false,
        disallowedTagsMode: "discard",
        transformTags: {
            a: (tagName, attribs) => (
                {
                    tagName,
                    attribs: {
                        ...attribs,
                        target: "_blank",
                        rel: "nofollow noopener noreferrer",
                    },
                }
            ),
        },
    });
}
