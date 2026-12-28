export function publicReleaseNotes(
    project: { defaultLocale: string; supportedLocales: readonly string[] },
    notes: string,
    translations: readonly { locale: string; notesMarkdown: string }[],
) {
    const byLanguage = new Map(translations.map((row) => [row.locale, row.notesMarkdown]));
    if (!byLanguage.has(project.defaultLocale)) {
        byLanguage.set(project.defaultLocale, notes);
    }
    const available = new Map<string, string>();
    for (const locale of project.supportedLocales) {
        const markdown = byLanguage.get(locale);
        if (markdown?.trim()) {
            available.set(locale, markdown);
        }
    }
    return available;
}
