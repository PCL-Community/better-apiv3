"use client";

import { useFlash } from "@/components/admin/flash";
import { localizeApiError } from "@/i18n/errors";
import { SUPPORTED_LOCALES } from "@/infrastructure/i18n/locales";
import { apiFetch } from "@/lib/api";
import { CheckIcon, GlobeIcon, NoteIcon } from "@primer/octicons-react";
import {
    ActionList,
    ActionMenu,
    Banner,
    Button,
    CounterLabel,
    Label,
    SegmentedControl,
    Text,
} from "@primer/react";
import { useTranslations } from "next-intl";
import { useEffect, useState } from "react";

type Note = {
    releaseId: string;
    locale: string;
    notesMarkdown: string;
    updatedAt: string;
};

export type ReleaseNotesCoverage = {
    loaded: boolean;
    filledCount: number;
    totalCount: number;
    defaultFilled: boolean;
};

export function ReleaseNotesEditor(
    {
        organizationId,
        projectId,
        releaseId,
        defaultLocale,
        supportedLocales,
        canManage,
        onCoverageChange,
    }: {
        organizationId: string;
        projectId: string;
        releaseId: string;
        defaultLocale: string;
        supportedLocales: string[];
        canManage: boolean;
        onCoverageChange?: (coverage: ReleaseNotesCoverage) => void;
    },
) {
    const t = useTranslations("Releases");
    const tApiErrors = useTranslations("ApiErrors");
    const { showFlash } = useFlash();
    const initialLocale = supportedLocales.includes(defaultLocale)
        ? defaultLocale
        : (
            supportedLocales[0] ?? "zh-CN"
        );

    const [savedNotes, setSavedNotes] = useState<Record<string, string>>({});
    const [drafts, setDrafts] = useState<Record<string, string>>({});
    const [locale, setLocale] = useState(initialLocale);
    const [mode, setMode] = useState<"write" | "preview">("write");
    const [previewHtml, setPreviewHtml] = useState<string | null>(null);
    const [previewing, setPreviewing] = useState(false);
    const [loaded, setLoaded] = useState(false);
    const [pending, setPending] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const localeItems = SUPPORTED_LOCALES.filter((item) =>
        supportedLocales.includes(item.code),
    );
    const currentLocaleItem = localeItems.find((item) => item.code === locale);
    const savedValue = savedNotes[locale] ?? "";
    const value = drafts[locale] ?? savedValue;
    const isDirty = loaded && value !== savedValue;

    const filledCount = localeItems.filter((item) =>
        Boolean((
            savedNotes[item.code] ?? ""
        ).trim()),
    ).length;

    useEffect(() => {
        onCoverageChange?.({
            loaded,
            filledCount,
            totalCount: localeItems.length,
            defaultFilled: Boolean((
                savedNotes[defaultLocale] ?? ""
            ).trim()),
        });
    }, [defaultLocale, filledCount, loaded, localeItems.length, onCoverageChange, savedNotes]);

    useEffect(() => {
        let cancelled = false;
        void apiFetch<{ items: Note[] }>(
            `/api/v3/organizations/${organizationId}/projects/${projectId}/releases/${releaseId}/notes`,
        ).then((result) => {
            if (cancelled) {
                return;
            }
            const next: Record<string, string> = {};
            for (const item of result.items) {
                next[item.locale] = item.notesMarkdown;
            }
            setSavedNotes(next);
            setDrafts(next);
            setLoaded(true);
        }).catch(() => {
            if (!cancelled) {
                setLoaded(true);
            }
        });
        return () => {
            cancelled = true;
        };
    }, [organizationId, projectId, releaseId]);

    async function loadPreview(markdown: string) {
        if (!markdown.trim()) {
            setPreviewHtml("");
            setMode("preview");
            return;
        }
        setPreviewing(true);
        setError(null);
        try {
            const result = await apiFetch<{ html: string }>(
                `/api/v3/organizations/${organizationId}/projects/${projectId}/announcements/preview`,
                { method: "POST", body: JSON.stringify({ bodyMarkdown: markdown }) },
            );
            setPreviewHtml(result.html);
            setMode("preview");
        } catch (previewError) {
            setError(localizeApiError(previewError, tApiErrors, t("notesPreviewFailed")));
        } finally {
            setPreviewing(false);
        }
    }

    async function save() {
        if (pending || !isDirty) {
            return;
        }
        setPending(true);
        setError(null);
        try {
            await apiFetch(
                `/api/v3/organizations/${organizationId}/projects/${projectId}/releases/${releaseId}/notes/${locale}`,
                { method: "PUT", body: JSON.stringify({ notesMarkdown: value }) },
            );
            setSavedNotes((current) => (
                { ...current, [locale]: value }
            ));
            setDrafts((current) => (
                { ...current, [locale]: value }
            ));
            showFlash(t("notesSavedFlash"), "success");
        } catch (saveError) {
            setError(localizeApiError(saveError, tApiErrors, t("notesSaveFailed")));
        } finally {
            setPending(false);
        }
    }

    function discardCurrent() {
        setDrafts((current) => (
            { ...current, [locale]: savedValue }
        ));
        setMode("write");
        setPreviewHtml(null);
        setError(null);
    }

    return (
        <section className="gh-box" id="release-notes">
            <div className="gh-box-header">
                <span className="gh-box-title">
                    <NoteIcon size={16}/>
                    <span>{t("notesTitle")}</span>
                    <CounterLabel>
                        {filledCount}/{localeItems.length}
                    </CounterLabel>
                    {isDirty
                        ? <Label variant="attention">{t("notesUnsaved")}</Label>
                        : savedValue.trim()
                            ? <Label variant="success">{t("notesSaved")}</Label>
                            : <Label variant="secondary">{t("notesPending")}</Label>}
                </span>
                <ActionMenu>
                    <ActionMenu.Button
                        size="small"
                        leadingVisual={GlobeIcon}
                        disabled={pending}
                        aria-label={t("notesSwitchLocaleAriaLabel")}
                    >
                        {currentLocaleItem?.label ?? locale}
                        {locale === defaultLocale
                            ? t("notesDefaultTag")
                            : ""}
                    </ActionMenu.Button>
                    <ActionMenu.Overlay width="medium" maxHeight="large">
                        <ActionList selectionVariant="single">
                            <ActionList.Group>
                                <ActionList.GroupHeading>
                                    {t("notesSelectLocaleHeading", {
                                        filled: filledCount,
                                        total: localeItems.length,
                                    })}
                                </ActionList.GroupHeading>
                                {localeItems.map((item) => {
                                    const selected = item.code === locale;
                                    const itemSaved = savedNotes[item.code] ?? "";
                                    const itemDraft = drafts[item.code] ?? itemSaved;
                                    const itemDirty = loaded && itemDraft !== itemSaved;
                                    const hasNote = Boolean(itemSaved.trim());
                                    return (
                                        <ActionList.Item
                                            key={item.code}
                                            selected={selected}
                                            onSelect={() => {
                                                setLocale(item.code);
                                                setMode("write");
                                                setPreviewHtml(null);
                                                setError(null);
                                            }}
                                        >
                                            <span>
                                                {item.label}
                                                {item.code === defaultLocale
                                                    ? t("notesDefaultDot")
                                                    : ""}
                                            </span>
                                            <ActionList.Description variant="block">
                                                {item.code}
                                            </ActionList.Description>
                                            <ActionList.TrailingVisual>
                                                {itemDirty
                                                    ? <Label
                                                        variant="attention">{t("notesUnsaved")}</Label>
                                                    : hasNote
                                                        ? <CheckIcon size={14}
                                                                     fill="var(--fgColor-success)"/>
                                                        : (
                                                            <Text size="small" style={{
                                                                color: "var(--fgColor-muted)",
                                                                fontSize: 11,
                                                            }}>
                                                                {t("notesPending")}
                                                            </Text>
                                                        )}
                                            </ActionList.TrailingVisual>
                                        </ActionList.Item>
                                    );
                                })}
                            </ActionList.Group>
                        </ActionList>
                    </ActionMenu.Overlay>
                </ActionMenu>
            </div>

            <div className="gh-composer-toolbar">
                <SegmentedControl aria-label={t("notesModeAriaLabel")} size="small">
                    <SegmentedControl.Button
                        selected={mode === "write"}
                        onClick={() => setMode("write")}
                    >
                        {t("modeWrite")}
                    </SegmentedControl.Button>
                    <SegmentedControl.Button
                        selected={mode === "preview"}
                        onClick={() => {
                            void loadPreview(value);
                        }}
                    >
                        {previewing
                            ? t("modePreviewing")
                            : t("modePreview")}
                    </SegmentedControl.Button>
                </SegmentedControl>
                <Text size="small" style={{ color: "var(--fgColor-muted)" }}>
                    {t("notesClientHint", {
                        label: currentLocaleItem?.label ?? locale,
                        code: locale,
                    })}
                </Text>
            </div>

            {error
                ? (
                    <div className="gh-box-body" style={{ paddingBottom: 0 }}>
                        <Banner variant="critical" title={error} onDismiss={() => setError(null)}/>
                    </div>
                )
                : null}

            <div className="gh-md-composer-body">
                {mode === "write"
                    ? (
                        <textarea
                            className="gh-md-textarea"
                            rows={8}
                            aria-label={t("notesTextareaAriaLabel")}
                            value={value}
                            disabled={!canManage || pending}
                            onChange={(event) => {
                                const nextValue = event.target.value;
                                setDrafts((current) => (
                                    { ...current, [locale]: nextValue }
                                ));
                            }}
                            placeholder={t("notesTextareaPlaceholder")}
                        />
                    )
                    : previewHtml
                        ? (
                            <div
                                className="gh-md-preview-pane markdown-body"
                                dangerouslySetInnerHTML={{ __html: previewHtml }}
                            />
                        )
                        : (
                            <div
                                className="gh-md-preview-pane"
                                style={{ color: "var(--fgColor-muted)", fontSize: 13 }}
                            >
                                {t("notesPreviewEmpty")}
                            </div>
                        )}
            </div>

            <div className="gh-box-footer">
                <Text size="small" style={{ color: "var(--fgColor-muted)" }}>
                    {isDirty
                        ? t("notesFooterDirty", { count: value.length })
                        : t("notesFooterClean", { count: value.length })}
                </Text>
                {canManage
                    ? (
                        <div style={{ display: "inline-flex", gap: 8, flexWrap: "wrap" }}>
                            {isDirty
                                ? (
                                    <Button
                                        size="small"
                                        variant="default"
                                        onClick={discardCurrent}
                                        disabled={pending}
                                    >
                                        {t("notesDiscardButton")}
                                    </Button>
                                )
                                : null}
                            <Button
                                variant="primary"
                                size="small"
                                onClick={() => void save()}
                                disabled={pending || !isDirty}
                                loading={pending}
                            >
                                {t("notesSaveButton")}
                            </Button>
                        </div>
                    )
                    : null}
            </div>
        </section>
    );
}
