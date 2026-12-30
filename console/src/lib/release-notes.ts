const asciiPunctuation = /[!-/:-@[-\x60{-~]/g;

export function splitReleaseNotes(notes: string) {
    const match = /^\s*<summary>([\s\S]*?)<\/summary>(?:\r?\n\r?\n)?/i.exec(notes);
    if (!match) {
        return { description: "", markdown: notes };
    }
    return {
        description: match[1]!
            .replaceAll("&lt;", "<")
            .replaceAll("&gt;", ">")
            .replaceAll("&amp;", "&"),
        markdown: notes.slice(match[0].length),
    };
}

export function composeReleaseNotes(description: string, markdown: string) {
    if (!description && !markdown) {
        return "";
    }
    const escaped = description
        .replaceAll("&", "&amp;")
        .replaceAll("<", "&lt;")
        .replaceAll(">", "&gt;");
    return `<summary>${escaped}</summary>${markdown ? `\n\n${markdown}` : ""}`;
}

export function hasReleaseNotes(notes: string) {
    const { description, markdown } = splitReleaseNotes(notes);
    return !!(description.trim() || markdown.trim());
}

export function releaseMarkdown(notes: string) {
    const { description, markdown } = splitReleaseNotes(notes);
    if (markdown.trim()) {
        return markdown;
    }
    return description.replace(asciiPunctuation, "\\$&");
}
