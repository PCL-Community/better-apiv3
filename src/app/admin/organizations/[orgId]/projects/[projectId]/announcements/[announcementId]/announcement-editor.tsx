"use client";

import { ConfirmDialog } from "@/components/admin/confirm-dialog";
import { DialogOptionRow } from "@/components/admin/dialog-option-row";
import { useFlash } from "@/components/admin/flash";
import { localizeApiError } from "@/i18n/errors";
import { SUPPORTED_LOCALES } from "@/infrastructure/i18n/locales";
import { ApiClientError, apiFetch } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import type { AnnouncementAction, AnnouncementDetailDto } from "@/modules/announcements/schemas";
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

const emptySubscribe = () => () => {
};

function toLocalInput(value: string | null): string {
    if (!value) {
        return "";
    }
    const date = new Date(value);
    const offset = date.getTimezoneOffset() * 60_000;
    return new Date(date.getTime() - offset).toISOString().slice(0, 16);
}

function fromLocalInput(value: string): string | null {
    return value
        ? new Date(value).toISOString()
        : null;
}

const platformScopeValues = ["windows", "linux", "macos"] as const;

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
    const next = items.includes(token)
        ? items.filter((item) => item !== token)
        : [...items, token];
    return next.join(", ");
}

function ChecklistItem({ ok, children }: { ok: boolean; children: React.ReactNode }) {
    return (
        <span className="gh-checklist-item" data-ok={ok
            ? "true"
            : "false"}>
            {ok
                ? <CheckCircleIcon size={15}/>
                : <XCircleIcon size={15}/>}
            <span>{children}</span>
        </span>
    );
}

