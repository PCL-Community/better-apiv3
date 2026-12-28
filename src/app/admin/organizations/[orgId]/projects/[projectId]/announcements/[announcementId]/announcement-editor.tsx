"use client";

import { ConfirmDialog } from "@/components/admin/confirm-dialog";
import { DialogOptionRow } from "@/components/admin/dialog-option-row";
import { useFlash } from "@/components/admin/flash";
import { useFormError } from "@/components/admin/use-form-error";
import { localizeApiError } from "@/i18n/errors";
import { getLocaleLabel } from "@/infrastructure/i18n/locales";
import { ApiClientError, apiFetch } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import type { AnnouncementAction, AnnouncementDetailDto } from "@/modules/announcements/schemas";
import { packageFormatPattern } from "@/modules/projects/identifiers";
import { packagePresets } from "@/modules/projects/packages";
import {
    AlertIcon,
    CheckCircleIcon,
    CheckIcon,
    ClockIcon,
    CopyIcon,
    GlobeIcon,
    LinkIcon,
    NoteIcon,
    PlusIcon,
    SlidersIcon,
    TrashIcon,
    XCircleIcon,
} from "@primer/octicons-react";
import {
    Banner,
    Button,
    Dialog,
    FormControl,
    IconButton,
    Label,
    SegmentedControl,
    Select,
    Text,
    TextInput,
} from "@primer/react";
import { useLocale, useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import React, { useEffect, useRef, useState, useSyncExternalStore } from "react";

const emptySubscribe = () => () => {};

function toLocalInput(value: string | null): string {
    if (!value) {
        return "";
    }
    const date = new Date(value);
    const offset = date.getTimezoneOffset() * 60_000;
    return new Date(date.getTime() - offset).toISOString().slice(0, 16);
}

function fromLocalInput(value: string): string | null {
    return value ? new Date(value).toISOString() : null;
}

const platformScopeValues = ["windows", "linux", "macos"] as const;

type AnnouncementField =
    | "title"
    | "bodyMarkdown"
    | "endsAt"
    | "scopeChannels"
    | "scopePlatforms"
    | "scopePackages"
    | `actions.${number}.label`
    | `actions.${number}.url`;

const PLATFORM_SCOPE_LABELS: Record<(typeof platformScopeValues)[number], string> = {
    windows: "Windows",
    linux: "Linux",
    macos: "macOS",
};

function parseList(value: string): string[] {
    return value
        .split(",")
        .map((item) => item.trim())
        .filter(Boolean);
}

function toggleListToken(raw: string, token: string): string {
    const items = parseList(raw);
    const next = items.includes(token) ? items.filter((item) => item !== token) : [...items, token];
    return next.join(", ");
}

function ChecklistItem({ ok, children }: { ok: boolean; children: React.ReactNode }) {
    return (
        <span
            className="gh-checklist-item"
            data-ok={ok ? "true" : "false"}
        >
            {ok ? <CheckCircleIcon size={15} /> : <XCircleIcon size={15} />}
            <span>{children}</span>
        </span>
    );
}

export function AnnouncementEditor({
    organizationId,
    projectId,
    defaultLocale,
    supportedLocales,
    availableChannels,
    initialAnnouncement,
    initialLocale,
    canEdit,
    canPublish,
    canArchive,
    canDeleteDraft,
}: {
    organizationId: string;
    projectId: string;
    defaultLocale: string;
    supportedLocales: string[];
    availableChannels: string[];
    initialAnnouncement: AnnouncementDetailDto;
    initialLocale: string;
    canEdit: boolean;
    canPublish: boolean;
    canArchive: boolean;
    canDeleteDraft: boolean;
}) {
    const t = useTranslations("Announcements");
    const tCommon = useTranslations("Common");
    const tApiErrors = useTranslations("ApiErrors");
    const uiLocale = useLocale();
    const router = useRouter();
    const { showFlash } = useFlash();
    const initialTranslation = initialAnnouncement.translations.find(
        (translation) => translation.locale === initialLocale,
    );

    const [detail, setDetail] = useState(initialAnnouncement);
    const [activeLocale, setActiveLocale] = useState(initialLocale);
    const [title, setTitle] = useState(initialTranslation?.title ?? "");
    const [bodyMarkdown, setBodyMarkdown] = useState(initialTranslation?.bodyMarkdown ?? "");
    const [actions, setActions] = useState<AnnouncementAction[]>(initialTranslation?.actions ?? []);
    const [reviewed, setReviewed] = useState(
        initialTranslation ? initialTranslation.reviewedAt !== null : true,
    );
    const [pinned, setPinned] = useState(initialAnnouncement.pinned);
    const isClient = useSyncExternalStore(
        emptySubscribe,
        () => true,
        () => false,
    );
    const [startsAtDraft, setStartsAt] = useState<string | null>(null);
    const [endsAtDraft, setEndsAt] = useState<string | null>(null);
    const startsAt = startsAtDraft ?? (isClient ? toLocalInput(detail.startsAt) : "");
    const endsAt = endsAtDraft ?? (isClient ? toLocalInput(detail.endsAt) : "");
    const [scopeChannels, setScopeChannels] = useState(
        initialAnnouncement.scopeChannels.join(", "),
    );
    const [scopePlatforms, setScopePlatforms] = useState(
        initialAnnouncement.scopePlatforms.join(", "),
    );
    const [scopePackages, setScopePackages] = useState(
        initialAnnouncement.scopePackages.join(", "),
    );
    const [previewMode, setPreviewMode] = useState<"write" | "preview">("write");
    const [previewHtml, setPreviewHtml] = useState<string | null>(null);
    const [translationDirty, setTranslationDirty] = useState(false);
    const [metaDirty, setMetaDirty] = useState(false);
    const [pending, setPending] = useState(false);
    const readOnly = !isClient || !canEdit || pending;
    const [publishOpen, setPublishOpen] = useState(false);
    const [publishRowVersion, setPublishRowVersion] = useState<number | null>(null);
    const [publishDetail, setPublishDetail] = useState<AnnouncementDetailDto | null>(null);
    const [archiveOpen, setArchiveOpen] = useState(false);
    const [removeTranslation, setRemoveTranslation] = useState(false);
    const [deleteOpen, setDeleteOpen] = useState(false);
    const [pendingLocale, setPendingLocale] = useState<string | null>(null);
    const [pendingNavigation, setPendingNavigation] = useState<
        | { href: string }
        | {
              delta: number;
          }
        | null
    >(null);
    const { formRef, error, fieldError, clearFieldError, setError } =
        useFormError<AnnouncementField>();
    const allowNavigationRef = useRef(false);

    const dirty = translationDirty || metaDirty;
    const channelScope = parseList(scopeChannels);
    const invalidChannels = channelScope.filter((channel) => !availableChannels.includes(channel));
    const invalidPlatforms = parseList(scopePlatforms).filter(
        (platform) =>
            !platformScopeValues.includes(platform as (typeof platformScopeValues)[number]),
    );
    const activeTranslation = detail.translations.find((item) => item.locale === activeLocale);
    const defaultTranslation = detail.translations.find((item) => item.locale === defaultLocale);
    const defaultTitle = defaultTranslation?.title ?? "";
    const defaultBody = defaultTranslation?.bodyMarkdown ?? "";
    const availableLocales = new Set(detail.translations.map((item) => item.locale));
    const stateLabel =
        detail.state === "published"
            ? t("statePublished")
            : detail.state === "archived"
              ? t("stateArchived")
              : t("stateDraft");

    useEffect(() => {
        if (!dirty) {
            allowNavigationRef.current = false;
            return;
        }

        function beforeUnload(event: BeforeUnloadEvent) {
            if (allowNavigationRef.current) {
                return;
            }
            event.preventDefault();
            event.returnValue = "";
        }

        function intercept(event: MouseEvent) {
            if (
                allowNavigationRef.current
                || event.defaultPrevented
                || event.button !== 0
                || event.metaKey
                || event.ctrlKey
                || event.shiftKey
                || event.altKey
            ) {
                return;
            }
            const anchor = event.target instanceof Element ? event.target.closest("a[href]") : null;
            if (
                !(anchor instanceof HTMLAnchorElement)
                || (anchor.target && anchor.target !== "_self")
                || anchor.hasAttribute("download")
            ) {
                return;
            }
            const url = new URL(anchor.href);
            if (
                url.origin !== location.origin
                || !/^\/admin(?:\/|$)/.test(url.pathname)
                || (url.pathname === location.pathname && url.search === location.search)
            ) {
                return;
            }
            event.preventDefault();
            if (!pending) {
                setPendingNavigation({ href: url.pathname + url.search + url.hash });
            }
        }

        const navigation =
            "navigation" in window && window.navigation instanceof EventTarget
                ? (window.navigation as EventTarget & { currentEntry: { index: number } | null })
                : null;

        function traverse(event: Event) {
            if (
                allowNavigationRef.current
                || event.defaultPrevented
                || !event.cancelable
                || !("navigationType" in event)
                || event.navigationType !== "traverse"
                || !("destination" in event)
                || !navigation?.currentEntry
            ) {
                return;
            }
            const destination = event.destination as {
                url: string | null;
                sameDocument: boolean;
                index: number;
            };
            if (!destination.sameDocument || !destination.url) {
                return;
            }
            const url = new URL(destination.url);
            const delta = destination.index - navigation.currentEntry.index;
            if (!delta || (url.pathname === location.pathname && url.search === location.search)) {
                return;
            }
            event.preventDefault();
            if (!pending) {
                setPendingNavigation({ delta });
            }
        }

        window.addEventListener("beforeunload", beforeUnload);
        document.addEventListener("click", intercept, true);
        navigation?.addEventListener("navigate", traverse);
        return () => {
            window.removeEventListener("beforeunload", beforeUnload);
            document.removeEventListener("click", intercept, true);
            navigation?.removeEventListener("navigate", traverse);
        };
    }, [dirty, pending]);

    function applyLocale(locale: string, source: AnnouncementDetailDto) {
        const translation = source.translations.find((item) => item.locale === locale);
        setError(null);
        setActiveLocale(locale);
        setTitle(translation?.title ?? "");
        setBodyMarkdown(translation?.bodyMarkdown ?? "");
        setActions(translation?.actions ?? []);
        setReviewed(translation ? translation.reviewedAt !== null : true);
        setPreviewMode("write");
        setPreviewHtml(null);
        setTranslationDirty(false);
    }

    function requestLocale(locale: string) {
        if (locale === activeLocale) {
            return;
        }
        if (dirty) {
            setPendingLocale(locale);
            return;
        }
        applyLocale(locale, detail);
    }

    async function saveAndSwitchLocale() {
        if (!pendingLocale) {
            return;
        }
        const saved = await saveAll();
        if (!saved) {
            return;
        }
        applyLocale(pendingLocale, saved);
        setPendingLocale(null);
    }

    function discardAndSwitchLocale() {
        if (!pendingLocale) {
            return;
        }
        applyMetadata(detail);
        applyLocale(pendingLocale, detail);
        setPendingLocale(null);
        setError(null);
    }

    function applyMetadata(updated: AnnouncementDetailDto) {
        setDetail(updated);
        setPinned(updated.pinned);
        setStartsAt(null);
        setEndsAt(null);
        setScopeChannels(updated.scopeChannels.join(", "));
        setScopePlatforms(updated.scopePlatforms.join(", "));
        setScopePackages(updated.scopePackages.join(", "));
        setMetaDirty(false);
    }

    function applyTranslation(updated: AnnouncementDetailDto) {
        setDetail(updated);
        const translation = updated.translations.find((item) => item.locale === activeLocale);
        setTitle(translation?.title ?? "");
        setBodyMarkdown(translation?.bodyMarkdown ?? "");
        setActions(translation?.actions ?? []);
        setReviewed(translation ? translation.reviewedAt !== null : true);
        setTranslationDirty(false);
        if ((translation?.bodyMarkdown ?? "") !== bodyMarkdown) {
            setPreviewMode("write");
            setPreviewHtml(null);
        }
    }

    function friendlyError(submitError: unknown, fallback: string): string {
        if (submitError instanceof ApiClientError && submitError.code === "ROW_VERSION_CONFLICT") {
            return t("rowVersionConflict");
        }
        if (submitError instanceof Error && /ROW_VERSION|row version/i.test(submitError.message)) {
            return t("rowVersionConflict");
        }
        return localizeApiError(submitError, tApiErrors, fallback);
    }

    function rejectField(field: AnnouncementField, message: string) {
        setPendingLocale(null);
        setPendingNavigation(null);
        setError(message, field);
        return null;
    }

    async function saveAll(): Promise<AnnouncementDetailDto | null> {
        if (!canEdit || pending) {
            return null;
        }
        if (!dirty) {
            return detail;
        }
        if (translationDirty) {
            if (!title.trim()) {
                return rejectField("title", t("titleRequired"));
            }
            if (!bodyMarkdown.trim()) {
                setPreviewMode("write");
                return rejectField("bodyMarkdown", t("bodyRequired"));
            }
            for (const [index, action] of actions.entries()) {
                const label = action.label.trim();
                const url = action.url.trim();
                if (!label && !url) {
                    continue;
                }
                if (!label) {
                    return rejectField(`actions.${index}.label`, t("actionLabelRequired"));
                }
                if (!url.startsWith("https://") || !URL.canParse(url)) {
                    return rejectField(`actions.${index}.url`, t("actionUrlInvalid"));
                }
            }
        }
        if (metaDirty && timeInvalid) {
            return rejectField("endsAt", t("endsAtInvalid"));
        }
        if (metaDirty && invalidChannels.length > 0) {
            return rejectField(
                "scopeChannels",
                t("invalidChannelsError", {
                    channels: invalidChannels.join(t("listSeparator")),
                }),
            );
        }
        if (metaDirty && channelScope.length > 20) {
            return rejectField("scopeChannels", t("channelLimit"));
        }
        if (metaDirty && invalidPlatforms.length > 0) {
            return rejectField(
                "scopePlatforms",
                t("invalidPlatformsError", {
                    platforms: platformScopeValues.join(t("listSeparator")),
                }),
            );
        }
        const packages = parseList(scopePackages);
        if (metaDirty && packages.length > 20) {
            return rejectField("scopePackages", t("packageLimit"));
        }
        if (metaDirty && packages.some((value) => !packageFormatPattern.test(value))) {
            return rejectField("scopePackages", t("packageInvalid"));
        }
        setPending(true);
        setError(null);
        try {
            const current = await apiFetch<AnnouncementDetailDto>(
                `/api/v3/organizations/${organizationId}/projects/${projectId}/announcements/${detail.id}`,
                {
                    method: "PATCH",
                    body: JSON.stringify({
                        rowVersion: detail.rowVersion,
                        ...(metaDirty && {
                            pinned,
                            startsAt:
                                startsAtDraft === null ? undefined : fromLocalInput(startsAtDraft),
                            endsAt: endsAtDraft === null ? undefined : fromLocalInput(endsAtDraft),
                            scopeChannels: channelScope,
                            scopePlatforms: parseList(scopePlatforms),
                            scopePackages: packages,
                        }),
                        translation: translationDirty
                            ? {
                                  locale: activeLocale,
                                  title: title.trim(),
                                  bodyMarkdown,
                                  actions: actions
                                      .filter((action) => action.label.trim() || action.url.trim())
                                      .map((action) => ({ ...action, url: action.url.trim() })),
                                  reviewed,
                              }
                            : undefined,
                    }),
                },
            );
            applyMetadata(current);
            applyTranslation(current);
            showFlash(t("savedFlash"), "success");
            router.refresh();
            return current;
        } catch (submitError) {
            const reason = friendlyError(submitError, t("saveFailed"));
            if (submitError instanceof ApiClientError) {
                if (submitError.code === "INVALID_TIME_WINDOW") {
                    return rejectField("endsAt", t("endsAtInvalid"));
                }
                if (submitError.code === "INVALID_CHANNEL_SCOPE") {
                    return rejectField("scopeChannels", reason);
                }
            }
            setError(
                submitError instanceof ApiClientError && [400, 422].includes(submitError.status)
                    ? t("saveRejected", { reason })
                    : reason,
            );
            return null;
        } finally {
            setPending(false);
        }
    }

    async function openPublish() {
        if (pending) {
            return;
        }
        setError(null);
        let current = detail;
        if (dirty) {
            const saved = await saveAll();
            if (!saved) {
                return;
            }
            current = saved;
        }
        const translation = current.translations.find((item) => item.locale === defaultLocale);
        if (!translation?.title.trim() || !translation.bodyMarkdown.trim()) {
            setError(t("publishMissingDefaultError"));
            return;
        }
        if (startsAt && endsAt && new Date(endsAt) <= new Date(startsAt)) {
            setError(t("publishInvalidWindowError"));
            return;
        }
        setPublishRowVersion(current.rowVersion);
        setPublishDetail(current);
        setPublishOpen(true);
    }

    async function transition(action: "publish" | "archive", rowVersion: number) {
        if (pending) {
            return;
        }
        setPending(true);
        setError(null);
        try {
            const updated = await apiFetch<AnnouncementDetailDto>(
                `/api/v3/organizations/${organizationId}/projects/${projectId}/announcements/${detail.id}/${action}`,
                {
                    method: "POST",
                    body: JSON.stringify({ rowVersion }),
                },
            );
            setDetail(updated);
            setPublishOpen(false);
            setArchiveOpen(false);
            setPublishRowVersion(null);
            setPublishDetail(null);
            showFlash(action === "publish" ? t("publishedFlash") : t("archivedFlash"), "success");
            router.refresh();
        } catch (submitError) {
            setError(friendlyError(submitError, t("actionFailed")));
        } finally {
            setPending(false);
        }
    }

    async function deleteTranslation() {
        if (pending || dirty || !activeTranslation || activeLocale === defaultLocale) {
            return;
        }
        setPending(true);
        setError(null);
        try {
            await apiFetch(
                `/api/v3/organizations/${organizationId}/projects/${projectId}/announcements/${detail.id}`
                    + `/translations/${activeLocale}?rowVersion=${detail.rowVersion}`,
                { method: "DELETE" },
            );
            const updated = {
                ...detail,
                rowVersion: detail.rowVersion + 1,
                translations: detail.translations.filter((item) => item.locale !== activeLocale),
            };
            setDetail(updated);
            applyLocale(activeLocale, updated);
            showFlash(t("translationDeleted", { code: activeLocale }), "success");
            router.refresh();
        } catch (submitError) {
            setError(friendlyError(submitError, t("deleteFailed")));
        } finally {
            setPending(false);
            setRemoveTranslation(false);
        }
    }

    async function deleteDraft() {
        if (pending) {
            return;
        }
        setPending(true);
        setError(null);
        try {
            await apiFetch(
                `/api/v3/organizations/${organizationId}/projects/${projectId}/announcements/${detail.id}?rowVersion=${detail.rowVersion}`,
                { method: "DELETE" },
            );
            allowNavigationRef.current = true;
            router.replace(
                `/admin/organizations/${organizationId}/projects/${projectId}/announcements`,
            );
            router.refresh();
        } catch (submitError) {
            setError(localizeApiError(submitError, tApiErrors, t("deleteFailed")));
        } finally {
            setPending(false);
        }
    }

    function proceedWithNavigation() {
        if (!pendingNavigation) {
            return;
        }
        allowNavigationRef.current = true;
        const target = pendingNavigation;
        setPendingNavigation(null);
        if ("delta" in target) {
            window.history.go(target.delta);
        } else {
            router.push(target.href);
        }
    }

    async function saveAndNavigate() {
        if (pendingNavigation && (await saveAll())) {
            proceedWithNavigation();
        }
    }

    function copyDefault() {
        if (!defaultTranslation || readOnly || translationDirty) {
            return;
        }
        setTitle(defaultTranslation.title);
        setBodyMarkdown(defaultTranslation.bodyMarkdown);
        setActions(defaultTranslation.actions.map((action) => ({ ...action })));
        setReviewed(false);
        setTranslationDirty(true);
        setPreviewMode("write");
        setPreviewHtml(null);
        setError(null);
        showFlash(t("copiedFromDefaultFlash"), "success");
    }

    async function preview() {
        setPending(true);
        setError(null);
        try {
            const result = await apiFetch<{ html: string }>(
                `/api/v3/organizations/${organizationId}/projects/${projectId}/announcements/preview`,
                { method: "POST", body: JSON.stringify({ bodyMarkdown }) },
            );
            setPreviewHtml(result.html);
            setPreviewMode("preview");
        } catch (submitError) {
            setError(localizeApiError(submitError, tApiErrors, t("previewFailed")));
        } finally {
            setPending(false);
        }
    }

    const timeInvalid = Boolean(startsAt && endsAt && new Date(endsAt) <= new Date(startsAt));
    const checklistTitle = activeLocale === defaultLocale ? title : defaultTitle;
    const checklistBody = activeLocale === defaultLocale ? bodyMarkdown : defaultBody;
    const canAttemptPublish =
        Boolean(defaultTranslation?.title.trim() && defaultTranslation.bodyMarkdown.trim())
        || (activeLocale === defaultLocale
            && Boolean(title.trim())
            && Boolean(bodyMarkdown.trim()));
    const publishTranslation = (publishDetail ?? detail).translations.find(
        (item) => item.locale === defaultLocale,
    );

    const selectedPlatformSet = new Set(parseList(scopePlatforms));
    const selectedChannelSet = new Set(channelScope);
    const channelOptions = [...invalidChannels, ...availableChannels];
    const selectedPackageSet = new Set(parseList(scopePackages));
    const presets = platformScopeValues.flatMap((platform) =>
        selectedPlatformSet.size === 0 || selectedPlatformSet.has(platform)
            ? packagePresets[platform]
            : packagePresets[platform].filter((name) => selectedPackageSet.has(name)),
    );

    function actionInput(action: AnnouncementAction, index: number, key: "label" | "url") {
        const field: AnnouncementField = `actions.${index}.${key}`;
        const label = key === "label";
        return (
            <FormControl disabled={readOnly}>
                <FormControl.Label visuallyHidden>
                    {t(label ? "actionLabel" : "actionUrl", { number: index + 1 })}
                </FormControl.Label>
                <TextInput
                    block
                    name={field}
                    value={action[key]}
                    leadingVisual={label ? undefined : LinkIcon}
                    maxLength={label ? 40 : undefined}
                    placeholder={label ? t("actionLabelPlaceholder") : "https://example.com"}
                    onChange={(event) => {
                        const next = [...actions];
                        next[index] = { ...action, [key]: event.target.value };
                        setActions(next);
                        clearFieldError(field);
                        setTranslationDirty(true);
                    }}
                />
                {fieldError(field) && (
                    <FormControl.Validation variant="error">
                        {fieldError(field)}
                    </FormControl.Validation>
                )}
            </FormControl>
        );
    }

    return (
        <div
            style={{ display: "grid", gap: 16 }}
            ref={formRef}
        >
            <div className="gh-editor-bar">
                <div className="gh-editor-bar-meta">
                    <Label
                        variant={
                            detail.state === "published"
                                ? "success"
                                : detail.state === "archived"
                                  ? "secondary"
                                  : "attention"
                        }
                    >
                        {stateLabel}
                    </Label>
                    {dirty ? (
                        <Label variant="attention">{t("unsavedChanges")}</Label>
                    ) : (
                        <Text
                            size="small"
                            style={{ color: "var(--fgColor-muted)" }}
                        >
                            {t("allChangesSaved")}
                        </Text>
                    )}
                    {detail.publishedAt ? (
                        <Text
                            size="small"
                            style={{ color: "var(--fgColor-muted)" }}
                        >
                            {t("publishedAt", {
                                time: formatDateTime(detail.publishedAt, uiLocale),
                            })}
                        </Text>
                    ) : null}
                </div>
                <div className="gh-editor-bar-actions">
                    {canEdit ? (
                        <Button
                            size="small"
                            onClick={() => {
                                void saveAll();
                            }}
                            loading={pending}
                            disabled={!dirty}
                        >
                            {t("saveButton")}
                        </Button>
                    ) : null}
                    {canPublish ? (
                        <Button
                            size="small"
                            variant="primary"
                            onClick={() => {
                                void openPublish();
                            }}
                            disabled={pending || !canAttemptPublish}
                        >
                            {t("publishButton")}
                        </Button>
                    ) : null}
                </div>
            </div>

            {error
                && !publishOpen
                && !archiveOpen
                && !deleteOpen
                && !pendingLocale
                && !pendingNavigation && (
                    <div
                        role="alert"
                        tabIndex={-1}
                    >
                        <Banner
                            variant="critical"
                            title={error}
                            onDismiss={() => setError(null)}
                        />
                    </div>
                )}

            <div className="announcement-editor-grid">
                <div style={{ display: "grid", gap: 16 }}>
                    <section className="gh-box">
                        <div className="gh-box-header">
                            <span className="gh-box-title">
                                <NoteIcon size={16} />
                                <span>{t("contentTitle")}</span>
                                {activeLocale === defaultLocale ? (
                                    <Label variant="accent">{t("sourceLocaleBadge")}</Label>
                                ) : activeTranslation ? (
                                    <Label variant="success">{t("translatedBadge")}</Label>
                                ) : (
                                    <Label variant="danger">{t("missingTranslationBadge")}</Label>
                                )}
                            </span>
                            {activeLocale !== defaultLocale && canEdit ? (
                                <Button
                                    size="small"
                                    leadingVisual={CopyIcon}
                                    onClick={copyDefault}
                                    disabled={readOnly || !defaultTranslation || translationDirty}
                                >
                                    {t("copyFromDefaultButton")}
                                </Button>
                            ) : null}
                        </div>

                        <div className="gh-box-body">
                            <FormControl disabled={!isClient || pending}>
                                <FormControl.Label>{t("languageLabel")}</FormControl.Label>
                                <Select
                                    block
                                    value={activeLocale}
                                    onChange={(event) => requestLocale(event.target.value)}
                                >
                                    {supportedLocales.map((locale) => (
                                        <Select.Option
                                            key={locale}
                                            value={locale}
                                        >
                                            {getLocaleLabel(locale)} ({locale})
                                            {locale === defaultLocale
                                                ? t("optionSourceSuffix")
                                                : ""}
                                            {!availableLocales.has(locale)
                                                ? t("optionMissingSuffix")
                                                : ""}
                                        </Select.Option>
                                    ))}
                                </Select>
                            </FormControl>

                            {!activeTranslation ? (
                                activeLocale === defaultLocale ? (
                                    <Banner
                                        variant="info"
                                        title={t("bannerFillDefaultTitle")}
                                        description={t("bannerFillDefaultDesc")}
                                    />
                                ) : (
                                    <Banner
                                        variant="warning"
                                        title={t("bannerUntranslatedTitle")}
                                        description={
                                            canEdit ? t("bannerUntranslatedDesc") : undefined
                                        }
                                    />
                                )
                            ) : activeTranslation.stale ? (
                                <Banner
                                    variant="warning"
                                    title={t("bannerStaleTitle")}
                                    description={t("bannerStaleDesc")}
                                />
                            ) : null}

                            <FormControl disabled={readOnly}>
                                <FormControl.Label>{t("titleLabel")}</FormControl.Label>
                                <TextInput
                                    block
                                    name="title"
                                    value={title}
                                    maxLength={120}
                                    placeholder={t("titlePlaceholder")}
                                    onChange={(event) => {
                                        setTitle(event.target.value);
                                        clearFieldError("title");
                                        setTranslationDirty(true);
                                    }}
                                />
                                {fieldError("title") && (
                                    <FormControl.Validation variant="error">
                                        {fieldError("title")}
                                    </FormControl.Validation>
                                )}
                                <FormControl.Caption>
                                    {t("titleCountCaption", { count: title.length })}
                                </FormControl.Caption>
                            </FormControl>

                            <div className="gh-md-composer">
                                <div className="gh-md-composer-header">
                                    <Text
                                        size="small"
                                        weight="semibold"
                                    >
                                        {t("bodyLabel")}
                                    </Text>
                                    <SegmentedControl
                                        aria-label={t("bodyModeAriaLabel")}
                                        size="small"
                                    >
                                        <SegmentedControl.Button
                                            selected={previewMode === "write"}
                                            onClick={() => setPreviewMode("write")}
                                        >
                                            {t("modeWrite")}
                                        </SegmentedControl.Button>
                                        <SegmentedControl.Button
                                            selected={previewMode === "preview"}
                                            onClick={() => {
                                                void preview();
                                            }}
                                            disabled={pending || !bodyMarkdown.trim()}
                                        >
                                            {t("modePreview")}
                                        </SegmentedControl.Button>
                                    </SegmentedControl>
                                </div>
                                <div className="gh-md-composer-body">
                                    {fieldError("bodyMarkdown") && (
                                        <FormControl.Validation
                                            variant="error"
                                            id="announcement-body-error"
                                        >
                                            {fieldError("bodyMarkdown")}
                                        </FormControl.Validation>
                                    )}
                                    {previewMode === "write" ? (
                                        <textarea
                                            className="gh-md-textarea"
                                            name="bodyMarkdown"
                                            rows={14}
                                            maxLength={20_000}
                                            aria-label={t("bodyLabel")}
                                            aria-invalid={!!fieldError("bodyMarkdown")}
                                            aria-describedby={
                                                fieldError("bodyMarkdown")
                                                    ? "announcement-body-error"
                                                    : undefined
                                            }
                                            placeholder={t("bodyPlaceholder")}
                                            value={bodyMarkdown}
                                            onChange={(event) => {
                                                setBodyMarkdown(event.target.value);
                                                clearFieldError("bodyMarkdown");
                                                setTranslationDirty(true);
                                            }}
                                            disabled={readOnly}
                                        />
                                    ) : previewHtml ? (
                                        <div
                                            className="gh-md-preview-pane markdown-body"
                                            style={{ minHeight: 280 }}
                                            dangerouslySetInnerHTML={{ __html: previewHtml }}
                                        />
                                    ) : (
                                        <div
                                            className="gh-md-preview-pane"
                                            style={{
                                                alignItems: "center",
                                                color: "var(--fgColor-muted)",
                                                display: "flex",
                                                justifyContent: "center",
                                                minHeight: 280,
                                            }}
                                        >
                                            <Text size="small">{t("bodyPreviewEmpty")}</Text>
                                        </div>
                                    )}
                                </div>
                                <div className="gh-md-composer-footer">
                                    <span>{t("bodyFooterHint")}</span>
                                    <span>{t("charCount", { count: bodyMarkdown.length })}</span>
                                </div>
                            </div>

                            <FormControl disabled={readOnly}>
                                <FormControl.Label>
                                    {t("actionsLabel", { count: actions.length })}
                                </FormControl.Label>
                                <div style={{ display: "grid", gap: 8, width: "100%" }}>
                                    {actions.map((action, index) => (
                                        <div
                                            key={index}
                                            className="gh-action-row"
                                        >
                                            {actionInput(action, index, "label")}
                                            {actionInput(action, index, "url")}
                                            <IconButton
                                                aria-label={t("deleteActionAriaLabel")}
                                                title={t("deleteActionAriaLabel")}
                                                icon={TrashIcon}
                                                variant="invisible"
                                                onClick={() => {
                                                    setActions(
                                                        actions.filter((_, item) => item !== index),
                                                    );
                                                    setError(null);
                                                    setTranslationDirty(true);
                                                }}
                                                disabled={readOnly}
                                            />
                                        </div>
                                    ))}
                                    <div>
                                        <Button
                                            size="small"
                                            leadingVisual={PlusIcon}
                                            onClick={() => {
                                                setActions([...actions, { label: "", url: "" }]);
                                                setTranslationDirty(true);
                                            }}
                                            disabled={readOnly || actions.length >= 3}
                                        >
                                            {t("addActionButton")}
                                        </Button>
                                    </div>
                                </div>
                                <FormControl.Caption>{t("actionsCaption")}</FormControl.Caption>
                            </FormControl>

                            <div className="gh-dialog-option-list">
                                <DialogOptionRow
                                    title={t("reviewedTitle")}
                                    description={t("reviewedDesc")}
                                    checked={reviewed}
                                    disabled={readOnly}
                                    onChange={(checked) => {
                                        setReviewed(checked);
                                        setTranslationDirty(true);
                                    }}
                                />
                            </div>
                        </div>
                    </section>
                </div>

                <aside style={{ display: "grid", gap: 16 }}>
                    <section className="gh-box">
                        <div className="gh-box-header">
                            <span className="gh-box-title">
                                <CheckCircleIcon size={16} />
                                <span>{t("checklistTitle")}</span>
                            </span>
                        </div>
                        <div
                            className="gh-box-body"
                            style={{ gap: 10 }}
                        >
                            <div className="gh-checklist">
                                <ChecklistItem ok={Boolean(defaultTranslation)}>
                                    {t("checklistDefaultCreated")}
                                </ChecklistItem>
                                <ChecklistItem ok={Boolean(checklistTitle.trim())}>
                                    {t("checklistDefaultTitle")}
                                </ChecklistItem>
                                <ChecklistItem ok={Boolean(checklistBody.trim())}>
                                    {t("checklistDefaultBody")}
                                </ChecklistItem>
                                <ChecklistItem ok={!timeInvalid}>
                                    {t("checklistWindowValid")}
                                </ChecklistItem>
                            </div>
                            {dirty ? (
                                <Text
                                    size="small"
                                    style={{ color: "var(--fgColor-muted)" }}
                                >
                                    {t("checklistAutoSaveHint")}
                                </Text>
                            ) : null}
                        </div>
                    </section>

                    <section className="gh-box">
                        <div className="gh-box-header">
                            <span className="gh-box-title">
                                <ClockIcon size={16} />
                                <span>{t("scheduleTitle")}</span>
                            </span>
                            {(startsAt || endsAt) && canEdit ? (
                                <Button
                                    size="small"
                                    variant="invisible"
                                    disabled={pending}
                                    onClick={() => {
                                        setStartsAt("");
                                        setEndsAt("");
                                        clearFieldError("endsAt");
                                        setMetaDirty(true);
                                    }}
                                >
                                    {t("clearScheduleButton")}
                                </Button>
                            ) : null}
                        </div>
                        <div
                            className="gh-box-body"
                            style={{ gap: 12 }}
                        >
                            <FormControl disabled={readOnly}>
                                <FormControl.Label>{t("startsAtLabel")}</FormControl.Label>
                                <TextInput
                                    block
                                    type="datetime-local"
                                    value={startsAt}
                                    onChange={(event) => {
                                        setStartsAt(event.target.value);
                                        clearFieldError("endsAt");
                                        setMetaDirty(true);
                                    }}
                                />
                                <FormControl.Caption>{t("startsAtCaption")}</FormControl.Caption>
                            </FormControl>
                            <FormControl disabled={readOnly}>
                                <FormControl.Label>{t("endsAtLabel")}</FormControl.Label>
                                <TextInput
                                    block
                                    type="datetime-local"
                                    name="endsAt"
                                    value={endsAt}
                                    onChange={(event) => {
                                        setEndsAt(event.target.value);
                                        clearFieldError("endsAt");
                                        setMetaDirty(true);
                                    }}
                                />
                                {timeInvalid || fieldError("endsAt") ? (
                                    <FormControl.Validation variant="error">
                                        {t("endsAtInvalid")}
                                    </FormControl.Validation>
                                ) : (
                                    <FormControl.Caption>{t("endsAtCaption")}</FormControl.Caption>
                                )}
                            </FormControl>
                        </div>
                    </section>

                    <section className="gh-box">
                        <div className="gh-box-header">
                            <span className="gh-box-title">
                                <SlidersIcon size={16} />
                                <span>{t("audienceTitle")}</span>
                            </span>
                        </div>
                        <div
                            className="gh-box-body"
                            style={{ gap: 14 }}
                        >
                            <FormControl disabled={readOnly}>
                                <FormControl.Label>{t("channelScopeLabel")}</FormControl.Label>
                                {channelOptions.length > 0 ? (
                                    <div className="gh-chip-group">
                                        {channelOptions.map((channelSlug) => {
                                            const selected = selectedChannelSet.has(channelSlug);
                                            return (
                                                <button
                                                    key={channelSlug}
                                                    type="button"
                                                    name="scopeChannels"
                                                    aria-pressed={selected}
                                                    className="gh-toggle-chip"
                                                    data-selected={selected ? "true" : undefined}
                                                    disabled={readOnly}
                                                    onClick={() => {
                                                        setScopeChannels((current) =>
                                                            toggleListToken(current, channelSlug),
                                                        );
                                                        clearFieldError("scopeChannels");
                                                        setMetaDirty(true);
                                                    }}
                                                >
                                                    {selected ? <CheckIcon size={12} /> : null}
                                                    <span>{channelSlug}</span>
                                                </button>
                                            );
                                        })}
                                    </div>
                                ) : (
                                    <Text
                                        size="small"
                                        style={{ color: "var(--fgColor-muted)" }}
                                    >
                                        {t("noChannelsAvailable")}
                                    </Text>
                                )}
                                {invalidChannels.length > 0 || fieldError("scopeChannels") ? (
                                    <FormControl.Validation variant="error">
                                        {fieldError("scopeChannels")
                                            ?? t("invalidChannelsError", {
                                                channels: invalidChannels.join(t("listSeparator")),
                                            })}
                                    </FormControl.Validation>
                                ) : (
                                    <FormControl.Caption>
                                        {channelScope.length === 0
                                            ? t("channelScopeAllCaption")
                                            : t("channelScopeSelectedCaption", {
                                                  channels: channelScope.join(t("listSeparator")),
                                              })}
                                    </FormControl.Caption>
                                )}
                            </FormControl>

                            <FormControl disabled={readOnly}>
                                <FormControl.Label>{t("platformScopeLabel")}</FormControl.Label>
                                <div className="gh-chip-group">
                                    {platformScopeValues.map((platform) => {
                                        const selected = selectedPlatformSet.has(platform);
                                        return (
                                            <button
                                                key={platform}
                                                type="button"
                                                name="scopePlatforms"
                                                aria-pressed={selected}
                                                className="gh-toggle-chip"
                                                data-selected={selected ? "true" : undefined}
                                                disabled={readOnly}
                                                onClick={() => {
                                                    setScopePlatforms((current) =>
                                                        toggleListToken(current, platform),
                                                    );
                                                    clearFieldError("scopePlatforms");
                                                    setMetaDirty(true);
                                                }}
                                            >
                                                {selected ? <CheckIcon size={12} /> : null}
                                                <span>{PLATFORM_SCOPE_LABELS[platform]}</span>
                                            </button>
                                        );
                                    })}
                                </div>
                                {invalidPlatforms.length > 0 ? (
                                    <FormControl.Validation variant="error">
                                        {t("invalidPlatformsError", {
                                            platforms: platformScopeValues.join(t("listSeparator")),
                                        })}
                                    </FormControl.Validation>
                                ) : (
                                    <FormControl.Caption>
                                        {selectedPlatformSet.size === 0
                                            ? t("platformScopeAllCaption")
                                            : t("platformScopeSelectedCaption", {
                                                  platforms: Array.from(selectedPlatformSet).join(
                                                      t("listSeparator"),
                                                  ),
                                              })}
                                    </FormControl.Caption>
                                )}
                            </FormControl>

                            <FormControl disabled={readOnly}>
                                <FormControl.Label>{t("packageScopeLabel")}</FormControl.Label>
                                <TextInput
                                    block
                                    name="scopePackages"
                                    value={scopePackages}
                                    placeholder={t("packageScopePlaceholder")}
                                    onChange={(event) => {
                                        setScopePackages(event.target.value);
                                        clearFieldError("scopePackages");
                                        setMetaDirty(true);
                                    }}
                                />
                                {fieldError("scopePackages") && (
                                    <FormControl.Validation variant="error">
                                        {fieldError("scopePackages")}
                                    </FormControl.Validation>
                                )}
                                <div
                                    className="gh-chip-group"
                                    style={{ marginTop: 6 }}
                                >
                                    {presets.map((preset) => {
                                        const selected = selectedPackageSet.has(preset);
                                        return (
                                            <button
                                                key={preset}
                                                type="button"
                                                className="gh-toggle-chip"
                                                data-selected={selected ? "true" : undefined}
                                                disabled={readOnly}
                                                onClick={() => {
                                                    setScopePackages((current) =>
                                                        toggleListToken(current, preset),
                                                    );
                                                    clearFieldError("scopePackages");
                                                    setMetaDirty(true);
                                                }}
                                            >
                                                {selected ? <CheckIcon size={12} /> : null}
                                                <span>{preset}</span>
                                            </button>
                                        );
                                    })}
                                </div>
                            </FormControl>

                            <div className="gh-dialog-option-list">
                                <DialogOptionRow
                                    title={t("pinnedTitle")}
                                    description={t("pinnedDesc")}
                                    checked={pinned}
                                    disabled={readOnly}
                                    onChange={(checked) => {
                                        setPinned(checked);
                                        setMetaDirty(true);
                                    }}
                                />
                            </div>
                        </div>
                    </section>

                    <section className="gh-box">
                        <div className="gh-box-header">
                            <span className="gh-box-title">
                                <GlobeIcon size={16} />
                                <span>{t("coverageTitle")}</span>
                            </span>
                            <Label variant="secondary">
                                {detail.translations.length} / {supportedLocales.length}
                            </Label>
                        </div>
                        <div className="gh-box-list">
                            {supportedLocales.map((locale) => {
                                const translation = detail.translations.find(
                                    (item) => item.locale === locale,
                                );
                                const isActive = locale === activeLocale;
                                return (
                                    <div
                                        key={locale}
                                        className="gh-locale-row"
                                        data-active={isActive ? "true" : undefined}
                                    >
                                        <Button
                                            size="small"
                                            variant="invisible"
                                            onClick={() => requestLocale(locale)}
                                            disabled={pending}
                                        >
                                            {getLocaleLabel(locale)}
                                            {locale === defaultLocale ? t("sourceTagShort") : ""}
                                        </Button>
                                        {!translation ? (
                                            <Label variant="danger">{t("coverageMissing")}</Label>
                                        ) : translation.sourceVersion < detail.sourceVersion ? (
                                            <Label variant="attention">{t("coverageStale")}</Label>
                                        ) : translation.reviewedAt === null ? (
                                            <Label variant="attention">
                                                {t("coverageUnreviewed")}
                                            </Label>
                                        ) : (
                                            <Label variant="success">{t("coverageComplete")}</Label>
                                        )}
                                    </div>
                                );
                            })}
                        </div>
                    </section>

                    {canEdit
                    && ((activeTranslation && activeLocale !== defaultLocale)
                        || canArchive
                        || (canDeleteDraft && detail.state === "draft")) ? (
                        <section className="gh-box gh-danger-box">
                            <div className="gh-box-header">
                                <span className="gh-box-title">
                                    <AlertIcon size={16} />
                                    <span>{t("dangerZoneTitle")}</span>
                                </span>
                            </div>
                            <div className="gh-box-list">
                                {activeTranslation && activeLocale !== defaultLocale && (
                                    <div className="gh-danger-row">
                                        <div className="gh-danger-copy">
                                            <Text
                                                size="small"
                                                weight="semibold"
                                            >
                                                {t("deleteTranslation", { code: activeLocale })}
                                            </Text>
                                            <Text
                                                size="small"
                                                style={{ color: "var(--fgColor-muted)" }}
                                            >
                                                {dirty
                                                    ? t("translationDirty")
                                                    : t("deleteTranslationHint")}
                                            </Text>
                                        </div>
                                        <Button
                                            size="small"
                                            variant="danger"
                                            disabled={pending || dirty}
                                            onClick={() => setRemoveTranslation(true)}
                                        >
                                            {t("deleteTranslationButton")}
                                        </Button>
                                    </div>
                                )}
                                {canArchive ? (
                                    <div className="gh-danger-row">
                                        <div className="gh-danger-copy">
                                            <Text
                                                size="small"
                                                weight="semibold"
                                            >
                                                {t("archiveRowTitle")}
                                            </Text>
                                            <Text
                                                size="small"
                                                style={{ color: "var(--fgColor-muted)" }}
                                            >
                                                {dirty
                                                    ? t("archiveRowDirtyDesc")
                                                    : t("archiveRowDesc")}
                                            </Text>
                                        </div>
                                        <Button
                                            size="small"
                                            variant="danger"
                                            onClick={() => {
                                                setError(null);
                                                setArchiveOpen(true);
                                            }}
                                            disabled={
                                                pending || dirty || detail.state === "archived"
                                            }
                                        >
                                            {t("archiveButton")}
                                        </Button>
                                    </div>
                                ) : null}
                                {canDeleteDraft && detail.state === "draft" ? (
                                    <div className="gh-danger-row">
                                        <div className="gh-danger-copy">
                                            <Text
                                                size="small"
                                                weight="semibold"
                                            >
                                                {t("deleteDraftRowTitle")}
                                            </Text>
                                            <Text
                                                size="small"
                                                style={{ color: "var(--fgColor-muted)" }}
                                            >
                                                {t("deleteDraftRowDesc")}
                                            </Text>
                                        </div>
                                        <Button
                                            size="small"
                                            variant="danger"
                                            onClick={() => {
                                                setError(null);
                                                setDeleteOpen(true);
                                            }}
                                            disabled={pending}
                                        >
                                            {t("deleteDraftButton")}
                                        </Button>
                                    </div>
                                ) : null}
                            </div>
                        </section>
                    ) : null}
                </aside>
            </div>

            {pendingLocale ? (
                <Dialog
                    title={t("switchLocaleDialogTitle")}
                    subtitle={t("switchLocaleDialogSubtitle")}
                    width="medium"
                    onClose={() => {
                        if (!pending) {
                            setPendingLocale(null);
                        }
                    }}
                    footerButtons={[
                        {
                            content: t("continueEditingButton"),
                            onClick: () => setPendingLocale(null),
                            disabled: pending,
                        },
                        {
                            content: t("discardChangesButton"),
                            buttonType: "danger",
                            onClick: discardAndSwitchLocale,
                            disabled: pending,
                        },
                        {
                            content: t("saveAndSwitchButton"),
                            buttonType: "primary",
                            onClick: () => {
                                void saveAndSwitchLocale();
                            },
                            disabled: pending,
                            loading: pending,
                        },
                    ]}
                >
                    <div className="gh-dialog-confirm-body">
                        {error && (
                            <Banner
                                variant="critical"
                                title={error}
                            />
                        )}
                        <div className="gh-dialog-summary">
                            <div className="gh-dialog-kv">
                                <span className="gh-dialog-kv-label">{t("targetLocaleLabel")}</span>
                                <span className="gh-dialog-kv-value">
                                    {getLocaleLabel(pendingLocale)} (
                                    <code className="gh-code">{pendingLocale}</code>)
                                </span>
                            </div>
                        </div>
                        <Text>{t("switchLocaleBody")}</Text>
                    </div>
                </Dialog>
            ) : null}

            {pendingNavigation ? (
                <Dialog
                    title={t("unsavedNavDialogTitle")}
                    subtitle={t("unsavedNavDialogSubtitle")}
                    width="medium"
                    onClose={() => {
                        if (!pending) {
                            setPendingNavigation(null);
                        }
                    }}
                    footerButtons={[
                        {
                            content: t("continueEditingButton"),
                            onClick: () => setPendingNavigation(null),
                            disabled: pending,
                        },
                        {
                            content: t("discardAndLeaveButton"),
                            buttonType: "danger",
                            onClick: () => {
                                applyMetadata(detail);
                                applyLocale(activeLocale, detail);
                                proceedWithNavigation();
                            },
                            disabled: pending,
                        },
                        {
                            content: t("saveAndLeaveButton"),
                            buttonType: "primary",
                            onClick: () => {
                                void saveAndNavigate();
                            },
                            disabled: pending,
                            loading: pending,
                        },
                    ]}
                >
                    <div className="gh-dialog-confirm-body">
                        {error && (
                            <Banner
                                variant="critical"
                                title={error}
                            />
                        )}
                        <Text>{t("unsavedNavBody")}</Text>
                    </div>
                </Dialog>
            ) : null}

            {publishOpen ? (
                <ConfirmDialog
                    title={t("publishDialogTitle")}
                    confirmLabel={t("publishButton")}
                    confirmButtonType="primary"
                    pending={pending}
                    onCancel={() => {
                        if (!pending) {
                            setPublishOpen(false);
                            setPublishDetail(null);
                        }
                    }}
                    onConfirm={() => {
                        void transition("publish", publishRowVersion ?? detail.rowVersion);
                    }}
                >
                    {error && (
                        <Banner
                            variant="critical"
                            title={error}
                        />
                    )}
                    <div className="gh-dialog-summary">
                        <div className="gh-dialog-kv">
                            <span className="gh-dialog-kv-label">
                                {t("publishSummaryTitleLabel")}
                            </span>
                            <span className="gh-dialog-kv-value">
                                {publishTranslation?.title ?? t("missingDefaultContent")}
                            </span>
                        </div>
                        <div className="gh-dialog-kv">
                            <span className="gh-dialog-kv-label">
                                {t("publishSummaryCoverageLabel")}
                            </span>
                            <span className="gh-dialog-kv-value">
                                {t("publishSummaryCoverageValue", {
                                    filled: (publishDetail ?? detail).translations.length,
                                    total: supportedLocales.length,
                                    defaultLocale: getLocaleLabel(defaultLocale),
                                })}
                            </span>
                        </div>
                        <div className="gh-dialog-kv">
                            <span className="gh-dialog-kv-label">
                                {t("publishSummaryScopeLabel")}
                            </span>
                            <span className="gh-dialog-kv-value">
                                {t("publishSummaryScopeValue", {
                                    channels: scopeChannels || t("scopeUnlimited"),
                                    platforms: scopePlatforms || t("scopeUnlimited"),
                                    packages: scopePackages || t("scopeUnlimited"),
                                })}
                            </span>
                        </div>
                        <div className="gh-dialog-kv">
                            <span className="gh-dialog-kv-label">
                                {t("publishSummaryScheduleLabel")}
                            </span>
                            <span className="gh-dialog-kv-value">
                                {startsAt || t("scheduleImmediate")} →{" "}
                                {endsAt || t("scheduleIndefinite")}
                            </span>
                        </div>
                    </div>
                    <Text
                        size="small"
                        style={{ color: "var(--fgColor-muted)" }}
                    >
                        {(publishDetail ?? detail).translations.length < supportedLocales.length
                            ? t("publishHintFallback")
                            : t("publishHintFull")}
                    </Text>
                </ConfirmDialog>
            ) : null}

            {archiveOpen ? (
                <ConfirmDialog
                    title={t("archiveDialogTitle")}
                    confirmLabel={t("archiveConfirmButton")}
                    pending={pending}
                    onCancel={() => {
                        if (!pending) {
                            setArchiveOpen(false);
                        }
                    }}
                    onConfirm={() => {
                        void transition("archive", detail.rowVersion);
                    }}
                >
                    {error && (
                        <Banner
                            variant="critical"
                            title={error}
                        />
                    )}
                    <Text>{t("archiveDialogDesc")}</Text>
                </ConfirmDialog>
            ) : null}

            {removeTranslation && (
                <ConfirmDialog
                    title={t("deleteTranslation", { code: activeLocale })}
                    confirmLabel={t("deleteTranslationButton")}
                    pending={pending}
                    width="medium"
                    onCancel={() => !pending && setRemoveTranslation(false)}
                    onConfirm={() => void deleteTranslation()}
                >
                    {t("deleteTranslationConfirm", { title: activeTranslation?.title ?? "" })}
                </ConfirmDialog>
            )}

            {deleteOpen ? (
                <ConfirmDialog
                    title={t("deleteDialogTitle")}
                    confirmLabel={tCommon("delete")}
                    pending={pending}
                    onCancel={() => {
                        if (!pending) {
                            setDeleteOpen(false);
                        }
                    }}
                    onConfirm={() => {
                        void deleteDraft();
                    }}
                >
                    {error && (
                        <Banner
                            variant="critical"
                            title={error}
                        />
                    )}
                    <Text>{t("deleteDialogDesc")}</Text>
                </ConfirmDialog>
            ) : null}
        </div>
    );
}