export function AnnouncementEditor(
    {
        organizationId,
        projectId,
        defaultLocale,
        supportedLocales,
        availableChannels,
        initialAnnouncement,
        createdNew,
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
        createdNew: boolean;
        canEdit: boolean;
        canPublish: boolean;
        canArchive: boolean;
        canDeleteDraft: boolean;
    },
) {
    const t = useTranslations("Announcements");
    const tCommon = useTranslations("Common");
    const tApiErrors = useTranslations("ApiErrors");
    const uiLocale = useLocale();
    const router = useRouter();
    const { showFlash } = useFlash();
    const initialTranslation = initialAnnouncement.translations.find(
        (translation) => translation.locale === defaultLocale,
    );

    const [detail, setDetail] = useState(initialAnnouncement);
    const [activeLocale, setActiveLocale] = useState(defaultLocale);
    const [title, setTitle] = useState(initialTranslation?.title ?? "");
    const [bodyMarkdown, setBodyMarkdown] = useState(initialTranslation?.bodyMarkdown ?? "");
    const [actions, setActions] = useState<AnnouncementAction[]>(
        initialTranslation?.actions ?? [],
    );
    const [reviewed, setReviewed] = useState(
        initialTranslation
            ? initialTranslation.reviewedAt !== null
            : true,
    );
    const [pinned, setPinned] = useState(initialAnnouncement.pinned);
    const isClient = useSyncExternalStore(
        emptySubscribe,
        () => true,
        () => false,
    );
    const [startsAtDraft, setStartsAt] = useState<string | null>(null);
    const [endsAtDraft, setEndsAt] = useState<string | null>(null);
    const startsAt = startsAtDraft ?? (
        isClient
            ? toLocalInput(detail.startsAt)
            : ""
    );
    const endsAt = endsAtDraft ?? (
        isClient
            ? toLocalInput(detail.endsAt)
            : ""
    );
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
    const [publishOpen, setPublishOpen] = useState(false);
    const [publishRowVersion, setPublishRowVersion] = useState<number | null>(null);
    const [publishDetail, setPublishDetail] = useState<AnnouncementDetailDto | null>(null);
    const [archiveOpen, setArchiveOpen] = useState(false);
    const [deleteOpen, setDeleteOpen] = useState(false);
    const [pendingLocale, setPendingLocale] = useState<string | null>(null);
    const [pendingNavigation, setPendingNavigation] = useState<string | null>(null);
    const [error, setError] = useState<string | null>(null);
    const allowNavigationRef = useRef(false);
    const savedRef = useRef(false);
    const dirtyRef = useRef(false);
    const deleteTimerRef = useRef<number | null>(null);

    const dirty = translationDirty || metaDirty;
    const channelScope = parseList(scopeChannels);
    const invalidChannels = channelScope.filter(
        (channel) => !availableChannels.includes(channel),
    );
    const invalidPlatforms = parseList(scopePlatforms).filter(
        (platform) => !platformScopeValues.includes(platform as (typeof platformScopeValues)[number]),
    );
    const activeTranslation = detail.translations.find((item) => item.locale === activeLocale);
    const defaultTranslation = detail.translations.find(
        (item) => item.locale === defaultLocale,
    );
    const defaultTitle = defaultTranslation?.title ?? "";
    const defaultBody = defaultTranslation?.bodyMarkdown ?? "";
    const availableLocales = new Set(detail.translations.map((item) => item.locale));
    const localeLabel = (locale: string) =>
        SUPPORTED_LOCALES.find((item) => item.code === locale)?.label ?? locale;
    const stateLabel =
        detail.state === "published"
            ? t("statePublished")
            : detail.state === "archived"
                ? t("stateArchived")
                : t("stateDraft");

    useEffect(() => {
        dirtyRef.current = dirty;
    }, [dirty]);

    useEffect(() => {
        if (!dirty) {
            return;
        }
        const handler = (event: BeforeUnloadEvent) => {
            event.preventDefault();
            event.returnValue = "";
        };
        window.addEventListener("beforeunload", handler);
        return () => window.removeEventListener("beforeunload", handler);
    }, [dirty]);

    useEffect(() => {
        if (!dirty) {
            return;
        }
        const handler = (event: MouseEvent) => {
            if (allowNavigationRef.current) {
                return;
            }
            const target = event.target;
            if (!(
                target instanceof Element
            )) {
                return;
            }
            const anchor = target.closest("a");
            if (!anchor || anchor.target === "_blank" || anchor.hasAttribute("download")) {
                return;
            }
            const url = new URL(anchor.href, window.location.href);
            if (url.origin !== window.location.origin || !url.pathname.startsWith("/admin/")) {
                return;
            }
            if (url.pathname === window.location.pathname && url.search
                === window.location.search) {
                return;
            }
            event.preventDefault();
            event.stopPropagation();
            setPendingNavigation(`${url.pathname}${url.search}${url.hash}`);
        };
        document.addEventListener("click", handler, true);
        return () => document.removeEventListener("click", handler, true);
    }, [dirty]);

    useEffect(() => {
        if (!dirty) {
            return;
        }
        window.history.pushState({ __announcementGuard: true }, "", window.location.href);
        const handler = () => {
            if (allowNavigationRef.current) {
                return;
            }
            setPendingNavigation("__history_back__");
        };
        window.addEventListener("popstate", handler);
        return () => window.removeEventListener("popstate", handler);
    }, [dirty]);

    useEffect(() => {
        if (!createdNew) {
            return;
        }
        window.history.replaceState(null, "", window.location.pathname);
        if (deleteTimerRef.current !== null) {
            window.clearTimeout(deleteTimerRef.current);
            deleteTimerRef.current = null;
        }
        const deleteUrl = `/api/v3/organizations/${organizationId}/projects/${projectId}/announcements/${detail.id}`;
        let deleted = false;
        const removeDraft = () => {
            if (deleted || savedRef.current || dirtyRef.current) {
                return;
            }
            deleted = true;
            void fetch(deleteUrl, { method: "DELETE", keepalive: true });
        };
        const scheduleRemoval = () => {
            if (savedRef.current || dirtyRef.current) {
                return;
            }
            deleteTimerRef.current = window.setTimeout(removeDraft, 0);
        };
        const onPageHide = () => {
            if (deleteTimerRef.current !== null) {
                window.clearTimeout(deleteTimerRef.current);
                deleteTimerRef.current = null;
            }
            removeDraft();
        };
        window.addEventListener("pagehide", onPageHide);
        return () => {
            window.removeEventListener("pagehide", onPageHide);
            scheduleRemoval();
        };
    }, [createdNew, detail.id, organizationId, projectId]);

    function applyLocale(locale: string, source: AnnouncementDetailDto) {
        const translation = source.translations.find((item) => item.locale === locale);
        setActiveLocale(locale);
        setTitle(translation?.title ?? "");
        setBodyMarkdown(translation?.bodyMarkdown ?? "");
        setActions(translation?.actions ?? []);
        setReviewed(translation
            ? translation.reviewedAt !== null
            : true);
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
        applyLocale(pendingLocale, detail);
        setPendingLocale(null);
    }

    function applyMetadata(updated: AnnouncementDetailDto) {
        setDetail(updated);
        setPinned(updated.pinned);
        setStartsAt(toLocalInput(updated.startsAt));
        setEndsAt(toLocalInput(updated.endsAt));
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
        setReviewed(translation
            ? translation.reviewedAt !== null
            : true);
        setTranslationDirty(false);
        setPreviewHtml(null);
    }

    function friendlyError(submitError: unknown, fallback: string): string {
        if (
            submitError instanceof ApiClientError &&
            submitError.code === "ROW_VERSION_CONFLICT"
        ) {
            return t("rowVersionConflict");
        }
        if (
            submitError instanceof Error &&
            /ROW_VERSION|row version/i.test(submitError.message)
        ) {
            return t("rowVersionConflict");
        }
        return localizeApiError(submitError, tApiErrors, fallback);
    }

    async function saveAll(): Promise<AnnouncementDetailDto | null> {
        if (!canEdit || pending) {
            return null;
        }
        if (!dirty) {
            return detail;
        }
        if (metaDirty && invalidChannels.length > 0) {
            setError(t("invalidChannelsError", { channels: invalidChannels.join(", ") }));
            return null;
        }
        if (metaDirty && invalidPlatforms.length > 0) {
            setError(t("invalidPlatformsError", {
                platforms: platformScopeValues.join(t("listSeparator")),
            }));
            return null;
        }
        setPending(true);
        setError(null);
        try {
            let current = detail;
            if (metaDirty) {
                current = await apiFetch<AnnouncementDetailDto>(
                    `/api/v3/organizations/${organizationId}/projects/${projectId}/announcements/${detail.id}`,
                    {
                        method: "PATCH",
                        body: JSON.stringify({
                            rowVersion: current.rowVersion,
                            pinned,
                            startsAt: fromLocalInput(startsAt),
                            endsAt: fromLocalInput(endsAt),
                            scopeChannels: parseList(scopeChannels),
                            scopePlatforms: parseList(scopePlatforms),
                            scopePackages: parseList(scopePackages),
                        }),
                    },
                );
            }
            if (translationDirty || !activeTranslation) {
                current = await apiFetch<AnnouncementDetailDto>(
                    `/api/v3/organizations/${organizationId}/projects/${projectId}/announcements/${detail.id}/translations/${activeLocale}`,
                    {
                        method: "PUT",
                        body: JSON.stringify({
                            title: title.trim(),
                            bodyMarkdown,
                            actions: actions.filter((action) => action.label.trim()
                                                                && action.url.trim()),
                            reviewed,
                        }),
                    },
                );
            }
            savedRef.current = true;
            applyMetadata(current);
            applyTranslation(current);
            showFlash(t("savedFlash"), "success");
            router.refresh();
            return current;
        } catch (submitError) {
            setError(friendlyError(submitError, t("saveFailed")));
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
        savedRef.current = true;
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
            showFlash(
                action === "publish"
                    ? t("publishedFlash")
                    : t("archivedFlash"),
                "success",
            );
            router.refresh();
        } catch (submitError) {
            setError(friendlyError(submitError, t("actionFailed")));
        } finally {
            setPending(false);
        }
    }

    async function deleteDraft() {
        if (pending) {
            return;
        }
        savedRef.current = true;
        setPending(true);
        setError(null);
        try {
            await apiFetch(
                `/api/v3/organizations/${organizationId}/projects/${projectId}/announcements/${detail.id}`,
                { method: "DELETE" },
            );
            router.push(
                `/admin/organizations/${organizationId}/projects/${projectId}/announcements`,
            );
            router.refresh();
        } catch (submitError) {
            setError(localizeApiError(submitError, tApiErrors, t("deleteFailed")));
        } finally {
            setPending(false);
        }
    }

    function discardAndNavigate() {
        if (!pendingNavigation) {
            return;
        }
        allowNavigationRef.current = true;
        const target = pendingNavigation;
        setPendingNavigation(null);
        if (target === "__history_back__") {
            window.history.back();
            return;
        }
        router.push(target);
    }

    async function saveAndNavigate() {
        if (!pendingNavigation) {
            return;
        }
        const saved = await saveAll();
        if (!saved) {
            return;
        }
        allowNavigationRef.current = true;
        const target = pendingNavigation;
        setPendingNavigation(null);
        if (target === "__history_back__") {
            window.history.back();
            return;
        }
        router.push(target);
    }

    async function copyDefault() {
        if (pending) {
            return;
        }
        setPending(true);
        setError(null);
        try {
            const updated = await apiFetch<AnnouncementDetailDto>(
                `/api/v3/organizations/${organizationId}/projects/${projectId}/announcements/${detail.id}/translations/${activeLocale}/copy`,
                { method: "POST", body: JSON.stringify({}) },
            );
            applyTranslation(updated);
            showFlash(t("copiedFromDefaultFlash"), "success");
            router.refresh();
        } catch (submitError) {
            setError(localizeApiError(submitError, tApiErrors, t("copyFailed")));
        } finally {
            setPending(false);
        }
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
    const checklistTitle = activeLocale === defaultLocale
        ? title
        : defaultTitle;
    const checklistBody = activeLocale === defaultLocale
        ? bodyMarkdown
        : defaultBody;
    const canAttemptPublish =
        Boolean(defaultTranslation?.title.trim() && defaultTranslation.bodyMarkdown.trim()) ||
        (
            activeLocale === defaultLocale && Boolean(title.trim()) && Boolean(bodyMarkdown.trim())
        );
    const publishTranslation = (
        publishDetail ?? detail
    ).translations.find(
        (item) => item.locale === defaultLocale,
    );

    const selectedPlatformSet = new Set(parseList(scopePlatforms));
    const selectedChannelSet = new Set(channelScope);
    const selectedPackageSet = new Set(parseList(scopePackages));
    const presets = platformScopeValues.flatMap((platform) =>
        selectedPlatformSet.size === 0 || selectedPlatformSet.has(platform)
            ? packagePresets[platform]
            : packagePresets[platform].filter((name) => selectedPackageSet.has(name)),
    );

    return (
        <div style={{ display: "grid", gap: 16 }}>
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
                    {dirty
                        ? <Label variant="attention">{t("unsavedChanges")}</Label>
                        : (
                            <Text size="small" style={{ color: "var(--fgColor-muted)" }}>
                                {t("allChangesSaved")}
                            </Text>
                        )}
                    {detail.publishedAt
                        ? (
                            <Text size="small" style={{ color: "var(--fgColor-muted)" }}>
                                {t("publishedAt", {
                                    time: formatDateTime(detail.publishedAt, uiLocale),
                                })}
                            </Text>
                        )
                        : null}
                </div>
                <div className="gh-editor-bar-actions">
                    {canEdit
                        ? (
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
                        )
                        : null}
                    {canPublish
                        ? (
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
                        )
                        : null}
                </div>
            </div>

            {error
                ? <Banner variant="critical" title={error} onDismiss={() => setError(null)}/>
                : null}

            <div className="announcement-editor-grid">
                <div style={{ display: "grid", gap: 16 }}>
                    <section className="gh-box">
                        <div className="gh-box-header">
                            <span className="gh-box-title">
                                <NoteIcon size={16}/>
                                <span>{t("contentTitle")}</span>
                                {activeLocale === defaultLocale
                                    ? <Label variant="accent">{t("sourceLocaleBadge")}</Label>
                                    : activeTranslation
                                        ? <Label variant="success">{t("translatedBadge")}</Label>
                                        : <Label
                                            variant="danger">{t("missingTranslationBadge")}</Label>}
                            </span>
                            {activeLocale !== defaultLocale && canEdit
                                ? (
                                    <Button
                                        size="small"
                                        leadingVisual={CopyIcon}
                                        onClick={() => {
                                            void copyDefault();
                                        }}
                                        loading={pending}
                                    >
                                        {t("copyFromDefaultButton")}
                                    </Button>
                                )
                                : null}
                        </div>

                        <div className="gh-box-body">
                            <FormControl disabled={pending}>
                                <FormControl.Label>{t("languageLabel")}</FormControl.Label>
                                <Select
                                    block
                                    value={activeLocale}
                                    onChange={(event) => requestLocale(event.target.value)}
                                >
                                    {supportedLocales.map((locale) => (
                                        <Select.Option key={locale} value={locale}>
                                            {localeLabel(locale)} ({locale})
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

                            {!activeTranslation
                                ? (
                                    activeLocale === defaultLocale
                                        ? (
                                            <Banner
                                                variant="info"
                                                title={t("bannerFillDefaultTitle")}
                                                description={t("bannerFillDefaultDesc")}
                                            />
                                        )
                                        : (
                                            <Banner
                                                variant="warning"
                                                title={t("bannerUntranslatedTitle")}
                                                description={
                                                    canEdit
                                                        ? t("bannerUntranslatedDesc")
                                                        : undefined
                                                }
                                            />
                                        )
                                )
                                : activeTranslation.stale
                                    ? (
                                        <Banner
                                            variant="warning"
                                            title={t("bannerStaleTitle")}
                                            description={t("bannerStaleDesc")}
                                        />
                                    )
                                    : null}

                            <FormControl disabled={!canEdit || pending}>
                                <FormControl.Label>{t("titleLabel")}</FormControl.Label>
                                <TextInput
                                    block
                                    value={title}
                                    maxLength={120}
                                    placeholder={t("titlePlaceholder")}
                                    onChange={(event) => {
                                        setTitle(event.target.value);
                                        setTranslationDirty(true);
                                    }}
                                />
                                <FormControl.Caption>
                                    {t("titleCountCaption", { count: title.length })}
                                </FormControl.Caption>
                            </FormControl>

                            <div className="gh-md-composer">
                                <div className="gh-md-composer-header">
                                    <Text size="small" weight="semibold">{t("bodyLabel")}</Text>
                                    <SegmentedControl aria-label={t("bodyModeAriaLabel")}
                                                      size="small">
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
                                    {previewMode === "write"
                                        ? (
                                            <textarea
                                                className="gh-md-textarea"
                                                rows={14}
                                                aria-label={t("bodyLabel")}
                                                placeholder={t("bodyPlaceholder")}
                                                value={bodyMarkdown}
                                                onChange={(event) => {
                                                    setBodyMarkdown(event.target.value);
                                                    setTranslationDirty(true);
                                                }}
                                                disabled={!canEdit || pending}
                                            />
                                        )
                                        : previewHtml
                                            ? (
                                                <div
                                                    className="gh-md-preview-pane markdown-body"
                                                    style={{ minHeight: 280 }}
                                                    dangerouslySetInnerHTML={{ __html: previewHtml }}
                                                />
                                            )
                                            : (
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
                                                    <Text
                                                        size="small">{t("bodyPreviewEmpty")}</Text>
                                                </div>
                                            )}
                                </div>
                                <div className="gh-md-composer-footer">
                                    <span>{t("bodyFooterHint")}</span>
                                    <span>{t("charCount", { count: bodyMarkdown.length })}</span>
                                </div>
                            </div>

                            <FormControl disabled={!canEdit || pending}>
                                <FormControl.Label>
                                    {t("actionsLabel", { count: actions.length })}
                                </FormControl.Label>
                                <div style={{ display: "grid", gap: 8, width: "100%" }}>
                                    {actions.map((action, index) => (
                                        <div key={index} className="gh-action-row">
                                            <TextInput
                                                block
                                                value={action.label}
                                                placeholder={t("actionLabelPlaceholder")}
                                                onChange={(event) => {
                                                    const next = [...actions];
                                                    next[index] =
                                                        {
                                                            ...next[index]!,
                                                            label: event.target.value,
                                                        };
                                                    setActions(next);
                                                    setTranslationDirty(true);
                                                }}
                                            />
                                            <TextInput
                                                block
                                                leadingVisual={LinkIcon}
                                                value={action.url}
                                                placeholder="https://example.com"
                                                onChange={(event) => {
                                                    const next = [...actions];
                                                    next[index] =
                                                        {
                                                            ...next[index]!,
                                                            url: event.target.value,
                                                        };
                                                    setActions(next);
                                                    setTranslationDirty(true);
                                                }}
                                            />
                                            <IconButton
                                                aria-label={t("deleteActionAriaLabel")}
                                                title={t("deleteActionAriaLabel")}
                                                icon={TrashIcon}
                                                variant="invisible"
                                                onClick={() => {
                                                    setActions(actions.filter((_, item) => item
                                                                                           !== index));
                                                    setTranslationDirty(true);
                                                }}
                                                disabled={!canEdit || pending}
                                            />
                                        </div>
                                    ))}
                                    <div>
                                        <Button
                                            size="small"
                                            leadingVisual={PlusIcon}
                                            onClick={() => {
                                                setActions([
                                                    ...actions,
                                                    { label: "", url: "https://" },
                                                ]);
                                                setTranslationDirty(true);
                                            }}
                                            disabled={!canEdit || pending || actions.length >= 3}
                                        >
                                            {t("addActionButton")}
                                        </Button>
                                    </div>
                                </div>
                                <FormControl.Caption>
                                    {t("actionsCaption")}
                                </FormControl.Caption>
                            </FormControl>

                            <div className="gh-dialog-option-list">
                                <DialogOptionRow
                                    title={t("reviewedTitle")}
                                    description={t("reviewedDesc")}
                                    checked={reviewed}
                                    disabled={!canEdit || pending}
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
                                <CheckCircleIcon size={16}/>
                                <span>{t("checklistTitle")}</span>
                            </span>
                        </div>
                        <div className="gh-box-body" style={{ gap: 10 }}>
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
                            {dirty
                                ? (
                                    <Text size="small" style={{ color: "var(--fgColor-muted)" }}>
                                        {t("checklistAutoSaveHint")}
                                    </Text>
                                )
                                : null}
                        </div>
                    </section>

                    <section className="gh-box">
                        <div className="gh-box-header">
                            <span className="gh-box-title">
                                <ClockIcon size={16}/>
                                <span>{t("scheduleTitle")}</span>
                            </span>
                            {(
                                 startsAt || endsAt
                             ) && canEdit
                                ? (
                                    <Button
                                        size="small"
                                        variant="invisible"
                                        disabled={pending}
                                        onClick={() => {
                                            setStartsAt("");
                                            setEndsAt("");
                                            setMetaDirty(true);
                                        }}
                                    >
                                        {t("clearScheduleButton")}
                                    </Button>
                                )
                                : null}
                        </div>
                        <div className="gh-box-body" style={{ gap: 12 }}>
                            <FormControl disabled={!canEdit || pending}>
                                <FormControl.Label>{t("startsAtLabel")}</FormControl.Label>
                                <TextInput
                                    block
                                    type="datetime-local"
                                    value={startsAt}
                                    onChange={(event) => {
                                        setStartsAt(event.target.value);
                                        setMetaDirty(true);
                                    }}
                                />
                                <FormControl.Caption>{t("startsAtCaption")}</FormControl.Caption>
                            </FormControl>
                            <FormControl disabled={!canEdit || pending}>
                                <FormControl.Label>{t("endsAtLabel")}</FormControl.Label>
                                <TextInput
                                    block
                                    type="datetime-local"
                                    value={endsAt}
                                    onChange={(event) => {
                                        setEndsAt(event.target.value);
                                        setMetaDirty(true);
                                    }}
                                />
                                {timeInvalid
                                    ? (
                                        <FormControl.Validation variant="error">
                                            {t("endsAtInvalid")}
                                        </FormControl.Validation>
                                    )
                                    : (
                                        <FormControl.Caption>{t("endsAtCaption")}</FormControl.Caption>
                                    )}
                            </FormControl>
                        </div>
                    </section>

                    <section className="gh-box">
                        <div className="gh-box-header">
                            <span className="gh-box-title">
                                <SlidersIcon size={16}/>
                                <span>{t("audienceTitle")}</span>
                            </span>
                        </div>
                        <div className="gh-box-body" style={{ gap: 14 }}>
                            <FormControl disabled={!canEdit || pending}>
                                <FormControl.Label>{t("channelScopeLabel")}</FormControl.Label>
                                {availableChannels.length > 0
                                    ? (
                                        <div className="gh-chip-group">
                                            {availableChannels.map((channelSlug) => {
                                                const selected = selectedChannelSet.has(channelSlug);
                                                return (
                                                    <button
                                                        key={channelSlug}
                                                        type="button"
                                                        className="gh-toggle-chip"
                                                        data-selected={selected
                                                            ? "true"
                                                            : undefined}
                                                        disabled={!canEdit || pending}
                                                        onClick={() => {
                                                            setScopeChannels((current) =>
                                                                toggleListToken(
                                                                    current,
                                                                    channelSlug,
                                                                ),
                                                            );
                                                            setMetaDirty(true);
                                                        }}
                                                    >
                                                        {selected
                                                            ? <CheckIcon size={12}/>
                                                            : null}
                                                        <span>{channelSlug}</span>
                                                    </button>
                                                );
                                            })}
                                        </div>
                                    )
                                    : (
                                        <Text size="small"
                                              style={{ color: "var(--fgColor-muted)" }}>
                                            {t("noChannelsAvailable")}
                                        </Text>
                                    )}
                                {invalidChannels.length > 0
                                    ? (
                                        <FormControl.Validation variant="error">
                                            {t("invalidChannelsError", {
                                                channels: invalidChannels.join(", "),
                                            })}
                                        </FormControl.Validation>
                                    )
                                    : (
                                        <FormControl.Caption>
                                            {channelScope.length === 0
                                                ? t("channelScopeAllCaption")
                                                : t("channelScopeSelectedCaption", {
                                                    channels: channelScope.join(t("listSeparator")),
                                                })}
                                        </FormControl.Caption>
                                    )}
                            </FormControl>

                            <FormControl disabled={!canEdit || pending}>
                                <FormControl.Label>{t("platformScopeLabel")}</FormControl.Label>
                                <div className="gh-chip-group">
                                    {platformScopeValues.map((platform) => {
                                        const selected = selectedPlatformSet.has(platform);
                                        return (
                                            <button
                                                key={platform}
                                                type="button"
                                                className="gh-toggle-chip"
                                                data-selected={selected
                                                    ? "true"
                                                    : undefined}
                                                disabled={!canEdit || pending}
                                                onClick={() => {
                                                    setScopePlatforms((current) =>
                                                        toggleListToken(current, platform),
                                                    );
                                                    setMetaDirty(true);
                                                }}
                                            >
                                                {selected
                                                    ? <CheckIcon size={12}/>
                                                    : null}
                                                <span>{PLATFORM_SCOPE_LABELS[platform]}</span>
                                            </button>
                                        );
                                    })}
                                </div>
                                {invalidPlatforms.length > 0
                                    ? (
                                        <FormControl.Validation variant="error">
                                            {t("invalidPlatformsError", {
                                                platforms: platformScopeValues.join(
                                                    t("listSeparator"),
                                                ),
                                            })}
                                        </FormControl.Validation>
                                    )
                                    : (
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

                            <FormControl disabled={!canEdit || pending}>
                                <FormControl.Label>{t("packageScopeLabel")}</FormControl.Label>
                                <TextInput
                                    block
                                    value={scopePackages}
                                    placeholder={t("packageScopePlaceholder")}
                                    onChange={(event) => {
                                        setScopePackages(event.target.value);
                                        setMetaDirty(true);
                                    }}
                                />
                                <div className="gh-chip-group" style={{ marginTop: 6 }}>
                                    {presets.map((preset) => {
                                        const selected = selectedPackageSet.has(preset);
                                        return (
                                            <button
                                                key={preset}
                                                type="button"
                                                className="gh-toggle-chip"
                                                data-selected={selected
                                                    ? "true"
                                                    : undefined}
                                                disabled={!canEdit || pending}
                                                onClick={() => {
                                                    setScopePackages((current) =>
                                                        toggleListToken(current, preset),
                                                    );
                                                    setMetaDirty(true);
                                                }}
                                            >
                                                {selected
                                                    ? <CheckIcon size={12}/>
                                                    : null}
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
                                    disabled={!canEdit || pending}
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
                                <GlobeIcon size={16}/>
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
                                        data-active={isActive
                                            ? "true"
                                            : undefined}
                                    >
                                        <Button
                                            size="small"
                                            variant="invisible"
                                            onClick={() => requestLocale(locale)}
                                            disabled={pending}
                                        >
                                            {localeLabel(locale)}
                                            {locale === defaultLocale
                                                ? t("sourceTagShort")
                                                : ""}
                                        </Button>
                                        {!translation
                                            ? <Label variant="danger">{t("coverageMissing")}</Label>
                                            : translation.sourceVersion < detail.sourceVersion
                                                ? <Label
                                                    variant="attention">{t("coverageStale")}</Label>
                                                : translation.reviewedAt === null
                                                    ? <Label variant="attention">{t(
                                                        "coverageUnreviewed")}</Label>
                                                    : <Label
                                                        variant="success">{t("coverageComplete")}</Label>}
                                    </div>
                                );
                            })}
                        </div>
                    </section>

                    {canEdit && (
                        canArchive || (
                            canDeleteDraft && detail.state === "draft"
                        )
                    )
                        ? (
                            <section className="gh-box gh-danger-box">
                                <div className="gh-box-header">
                                    <span className="gh-box-title">
                                        <AlertIcon size={16}/>
                                        <span>{t("dangerZoneTitle")}</span>
                                    </span>
                                </div>
                                <div className="gh-box-list">
                                    {canArchive
                                        ? (
                                            <div className="gh-danger-row">
                                                <div className="gh-danger-copy">
                                                    <Text size="small"
                                                          weight="semibold">{t("archiveRowTitle")}</Text>
                                                    <Text size="small"
                                                          style={{ color: "var(--fgColor-muted)" }}>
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
                                                    disabled={pending || dirty || detail.state
                                                              === "archived"}
                                                >
                                                    {t("archiveButton")}
                                                </Button>
                                            </div>
                                        )
                                        : null}
                                    {canDeleteDraft && detail.state === "draft"
                                        ? (
                                            <div className="gh-danger-row">
                                                <div className="gh-danger-copy">
                                                    <Text size="small"
                                                          weight="semibold">{t("deleteDraftRowTitle")}</Text>
                                                    <Text size="small"
                                                          style={{ color: "var(--fgColor-muted)" }}>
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
                                        )
                                        : null}
                                </div>
                            </section>
                        )
                        : null}
                </aside>
            </div>

            {pendingLocale
                ? (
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
                            <div className="gh-dialog-summary">
                                <div className="gh-dialog-kv">
                                    <span
                                        className="gh-dialog-kv-label">{t("targetLocaleLabel")}</span>
                                    <span className="gh-dialog-kv-value">
                                        {localeLabel(pendingLocale)} (<code
                                        className="gh-code">{pendingLocale}</code>)
                                    </span>
                                </div>
                            </div>
                            <Text>
                                {t("switchLocaleBody")}
                            </Text>
                        </div>
                    </Dialog>
                )
                : null}

            {pendingNavigation
                ? (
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
                                onClick: discardAndNavigate,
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
                            <Text>
                                {t("unsavedNavBody")}
                            </Text>
                        </div>
                    </Dialog>
                )
                : null}

            {publishOpen
                ? (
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
                        <div className="gh-dialog-summary">
                            <div className="gh-dialog-kv">
                                <span
                                    className="gh-dialog-kv-label">{t("publishSummaryTitleLabel")}</span>
                                <span className="gh-dialog-kv-value">
                                    {publishTranslation?.title ?? t("missingDefaultContent")}
                                </span>
                            </div>
                            <div className="gh-dialog-kv">
                                <span className="gh-dialog-kv-label">{t(
                                    "publishSummaryCoverageLabel")}</span>
                                <span className="gh-dialog-kv-value">
                                    {t("publishSummaryCoverageValue", {
                                        filled: (
                                            publishDetail ?? detail
                                        ).translations.length,
                                        total: supportedLocales.length,
                                        defaultLocale: localeLabel(defaultLocale),
                                    })}
                                </span>
                            </div>
                            <div className="gh-dialog-kv">
                                <span
                                    className="gh-dialog-kv-label">{t("publishSummaryScopeLabel")}</span>
                                <span className="gh-dialog-kv-value">
                                    {t("publishSummaryScopeValue", {
                                        channels: scopeChannels || t("scopeUnlimited"),
                                        platforms: scopePlatforms || t("scopeUnlimited"),
                                        packages: scopePackages || t("scopeUnlimited"),
                                    })}
                                </span>
                            </div>
                            <div className="gh-dialog-kv">
                                <span className="gh-dialog-kv-label">{t(
                                    "publishSummaryScheduleLabel")}</span>
                                <span className="gh-dialog-kv-value">
                                    {startsAt || t("scheduleImmediate")} → {endsAt || t(
                                    "scheduleIndefinite")}
                                </span>
                            </div>
                        </div>
                        <Text size="small" style={{ color: "var(--fgColor-muted)" }}>
                            {(
                                 publishDetail ?? detail
                             ).translations.length < supportedLocales.length
                                ? t("publishHintFallback")
                                : t("publishHintFull")}
                        </Text>
                    </ConfirmDialog>
                )
                : null}

            {archiveOpen
                ? (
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
                        <Text>
                            {t("archiveDialogDesc")}
                        </Text>
                    </ConfirmDialog>
                )
                : null}

            {deleteOpen
                ? (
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
                        <Text>
                            {t("deleteDialogDesc")}
                        </Text>
                    </ConfirmDialog>
                )
                : null}

        </div>
    );
}
