import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast";
import { ApiClientError, post } from "@/lib/api";
import type { ResultOf } from "@/lib/contract";
import {
    announcementQuery,
    mapAnnouncement,
    organizationQuery,
    projectSettingsQuery,
    type AnnouncementDetail,
} from "@/lib/data";
import { formatDateTime } from "@/lib/format";
import { useLocale, useTranslations } from "@/lib/i18n";
import { localeLabel } from "@/lib/locales";
import { renderMarkdown } from "@/lib/markdown";
import { queryClient } from "@/lib/query";
import { cn } from "@/lib/utils";
import { useQuery } from "@tanstack/react-query";
import {
    CheckIcon,
    CircleCheckIcon,
    CircleXIcon,
    ClockIcon,
    CopyIcon,
    FileTextIcon,
    GlobeIcon,
    InfoIcon,
    PlusIcon,
    SlidersHorizontalIcon,
    Trash2Icon,
    TriangleAlertIcon,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
    useBlocker,
    useNavigate,
    useParams,
    useSearchParams,
    type BlockerFunction,
} from "react-router";
import { ErrorState, usePageTitle } from "@/components/page";
import { NotFoundPage } from "./not-found";

const PLATFORM_VALUES = ["windows", "linux", "macos"] as const;
const PLATFORM_LABELS: Record<string, string> = {
    windows: "Windows",
    linux: "Linux",
    macos: "macOS",
};
const PACKAGE_PRESETS: Record<string, readonly string[]> = {
    windows: ["portable"],
    linux: ["tar-gz", "deb", "rpm"],
    macos: ["macos-app", "macos-dmg"],
};
const PACKAGE_PATTERN = /^[a-z0-9][a-z0-9-]{0,31}$/;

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

type EditorAction = { label: string; url: string };

export function AnnouncementEditorPage() {
    const { orgId = "", projectId = "", announcementId = "" } = useParams();
    const [params] = useSearchParams();
    const t = useTranslations("Announcements");
    const {
        data: detail,
        isPending,
        error,
    } = useQuery(announcementQuery(projectId, announcementId));
    const { data: settings } = useQuery(projectSettingsQuery(projectId));
    const { data: org } = useQuery(organizationQuery(orgId));
    usePageTitle(t("editorTitle"));

    if (error) {
        if (error instanceof ApiClientError && error.status === 404) {
            return <NotFoundPage />;
        }
        return <ErrorState message={error.message} />;
    }
    if (isPending || !detail || !settings || !org) {
        return <Skeleton className="h-60 w-full" />;
    }

    const supportedLocales = settings.locales ?? [settings.default_locale ?? "zh-CN"];
    const defaultLocale = settings.default_locale ?? "zh-CN";
    const availableChannels = (settings.channels ?? []).map((channel) => channel.slug);
    const requested = params.get("locale");
    const initialLocale =
        requested && supportedLocales.includes(requested) ? requested : defaultLocale;

    return (
        <AnnouncementEditor
            key={`${announcementId}-${initialLocale}`}
            orgId={orgId}
            projectId={projectId}
            initialDetail={detail}
            initialLocale={initialLocale}
            defaultLocale={defaultLocale}
            supportedLocales={supportedLocales}
            availableChannels={availableChannels}
            role={org.role}
        />
    );
}

function Checklist({ items }: { items: Array<{ ok: boolean; label: string }> }) {
    return (
        <div className="space-y-2">
            {items.map((item) => (
                <div
                    key={item.label}
                    className="flex items-center gap-2 text-sm"
                >
                    {item.ok ? (
                        <CircleCheckIcon className="size-4 shrink-0 text-link" />
                    ) : (
                        <CircleXIcon className="size-4 shrink-0 text-destructive" />
                    )}
                    <span className={item.ok ? undefined : "text-destructive"}>{item.label}</span>
                </div>
            ))}
        </div>
    );
}

function Chip({
    selected,
    disabled,
    onClick,
    children,
}: {
    selected: boolean;
    disabled?: boolean;
    onClick: () => void;
    children: React.ReactNode;
}) {
    return (
        <Button
            type="button"
            size="sm"
            variant={selected ? "default" : "outline"}
            aria-pressed={selected}
            disabled={disabled}
            onClick={onClick}
            className="h-7"
        >
            {selected ? <CheckIcon className="size-3.5" /> : null}
            {children}
        </Button>
    );
}

function AnnouncementEditor({
    orgId,
    projectId,
    initialDetail,
    initialLocale,
    defaultLocale,
    supportedLocales,
    availableChannels,
    role,
}: {
    orgId: string;
    projectId: string;
    initialDetail: AnnouncementDetail;
    initialLocale: string;
    defaultLocale: string;
    supportedLocales: string[];
    availableChannels: string[];
    role: "viewer" | "editor" | "maintainer" | "owner";
}) {
    const t = useTranslations("Announcements");
    const tCommon = useTranslations("Common");
    const uiLocale = useLocale();
    const navigate = useNavigate();
    const base = `/admin/organizations/${orgId}/projects/${projectId}`;
    const canEdit = role !== "viewer";
    const canPublish = role === "maintainer" || role === "owner";
    const canArchive = canPublish;

    const initialTranslation = initialDetail.translations.find(
        (item) => item.locale === initialLocale,
    );
    const [detail, setDetail] = useState(initialDetail);
    const [activeLocale, setActiveLocale] = useState(initialLocale);
    const [title, setTitle] = useState(initialTranslation?.title ?? "");
    const [bodyMarkdown, setBodyMarkdown] = useState(initialTranslation?.bodyMarkdown ?? "");
    const [actions, setActions] = useState<EditorAction[]>(initialTranslation?.actions ?? []);
    const [reviewed, setReviewed] = useState(
        initialTranslation ? initialTranslation.reviewedAt !== null : true,
    );
    const [pinned, setPinned] = useState(initialDetail.pinned);
    const [startsAt, setStartsAt] = useState(() => toLocalInput(initialDetail.startsAt));
    const [endsAt, setEndsAt] = useState(() => toLocalInput(initialDetail.endsAt));
    const [scopeChannels, setScopeChannels] = useState(initialDetail.scopeChannels.join(", "));
    const [scopePlatforms, setScopePlatforms] = useState(initialDetail.scopePlatforms.join(", "));
    const [scopePackages, setScopePackages] = useState(initialDetail.scopePackages.join(", "));
    const [previewMode, setPreviewMode] = useState("write");
    const [translationDirty, setTranslationDirty] = useState(false);
    const [metaDirty, setMetaDirty] = useState(false);
    const [pending, setPending] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
    const [publishOpen, setPublishOpen] = useState(false);
    const [publishDetail, setPublishDetail] = useState<AnnouncementDetail | null>(null);
    const [archiveOpen, setArchiveOpen] = useState(false);
    const [deleteOpen, setDeleteOpen] = useState(false);
    const [removeTranslationOpen, setRemoveTranslationOpen] = useState(false);
    const [pendingLocale, setPendingLocale] = useState<string | null>(null);

    const dirty = translationDirty || metaDirty;
    const allowNavigationRef = useRef(false);
    const shouldBlock = useCallback<BlockerFunction>(
        ({ currentLocation, nextLocation }) =>
            !allowNavigationRef.current
            && dirty
            && (currentLocation.pathname !== nextLocation.pathname
                || currentLocation.search !== nextLocation.search
                || currentLocation.hash !== nextLocation.hash),
        [dirty],
    );
    const blocker = useBlocker(shouldBlock);
    const readOnly = !canEdit || pending;
    const canDeleteDraft = canEdit && detail.state === "draft";
    const activeTranslation = detail.translations.find((item) => item.locale === activeLocale);
    const defaultTranslation = detail.translations.find((item) => item.locale === defaultLocale);
    const availableLocales = new Set(detail.translations.map((item) => item.locale));
    const channelScope = parseList(scopeChannels);
    const invalidChannels = channelScope.filter((channel) => !availableChannels.includes(channel));
    const channelOptions = [...new Set([...invalidChannels, ...availableChannels])];
    const selectedChannelSet = new Set(channelScope);
    const invalidPlatforms = parseList(scopePlatforms).filter(
        (platform) => !PLATFORM_VALUES.includes(platform as (typeof PLATFORM_VALUES)[number]),
    );
    const selectedPlatformSet = new Set(parseList(scopePlatforms));
    const selectedPackageSet = new Set(parseList(scopePackages));
    const packages = parseList(scopePackages);
    const presets = PLATFORM_VALUES.flatMap((platform) =>
        selectedPlatformSet.size === 0 || selectedPlatformSet.has(platform)
            ? PACKAGE_PRESETS[platform]
            : PACKAGE_PRESETS[platform].filter((name) => selectedPackageSet.has(name)),
    );
    const timeInvalid = Boolean(startsAt && endsAt && new Date(endsAt) <= new Date(startsAt));
    const checklistTitle =
        activeLocale === defaultLocale ? title : (defaultTranslation?.title ?? "");
    const checklistBody =
        activeLocale === defaultLocale ? bodyMarkdown : (defaultTranslation?.bodyMarkdown ?? "");
    const canAttemptPublish =
        Boolean(defaultTranslation?.title.trim() && defaultTranslation.bodyMarkdown.trim())
        || (activeLocale === defaultLocale
            && Boolean(title.trim())
            && Boolean(bodyMarkdown.trim()));
    const reviewedCount = (publishDetail ?? detail).translations.filter(
        (entry) => entry.reviewedAt !== null && supportedLocales.includes(entry.locale),
    ).length;
    const publishTranslation = (publishDetail ?? detail).translations.find(
        (item) => item.locale === defaultLocale,
    );

    const previewHtml = useMemo(
        () => (bodyMarkdown.trim() ? renderMarkdown(bodyMarkdown) : ""),
        [bodyMarkdown],
    );

    const stateLabel =
        detail.state === "published"
            ? t("statePublished")
            : detail.state === "archived"
              ? t("stateArchived")
              : t("stateDraft");

    useEffect(() => {
        if (!dirty) {
            return;
        }
        function beforeUnload(event: BeforeUnloadEvent) {
            event.preventDefault();
            event.returnValue = "";
        }
        window.addEventListener("beforeunload", beforeUnload);
        return () => window.removeEventListener("beforeunload", beforeUnload);
    }, [dirty]);

    function clearFieldError(field: string) {
        setFieldErrors((current) => {
            if (!(field in current)) {
                return current;
            }
            const next = { ...current };
            delete next[field];
            return next;
        });
    }

    function applyMetadata(updated: AnnouncementDetail) {
        setDetail(updated);
        setPinned(updated.pinned);
        setStartsAt(toLocalInput(updated.startsAt));
        setEndsAt(toLocalInput(updated.endsAt));
        setScopeChannels(updated.scopeChannels.join(", "));
        setScopePlatforms(updated.scopePlatforms.join(", "));
        setScopePackages(updated.scopePackages.join(", "));
        setMetaDirty(false);
    }

    function applyTranslation(updated: AnnouncementDetail) {
        setDetail(updated);
        const translation = updated.translations.find((item) => item.locale === activeLocale);
        setTitle(translation?.title ?? "");
        setBodyMarkdown(translation?.bodyMarkdown ?? "");
        setActions(translation?.actions ?? []);
        setReviewed(translation ? translation.reviewedAt !== null : true);
        setTranslationDirty(false);
        if ((translation?.bodyMarkdown ?? "") !== bodyMarkdown) {
            setPreviewMode("write");
        }
    }

    function applyLocale(locale: string, source: AnnouncementDetail) {
        const translation = source.translations.find((item) => item.locale === locale);
        setError(null);
        setFieldErrors({});
        setActiveLocale(locale);
        setTitle(translation?.title ?? "");
        setBodyMarkdown(translation?.bodyMarkdown ?? "");
        setActions(translation?.actions ?? []);
        setReviewed(translation ? translation.reviewedAt !== null : true);
        setPreviewMode("write");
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

    async function saveAll(): Promise<AnnouncementDetail | null> {
        if (!canEdit || pending) {
            return null;
        }
        if (!dirty) {
            return detail;
        }
        const errors: Record<string, string> = {};
        if (translationDirty) {
            if (!title.trim()) {
                errors.title = t("titleRequired");
            }
            if (!bodyMarkdown.trim()) {
                setPreviewMode("write");
                errors.bodyMarkdown = t("bodyRequired");
            }
            actions.forEach((action, index) => {
                const label = action.label.trim();
                const url = action.url.trim();
                if (!label && !url) {
                    return;
                }
                if (!label) {
                    errors[`actions.${index}.label`] = t("actionLabelRequired");
                }
                if (!url.startsWith("https://") || !URL.canParse(url)) {
                    errors[`actions.${index}.url`] = t("actionUrlInvalid");
                }
            });
        }
        if (metaDirty) {
            if (timeInvalid) {
                errors.endsAt = t("endsAtInvalid");
            }
            if (invalidChannels.length > 0) {
                errors.scopeChannels = t("invalidChannelsError", {
                    channels: invalidChannels.join(t("listSeparator")),
                });
            }
            if (channelScope.length > 20) {
                errors.scopeChannels = t("channelLimit");
            }
            if (invalidPlatforms.length > 0) {
                errors.scopePlatforms = t("invalidPlatformsError", {
                    platforms: PLATFORM_VALUES.join(t("listSeparator")),
                });
            }
            if (packages.length > 20) {
                errors.scopePackages = t("packageLimit");
            }
            if (packages.some((value) => !PACKAGE_PATTERN.test(value))) {
                errors.scopePackages = t("packageInvalid");
            }
        }
        if (Object.keys(errors).length > 0) {
            setFieldErrors(errors);
            setError(Object.values(errors)[0] ?? null);
            return null;
        }
        setPending(true);
        setError(null);
        setFieldErrors({});
        try {
            const result = await post<{ item: ResultOf<"announcement"> }>(
                `/control/projects/${projectId}/content`,
                {
                    kind: "save_announcement",
                    id: detail.id,
                    revision: detail.rowVersion,
                    settings: metaDirty
                        ? {
                              pinned,
                              starts_at: fromLocalInput(startsAt),
                              ends_at: fromLocalInput(endsAt),
                              channels: channelScope,
                              platforms: parseList(scopePlatforms),
                              packages,
                          }
                        : undefined,
                    translation: translationDirty
                        ? {
                              locale: activeLocale,
                              title: title.trim(),
                              body_markdown: bodyMarkdown,
                              actions: actions
                                  .filter((action) => action.label.trim() || action.url.trim())
                                  .map((action) => ({ ...action, url: action.url.trim() })),
                              reviewed,
                          }
                        : undefined,
                },
            );
            const updated = mapAnnouncement(result.item);
            applyMetadata(updated);
            applyTranslation(updated);
            toast.add({ title: t("savedFlash"), type: "success" });
            await queryClient.invalidateQueries({ queryKey: ["announcements", projectId] });
            return updated;
        } catch (submitError) {
            const reason =
                submitError instanceof ApiClientError ? submitError.message : t("saveFailed");
            if (
                submitError instanceof ApiClientError
                && submitError.code === "INVALID_TIME_WINDOW"
            ) {
                setFieldErrors({ endsAt: t("endsAtInvalid") });
            } else if (
                submitError instanceof ApiClientError
                && submitError.code === "INVALID_CHANNEL_SCOPE"
            ) {
                setFieldErrors({ scopeChannels: reason });
            } else if (
                submitError instanceof ApiClientError
                && [400, 422].includes(submitError.status)
            ) {
                setError(t("saveRejected", { reason }));
            } else {
                setError(reason);
            }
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
        if (
            current.startsAt
            && current.endsAt
            && new Date(current.endsAt) <= new Date(current.startsAt)
        ) {
            setError(t("publishInvalidWindowError"));
            return;
        }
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
            const result = await post<{ item: ResultOf<"announcement"> }>(
                `/control/projects/${projectId}/content`,
                { kind: action, id: detail.id, revision: rowVersion },
            );
            setDetail(mapAnnouncement(result.item));
            setPublishOpen(false);
            setArchiveOpen(false);
            setPublishDetail(null);
            toast.add({
                title: action === "publish" ? t("publishedFlash") : t("archivedFlash"),
                type: "success",
            });
            await queryClient.invalidateQueries({ queryKey: ["announcements", projectId] });
        } catch (submitError) {
            setError(
                submitError instanceof ApiClientError ? submitError.message : t("actionFailed"),
            );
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
            const result = await post<{ item: ResultOf<"announcement"> }>(
                `/control/projects/${projectId}/content`,
                {
                    kind: "remove_translation",
                    id: detail.id,
                    revision: detail.rowVersion,
                    locale: activeLocale,
                },
            );
            const updated = mapAnnouncement(result.item);
            setDetail(updated);
            applyLocale(activeLocale, updated);
            toast.add({ title: t("translationDeleted", { code: activeLocale }), type: "success" });
            await queryClient.invalidateQueries({ queryKey: ["announcements", projectId] });
        } catch (submitError) {
            setError(
                submitError instanceof ApiClientError ? submitError.message : t("deleteFailed"),
            );
        } finally {
            setPending(false);
            setRemoveTranslationOpen(false);
        }
    }

    async function deleteDraft() {
        if (pending) {
            return;
        }
        setPending(true);
        setError(null);
        try {
            await post(`/control/projects/${projectId}/content`, {
                kind: "delete_draft",
                id: detail.id,
                revision: detail.rowVersion,
            });
            allowNavigationRef.current = true;
            await queryClient.invalidateQueries({ queryKey: ["announcements", projectId] });
            navigate(`${base}/announcements`);
        } catch (submitError) {
            setError(
                submitError instanceof ApiClientError ? submitError.message : t("deleteFailed"),
            );
            setPending(false);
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
        setError(null);
        toast.add({ title: t("copiedFromDefaultFlash"), type: "success", timeout: 2000 });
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

    async function saveAndLeave() {
        if (blocker.state !== "blocked") {
            return;
        }
        const saved = await saveAll();
        if (!saved) {
            return;
        }
        blocker.proceed?.();
    }

    function localeOptionLabel(locale: string) {
        return `${localeLabel(locale, uiLocale)} (${locale})${
            locale === defaultLocale ? t("optionSourceSuffix") : ""
        }${availableLocales.has(locale) ? "" : t("optionMissingSuffix")}`;
    }

    const localeItems: Record<string, string> = Object.fromEntries(
        supportedLocales.map((locale) => [locale, localeOptionLabel(locale)]),
    );

    const stateTone =
        detail.state === "published"
            ? "border-primary/50 text-link"
            : detail.state === "archived"
              ? "text-muted-foreground"
              : "border-amber-500/40 text-amber-600 dark:text-amber-400";

    return (
        <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b pb-4">
                <div className="flex flex-wrap items-center gap-2">
                    <h1 className="text-xl font-semibold tracking-tight">{t("editorTitle")}</h1>
                    <Badge
                        variant="outline"
                        className={stateTone}
                    >
                        {stateLabel}
                    </Badge>
                    {dirty ? (
                        <Badge
                            variant="outline"
                            className="border-amber-500/40 text-amber-600 dark:text-amber-400"
                        >
                            {t("unsavedChanges")}
                        </Badge>
                    ) : (
                        <span className="text-xs text-muted-foreground">
                            {t("allChangesSaved")}
                        </span>
                    )}
                    {detail.publishedAt ? (
                        <span className="text-xs text-muted-foreground">
                            {t("publishedAt", {
                                time: formatDateTime(detail.publishedAt, uiLocale),
                            })}
                        </span>
                    ) : null}
                </div>
                <div className="flex items-center gap-2">
                    {canEdit ? (
                        <Button
                            variant="outline"
                            disabled={!dirty || pending}
                            onClick={() => void saveAll()}
                        >
                            {t("saveButton")}
                        </Button>
                    ) : null}
                    {canPublish ? (
                        <Button
                            disabled={pending || !canAttemptPublish}
                            onClick={() => void openPublish()}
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
            && blocker.state !== "blocked" ? (
                <Alert variant="destructive">
                    <TriangleAlertIcon />
                    <AlertTitle>{t("actionFailed")}</AlertTitle>
                    <AlertDescription>{error}</AlertDescription>
                </Alert>
            ) : null}

            <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1fr)_340px]">
                <div className="space-y-4">
                    <Card>
                        <CardHeader className="border-b">
                            <CardTitle className="flex flex-wrap items-center gap-2 text-base">
                                <FileTextIcon className="size-4 text-muted-foreground" />
                                {t("contentTitle")}
                                {activeLocale === defaultLocale ? (
                                    <Badge variant="outline">{t("sourceLocaleBadge")}</Badge>
                                ) : activeTranslation ? (
                                    <Badge
                                        variant="outline"
                                        className="border-primary/50 text-link"
                                    >
                                        {t("translatedBadge")}
                                    </Badge>
                                ) : (
                                    <Badge variant="destructive">
                                        {t("missingTranslationBadge")}
                                    </Badge>
                                )}
                            </CardTitle>
                            {activeLocale !== defaultLocale && canEdit ? (
                                <CardAction>
                                    <Button
                                        size="sm"
                                        variant="outline"
                                        onClick={copyDefault}
                                        disabled={
                                            readOnly || !defaultTranslation || translationDirty
                                        }
                                    >
                                        <CopyIcon />
                                        {t("copyFromDefaultButton")}
                                    </Button>
                                </CardAction>
                            ) : null}
                        </CardHeader>
                        <CardContent className="space-y-4 pt-4">
                            <div className="space-y-2">
                                <Label>{t("languageLabel")}</Label>
                                <Select
                                    items={localeItems}
                                    value={activeLocale}
                                    onValueChange={(value) => {
                                        if (typeof value === "string") {
                                            requestLocale(value);
                                        }
                                    }}
                                    disabled={pending}
                                >
                                    <SelectTrigger className="w-full">
                                        <SelectValue />
                                    </SelectTrigger>
                                    <SelectContent
                                        alignItemWithTrigger={false}
                                        className="min-w-0"
                                    >
                                        {supportedLocales.map((locale) => (
                                            <SelectItem
                                                key={locale}
                                                value={locale}
                                            >
                                                {localeOptionLabel(locale)}
                                            </SelectItem>
                                        ))}
                                    </SelectContent>
                                </Select>
                            </div>

                            {activeTranslation ? (
                                activeTranslation.stale ? (
                                    <Alert className="border-warning/40 bg-warning/10 text-warning">
                                        <TriangleAlertIcon />
                                        <AlertTitle>{t("bannerStaleTitle")}</AlertTitle>
                                        <AlertDescription className="text-warning">
                                            {t("bannerStaleDesc")}
                                        </AlertDescription>
                                    </Alert>
                                ) : null
                            ) : activeLocale === defaultLocale ? (
                                <Alert className="border-info/40 bg-info/10 text-info">
                                    <InfoIcon />
                                    <AlertTitle>{t("bannerFillDefaultTitle")}</AlertTitle>
                                    <AlertDescription className="text-info">
                                        {t("bannerFillDefaultDesc")}
                                    </AlertDescription>
                                </Alert>
                            ) : (
                                <Alert className="border-warning/40 bg-warning/10 text-warning">
                                    <TriangleAlertIcon />
                                    <AlertTitle>{t("bannerUntranslatedTitle")}</AlertTitle>
                                    {canEdit ? (
                                        <AlertDescription className="text-warning">
                                            {t("bannerUntranslatedDesc")}
                                        </AlertDescription>
                                    ) : null}
                                </Alert>
                            )}

                            <div className="space-y-2">
                                <Label htmlFor="announcement-title">{t("titleLabel")}</Label>
                                <Input
                                    id="announcement-title"
                                    value={title}
                                    maxLength={120}
                                    placeholder={t("titlePlaceholder")}
                                    disabled={readOnly}
                                    aria-invalid={Boolean(fieldErrors.title)}
                                    onChange={(event) => {
                                        setTitle(event.target.value);
                                        clearFieldError("title");
                                        setTranslationDirty(true);
                                    }}
                                />
                                {fieldErrors.title ? (
                                    <p className="text-xs text-destructive">{fieldErrors.title}</p>
                                ) : null}
                                <p className="text-xs text-muted-foreground">
                                    {t("titleCountCaption", { count: title.length })}
                                </p>
                            </div>

                            <div className="space-y-2">
                                <Tabs
                                    value={previewMode}
                                    onValueChange={(value) => {
                                        if (typeof value === "string") {
                                            setPreviewMode(value);
                                        }
                                    }}
                                >
                                    <div className="flex items-center justify-between gap-2">
                                        <Label>{t("bodyLabel")}</Label>
                                        <TabsList aria-label={t("bodyModeAriaLabel")}>
                                            <TabsTrigger value="write">
                                                {t("modeWrite")}
                                            </TabsTrigger>
                                            <TabsTrigger
                                                value="preview"
                                                disabled={pending || !bodyMarkdown.trim()}
                                            >
                                                {t("modePreview")}
                                            </TabsTrigger>
                                        </TabsList>
                                    </div>
                                    <div className="rounded-lg border">
                                        {fieldErrors.bodyMarkdown ? (
                                            <p className="px-3 pt-2 text-xs text-destructive">
                                                {fieldErrors.bodyMarkdown}
                                            </p>
                                        ) : null}
                                        <TabsContent
                                            value="write"
                                            className="p-0"
                                        >
                                            <Textarea
                                                rows={14}
                                                maxLength={20_000}
                                                aria-label={t("bodyLabel")}
                                                placeholder={t("bodyPlaceholder")}
                                                value={bodyMarkdown}
                                                disabled={readOnly}
                                                aria-invalid={Boolean(fieldErrors.bodyMarkdown)}
                                                className="min-h-64 rounded-lg border-0 shadow-none focus-visible:ring-0"
                                                onChange={(event) => {
                                                    setBodyMarkdown(event.target.value);
                                                    clearFieldError("bodyMarkdown");
                                                    setTranslationDirty(true);
                                                }}
                                            />
                                        </TabsContent>
                                        <TabsContent
                                            value="preview"
                                            className="min-h-64 p-4"
                                        >
                                            {previewHtml ? (
                                                <div
                                                    className="space-y-2 text-sm [&_a]:text-link [&_a]:underline [&_blockquote]:border-l-2 [&_blockquote]:pl-3 [&_blockquote]:text-muted-foreground [&_code]:rounded [&_code]:bg-muted [&_code]:px-1 [&_h1]:text-lg [&_h1]:font-semibold [&_h2]:text-base [&_h2]:font-semibold [&_li]:ml-4 [&_ol]:list-decimal [&_pre]:overflow-auto [&_pre]:rounded [&_pre]:bg-muted [&_pre]:p-3 [&_ul]:list-disc"
                                                    dangerouslySetInnerHTML={{
                                                        __html: previewHtml,
                                                    }}
                                                />
                                            ) : (
                                                <p className="text-sm text-muted-foreground">
                                                    {t("bodyPreviewEmpty")}
                                                </p>
                                            )}
                                        </TabsContent>
                                        <div className="flex items-center justify-between gap-2 border-t px-3 py-2 text-xs text-muted-foreground">
                                            <span>{t("bodyFooterHint")}</span>
                                            <span>
                                                {t("charCount", { count: bodyMarkdown.length })}
                                            </span>
                                        </div>
                                    </div>
                                </Tabs>
                            </div>

                            <div className="space-y-2">
                                <Label>{t("actionsLabel", { count: actions.length })}</Label>
                                <div className="space-y-2">
                                    {actions.map((action, index) => (
                                        <div
                                            key={index}
                                            className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)_auto]"
                                        >
                                            <div className="space-y-1">
                                                <Input
                                                    value={action.label}
                                                    maxLength={40}
                                                    placeholder={t("actionLabelPlaceholder")}
                                                    aria-label={t("actionLabel", {
                                                        number: index + 1,
                                                    })}
                                                    disabled={readOnly}
                                                    aria-invalid={Boolean(
                                                        fieldErrors[`actions.${index}.label`],
                                                    )}
                                                    onChange={(event) => {
                                                        const next = [...actions];
                                                        next[index] = {
                                                            ...action,
                                                            label: event.target.value,
                                                        };
                                                        setActions(next);
                                                        clearFieldError(`actions.${index}.label`);
                                                        setTranslationDirty(true);
                                                    }}
                                                />
                                                {fieldErrors[`actions.${index}.label`] ? (
                                                    <p className="text-xs text-destructive">
                                                        {fieldErrors[`actions.${index}.label`]}
                                                    </p>
                                                ) : null}
                                            </div>
                                            <div className="space-y-1">
                                                <Input
                                                    value={action.url}
                                                    placeholder="https://example.com"
                                                    aria-label={t("actionUrl", {
                                                        number: index + 1,
                                                    })}
                                                    disabled={readOnly}
                                                    aria-invalid={Boolean(
                                                        fieldErrors[`actions.${index}.url`],
                                                    )}
                                                    onChange={(event) => {
                                                        const next = [...actions];
                                                        next[index] = {
                                                            ...action,
                                                            url: event.target.value,
                                                        };
                                                        setActions(next);
                                                        clearFieldError(`actions.${index}.url`);
                                                        setTranslationDirty(true);
                                                    }}
                                                />
                                                {fieldErrors[`actions.${index}.url`] ? (
                                                    <p className="text-xs text-destructive">
                                                        {fieldErrors[`actions.${index}.url`]}
                                                    </p>
                                                ) : null}
                                            </div>
                                            <Button
                                                type="button"
                                                variant="ghost"
                                                size="icon"
                                                aria-label={t("deleteActionAriaLabel")}
                                                title={t("deleteActionAriaLabel")}
                                                disabled={readOnly}
                                                onClick={() => {
                                                    setActions(
                                                        actions.filter((_, i) => i !== index),
                                                    );
                                                    setError(null);
                                                    setTranslationDirty(true);
                                                }}
                                            >
                                                <Trash2Icon />
                                            </Button>
                                        </div>
                                    ))}
                                    <Button
                                        type="button"
                                        size="sm"
                                        variant="outline"
                                        disabled={readOnly || actions.length >= 3}
                                        onClick={() => {
                                            setActions([...actions, { label: "", url: "" }]);
                                            setTranslationDirty(true);
                                        }}
                                    >
                                        <PlusIcon />
                                        {t("addActionButton")}
                                    </Button>
                                </div>
                                <p className="text-xs text-muted-foreground">
                                    {t("actionsCaption")}
                                </p>
                            </div>

                            <div className="flex items-start gap-3 rounded-lg border p-3">
                                <Checkbox
                                    id="announcement-reviewed"
                                    checked={reviewed}
                                    disabled={readOnly}
                                    onCheckedChange={(checked) => {
                                        setReviewed(checked === true);
                                        setTranslationDirty(true);
                                    }}
                                />
                                <div className="space-y-0.5">
                                    <Label htmlFor="announcement-reviewed">
                                        {t("reviewedTitle")}
                                    </Label>
                                    <p className="text-xs text-muted-foreground">
                                        {t("reviewedDesc")}
                                    </p>
                                </div>
                            </div>
                        </CardContent>
                    </Card>
                </div>

                <aside className="space-y-4 xl:sticky xl:top-20">
                    <Card>
                        <CardHeader>
                            <CardTitle className="flex items-center gap-2 text-sm font-semibold">
                                <CircleCheckIcon className="size-4 text-muted-foreground" />
                                {t("checklistTitle")}
                            </CardTitle>
                        </CardHeader>
                        <CardContent className="space-y-3">
                            <Checklist
                                items={[
                                    {
                                        ok: Boolean(defaultTranslation),
                                        label: t("checklistDefaultCreated"),
                                    },
                                    {
                                        ok: Boolean(checklistTitle.trim()),
                                        label: t("checklistDefaultTitle"),
                                    },
                                    {
                                        ok: Boolean(checklistBody.trim()),
                                        label: t("checklistDefaultBody"),
                                    },
                                    {
                                        ok: !timeInvalid,
                                        label: t("checklistWindowValid"),
                                    },
                                ]}
                            />
                            {dirty ? (
                                <p className="text-xs text-muted-foreground">
                                    {t("checklistAutoSaveHint")}
                                </p>
                            ) : null}
                        </CardContent>
                    </Card>

                    <Card>
                        <CardHeader>
                            <CardTitle className="flex items-center gap-2 text-sm font-semibold">
                                <ClockIcon className="size-4 text-muted-foreground" />
                                {t("scheduleTitle")}
                            </CardTitle>
                            {startsAt || endsAt ? (
                                <CardAction>
                                    <Button
                                        size="sm"
                                        variant="ghost"
                                        disabled={readOnly}
                                        onClick={() => {
                                            setStartsAt("");
                                            setEndsAt("");
                                            clearFieldError("endsAt");
                                            setMetaDirty(true);
                                        }}
                                    >
                                        {t("clearScheduleButton")}
                                    </Button>
                                </CardAction>
                            ) : null}
                        </CardHeader>
                        <CardContent className="space-y-3">
                            <div className="space-y-2">
                                <Label htmlFor="announcement-starts-at">{t("startsAtLabel")}</Label>
                                <Input
                                    id="announcement-starts-at"
                                    type="datetime-local"
                                    value={startsAt}
                                    disabled={readOnly}
                                    onChange={(event) => {
                                        setStartsAt(event.target.value);
                                        clearFieldError("endsAt");
                                        setMetaDirty(true);
                                    }}
                                />
                                <p className="text-xs text-muted-foreground">
                                    {t("startsAtCaption")}
                                </p>
                            </div>
                            <div className="space-y-2">
                                <Label htmlFor="announcement-ends-at">{t("endsAtLabel")}</Label>
                                <Input
                                    id="announcement-ends-at"
                                    type="datetime-local"
                                    value={endsAt}
                                    disabled={readOnly}
                                    aria-invalid={timeInvalid || Boolean(fieldErrors.endsAt)}
                                    onChange={(event) => {
                                        setEndsAt(event.target.value);
                                        clearFieldError("endsAt");
                                        setMetaDirty(true);
                                    }}
                                />
                                {timeInvalid || fieldErrors.endsAt ? (
                                    <p className="text-xs text-destructive">{t("endsAtInvalid")}</p>
                                ) : (
                                    <p className="text-xs text-muted-foreground">
                                        {t("endsAtCaption")}
                                    </p>
                                )}
                            </div>
                        </CardContent>
                    </Card>

                    <Card>
                        <CardHeader>
                            <CardTitle className="flex items-center gap-2 text-sm font-semibold">
                                <SlidersHorizontalIcon className="size-4 text-muted-foreground" />
                                {t("audienceTitle")}
                            </CardTitle>
                        </CardHeader>
                        <CardContent className="space-y-4">
                            <div className="space-y-2">
                                <Label>{t("channelScopeLabel")}</Label>
                                {channelOptions.length > 0 ? (
                                    <div className="flex flex-wrap gap-1.5">
                                        {channelOptions.map((channel) => (
                                            <Chip
                                                key={channel}
                                                selected={selectedChannelSet.has(channel)}
                                                disabled={readOnly}
                                                onClick={() => {
                                                    setScopeChannels((current) =>
                                                        toggleListToken(current, channel),
                                                    );
                                                    clearFieldError("scopeChannels");
                                                    setMetaDirty(true);
                                                }}
                                            >
                                                {channel}
                                            </Chip>
                                        ))}
                                    </div>
                                ) : (
                                    <p className="text-xs text-muted-foreground">
                                        {t("noChannelsAvailable")}
                                    </p>
                                )}
                                {invalidChannels.length > 0 || fieldErrors.scopeChannels ? (
                                    <p className="text-xs text-destructive">
                                        {fieldErrors.scopeChannels
                                            ?? t("invalidChannelsError", {
                                                channels: invalidChannels.join(t("listSeparator")),
                                            })}
                                    </p>
                                ) : (
                                    <p className="text-xs text-muted-foreground">
                                        {channelScope.length === 0
                                            ? t("channelScopeAllCaption")
                                            : t("channelScopeSelectedCaption", {
                                                  channels: channelScope.join(t("listSeparator")),
                                              })}
                                    </p>
                                )}
                            </div>

                            <div className="space-y-2">
                                <Label>{t("platformScopeLabel")}</Label>
                                <div className="flex flex-wrap gap-1.5">
                                    {PLATFORM_VALUES.map((platform) => (
                                        <Chip
                                            key={platform}
                                            selected={selectedPlatformSet.has(platform)}
                                            disabled={readOnly}
                                            onClick={() => {
                                                setScopePlatforms((current) =>
                                                    toggleListToken(current, platform),
                                                );
                                                clearFieldError("scopePlatforms");
                                                setMetaDirty(true);
                                            }}
                                        >
                                            {PLATFORM_LABELS[platform]}
                                        </Chip>
                                    ))}
                                </div>
                                {invalidPlatforms.length > 0 ? (
                                    <p className="text-xs text-destructive">
                                        {t("invalidPlatformsError", {
                                            platforms: PLATFORM_VALUES.join(t("listSeparator")),
                                        })}
                                    </p>
                                ) : (
                                    <p className="text-xs text-muted-foreground">
                                        {selectedPlatformSet.size === 0
                                            ? t("platformScopeAllCaption")
                                            : t("platformScopeSelectedCaption", {
                                                  platforms: Array.from(selectedPlatformSet).join(
                                                      t("listSeparator"),
                                                  ),
                                              })}
                                    </p>
                                )}
                            </div>

                            <div className="space-y-2">
                                <Label htmlFor="announcement-packages">
                                    {t("packageScopeLabel")}
                                </Label>
                                <Input
                                    id="announcement-packages"
                                    value={scopePackages}
                                    placeholder={t("packageScopePlaceholder")}
                                    disabled={readOnly}
                                    aria-invalid={Boolean(fieldErrors.scopePackages)}
                                    onChange={(event) => {
                                        setScopePackages(event.target.value);
                                        clearFieldError("scopePackages");
                                        setMetaDirty(true);
                                    }}
                                />
                                {fieldErrors.scopePackages ? (
                                    <p className="text-xs text-destructive">
                                        {fieldErrors.scopePackages}
                                    </p>
                                ) : null}
                                <div className="flex flex-wrap gap-1.5">
                                    {presets.map((preset) => (
                                        <Chip
                                            key={preset}
                                            selected={selectedPackageSet.has(preset)}
                                            disabled={readOnly}
                                            onClick={() => {
                                                setScopePackages((current) =>
                                                    toggleListToken(current, preset),
                                                );
                                                clearFieldError("scopePackages");
                                                setMetaDirty(true);
                                            }}
                                        >
                                            {preset}
                                        </Chip>
                                    ))}
                                </div>
                            </div>

                            <div className="flex items-start gap-3 rounded-lg border p-3">
                                <Checkbox
                                    id="announcement-pinned"
                                    checked={pinned}
                                    disabled={readOnly}
                                    onCheckedChange={(checked) => {
                                        setPinned(checked === true);
                                        setMetaDirty(true);
                                    }}
                                />
                                <div className="space-y-0.5">
                                    <Label htmlFor="announcement-pinned">{t("pinnedTitle")}</Label>
                                    <p className="text-xs text-muted-foreground">
                                        {t("pinnedDesc")}
                                    </p>
                                </div>
                            </div>
                        </CardContent>
                    </Card>

                    <Card>
                        <CardHeader>
                            <CardTitle className="flex items-center gap-2 text-sm font-semibold">
                                <GlobeIcon className="size-4 text-muted-foreground" />
                                {t("coverageTitle")}
                            </CardTitle>
                            <CardAction>
                                <Badge variant="secondary">
                                    {detail.translations.length} / {supportedLocales.length}
                                </Badge>
                            </CardAction>
                        </CardHeader>
                        <CardContent className="p-2">
                            <ul className="divide-y">
                                {supportedLocales.map((locale) => {
                                    const translation = detail.translations.find(
                                        (item) => item.locale === locale,
                                    );
                                    const isActive = locale === activeLocale;
                                    return (
                                        <li
                                            key={locale}
                                            className={cn(
                                                "flex items-center justify-between gap-2 rounded-md px-2 py-1.5",
                                                isActive && "bg-muted/50",
                                            )}
                                        >
                                            <Button
                                                size="sm"
                                                variant="ghost"
                                                className="h-7 px-2"
                                                disabled={pending}
                                                onClick={() => requestLocale(locale)}
                                            >
                                                {localeLabel(locale, uiLocale)}
                                                {locale === defaultLocale
                                                    ? t("sourceTagShort")
                                                    : ""}
                                            </Button>
                                            {translation ? (
                                                translation.stale ? (
                                                    <Badge
                                                        variant="outline"
                                                        className="border-amber-500/40 text-amber-600 dark:text-amber-400"
                                                    >
                                                        {t("coverageStale")}
                                                    </Badge>
                                                ) : translation.reviewedAt === null ? (
                                                    <Badge
                                                        variant="outline"
                                                        className="border-amber-500/40 text-amber-600 dark:text-amber-400"
                                                    >
                                                        {t("coverageUnreviewed")}
                                                    </Badge>
                                                ) : (
                                                    <Badge
                                                        variant="outline"
                                                        className="border-primary/50 text-link"
                                                    >
                                                        {t("coverageComplete")}
                                                    </Badge>
                                                )
                                            ) : (
                                                <Badge variant="destructive">
                                                    {t("coverageMissing")}
                                                </Badge>
                                            )}
                                        </li>
                                    );
                                })}
                            </ul>
                        </CardContent>
                    </Card>

                    {canEdit
                    && ((activeTranslation && activeLocale !== defaultLocale)
                        || canArchive
                        || (canDeleteDraft && detail.state === "draft")) ? (
                        <Card className="border-destructive/40">
                            <CardHeader>
                                <CardTitle className="flex items-center gap-2 text-sm font-semibold text-destructive">
                                    <TriangleAlertIcon className="size-4" />
                                    {t("dangerZoneTitle")}
                                </CardTitle>
                            </CardHeader>
                            <CardContent className="space-y-3">
                                {activeTranslation && activeLocale !== defaultLocale ? (
                                    <div className="flex items-start justify-between gap-3 rounded-lg border p-3">
                                        <div className="space-y-0.5">
                                            <p className="text-sm font-medium">
                                                {t("deleteTranslation", {
                                                    code: activeLocale,
                                                })}
                                            </p>
                                            <p className="text-xs text-muted-foreground">
                                                {dirty
                                                    ? t("translationDirty")
                                                    : t("deleteTranslationHint")}
                                            </p>
                                        </div>
                                        <Button
                                            size="sm"
                                            variant="destructive"
                                            disabled={pending || dirty}
                                            onClick={() => setRemoveTranslationOpen(true)}
                                        >
                                            {t("deleteTranslationButton")}
                                        </Button>
                                    </div>
                                ) : null}
                                {canArchive ? (
                                    <div className="flex items-start justify-between gap-3 rounded-lg border p-3">
                                        <div className="space-y-0.5">
                                            <p className="text-sm font-medium">
                                                {t("archiveRowTitle")}
                                            </p>
                                            <p className="text-xs text-muted-foreground">
                                                {dirty
                                                    ? t("archiveRowDirtyDesc")
                                                    : t("archiveRowDesc")}
                                            </p>
                                        </div>
                                        <Button
                                            size="sm"
                                            variant="destructive"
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
                                    <div className="flex items-start justify-between gap-3 rounded-lg border p-3">
                                        <div className="space-y-0.5">
                                            <p className="text-sm font-medium">
                                                {t("deleteDraftRowTitle")}
                                            </p>
                                            <p className="text-xs text-muted-foreground">
                                                {t("deleteDraftRowDesc")}
                                            </p>
                                        </div>
                                        <Button
                                            size="sm"
                                            variant="destructive"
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
                            </CardContent>
                        </Card>
                    ) : null}
                </aside>
            </div>

            <Dialog
                open={pendingLocale !== null}
                onOpenChange={(open) => {
                    if (!open && !pending) {
                        setPendingLocale(null);
                    }
                }}
            >
                <DialogContent className="sm:max-w-md">
                    <DialogHeader>
                        <DialogTitle>{t("switchLocaleDialogTitle")}</DialogTitle>
                        <DialogDescription>{t("switchLocaleDialogSubtitle")}</DialogDescription>
                    </DialogHeader>
                    {error ? (
                        <Alert variant="destructive">
                            <AlertDescription>{error}</AlertDescription>
                        </Alert>
                    ) : null}
                    <div className="space-y-2 text-sm">
                        <p>
                            <span className="text-muted-foreground">{t("targetLocaleLabel")}:</span>{" "}
                            {pendingLocale
                                ? `${localeLabel(pendingLocale, uiLocale)} (${pendingLocale})`
                                : null}
                        </p>
                        <p>{t("switchLocaleBody")}</p>
                    </div>
                    <DialogFooter>
                        <Button
                            variant="outline"
                            disabled={pending}
                            onClick={() => setPendingLocale(null)}
                        >
                            {t("continueEditingButton")}
                        </Button>
                        <Button
                            variant="destructive"
                            disabled={pending}
                            onClick={discardAndSwitchLocale}
                        >
                            {t("discardChangesButton")}
                        </Button>
                        <Button
                            disabled={pending}
                            onClick={() => void saveAndSwitchLocale()}
                        >
                            {t("saveAndSwitchButton")}
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>

            <Dialog
                open={blocker.state === "blocked"}
                onOpenChange={(open) => {
                    if (!open && blocker.state === "blocked" && !pending) {
                        blocker.reset?.();
                    }
                }}
            >
                <DialogContent className="sm:max-w-md">
                    <DialogHeader>
                        <DialogTitle>{t("unsavedNavDialogTitle")}</DialogTitle>
                        <DialogDescription>{t("unsavedNavDialogSubtitle")}</DialogDescription>
                    </DialogHeader>
                    {error ? (
                        <Alert variant="destructive">
                            <AlertDescription>{error}</AlertDescription>
                        </Alert>
                    ) : null}
                    <p className="text-sm text-muted-foreground">{t("unsavedNavBody")}</p>
                    <DialogFooter>
                        <Button
                            variant="outline"
                            disabled={pending}
                            onClick={() => blocker.reset?.()}
                        >
                            {t("continueEditingButton")}
                        </Button>
                        <Button
                            variant="destructive"
                            disabled={pending}
                            onClick={() => {
                                setError(null);
                                blocker.proceed?.();
                            }}
                        >
                            {t("discardAndLeaveButton")}
                        </Button>
                        <Button
                            disabled={pending}
                            onClick={() => void saveAndLeave()}
                        >
                            {t("saveAndLeaveButton")}
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>

            <Dialog
                open={publishOpen}
                onOpenChange={(open) => {
                    if (!open && !pending) {
                        setPublishOpen(false);
                        setPublishDetail(null);
                    }
                }}
            >
                <DialogContent className="sm:max-w-lg">
                    <DialogHeader>
                        <DialogTitle>{t("publishDialogTitle")}</DialogTitle>
                    </DialogHeader>
                    {error ? (
                        <Alert variant="destructive">
                            <AlertDescription>{error}</AlertDescription>
                        </Alert>
                    ) : null}
                    <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
                        <dt className="text-muted-foreground">{t("publishSummaryTitleLabel")}</dt>
                        <dd>{publishTranslation?.title || t("missingDefaultContent")}</dd>
                        <dt className="text-muted-foreground">
                            {t("publishSummaryCoverageLabel")}
                        </dt>
                        <dd>
                            {t("publishSummaryCoverageValue", {
                                filled: reviewedCount,
                                total: supportedLocales.length,
                                defaultLocale: localeLabel(defaultLocale, uiLocale),
                            })}
                        </dd>
                        <dt className="text-muted-foreground">{t("publishSummaryScopeLabel")}</dt>
                        <dd>
                            {t("publishSummaryScopeValue", {
                                channels:
                                    publishDetail?.scopeChannels.join(", ") || t("scopeUnlimited"),
                                platforms:
                                    publishDetail?.scopePlatforms.join(", ") || t("scopeUnlimited"),
                                packages:
                                    publishDetail?.scopePackages.join(", ") || t("scopeUnlimited"),
                            })}
                        </dd>
                        <dt className="text-muted-foreground">
                            {t("publishSummaryScheduleLabel")}
                        </dt>
                        <dd>
                            {publishDetail?.startsAt
                                ? formatDateTime(publishDetail.startsAt, uiLocale)
                                : t("scheduleImmediate")}{" "}
                            →{" "}
                            {publishDetail?.endsAt
                                ? formatDateTime(publishDetail.endsAt, uiLocale)
                                : t("scheduleIndefinite")}
                        </dd>
                    </dl>
                    <p className="text-xs text-muted-foreground">
                        {reviewedCount < supportedLocales.length
                            ? t("publishHintFallback")
                            : t("publishHintFull")}
                    </p>
                    <DialogFooter>
                        <Button
                            variant="outline"
                            disabled={pending}
                            onClick={() => {
                                setPublishOpen(false);
                                setPublishDetail(null);
                            }}
                        >
                            {tCommon("cancel")}
                        </Button>
                        <Button
                            disabled={pending}
                            onClick={() =>
                                void transition(
                                    "publish",
                                    publishDetail?.rowVersion ?? detail.rowVersion,
                                )
                            }
                        >
                            {t("publishButton")}
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>

            <Dialog
                open={archiveOpen}
                onOpenChange={(open) => {
                    if (!open && !pending) {
                        setArchiveOpen(false);
                    }
                }}
            >
                <DialogContent className="sm:max-w-md">
                    <DialogHeader>
                        <DialogTitle>{t("archiveDialogTitle")}</DialogTitle>
                        <DialogDescription>{t("archiveDialogDesc")}</DialogDescription>
                    </DialogHeader>
                    {error ? (
                        <Alert variant="destructive">
                            <AlertDescription>{error}</AlertDescription>
                        </Alert>
                    ) : null}
                    <DialogFooter>
                        <Button
                            variant="outline"
                            disabled={pending}
                            onClick={() => setArchiveOpen(false)}
                        >
                            {tCommon("cancel")}
                        </Button>
                        <Button
                            variant="destructive"
                            disabled={pending}
                            onClick={() => void transition("archive", detail.rowVersion)}
                        >
                            {t("archiveConfirmButton")}
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>

            <Dialog
                open={removeTranslationOpen}
                onOpenChange={(open) => {
                    if (!open && !pending) {
                        setRemoveTranslationOpen(false);
                    }
                }}
            >
                <DialogContent className="sm:max-w-md">
                    <DialogHeader>
                        <DialogTitle>{t("deleteTranslation", { code: activeLocale })}</DialogTitle>
                        <DialogDescription>
                            {t("deleteTranslationConfirm", {
                                title: activeTranslation?.title ?? "",
                            })}
                        </DialogDescription>
                    </DialogHeader>
                    <DialogFooter>
                        <Button
                            variant="outline"
                            disabled={pending}
                            onClick={() => setRemoveTranslationOpen(false)}
                        >
                            {tCommon("cancel")}
                        </Button>
                        <Button
                            variant="destructive"
                            disabled={pending}
                            onClick={() => void deleteTranslation()}
                        >
                            {t("deleteTranslationButton")}
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>

            <Dialog
                open={deleteOpen}
                onOpenChange={(open) => {
                    if (!open && !pending) {
                        setDeleteOpen(false);
                    }
                }}
            >
                <DialogContent className="sm:max-w-md">
                    <DialogHeader>
                        <DialogTitle>{t("deleteDialogTitle")}</DialogTitle>
                        <DialogDescription>{t("deleteDialogDesc")}</DialogDescription>
                    </DialogHeader>
                    {error ? (
                        <Alert variant="destructive">
                            <AlertDescription>{error}</AlertDescription>
                        </Alert>
                    ) : null}
                    <DialogFooter>
                        <Button
                            variant="outline"
                            disabled={pending}
                            onClick={() => setDeleteOpen(false)}
                        >
                            {tCommon("cancel")}
                        </Button>
                        <Button
                            variant="destructive"
                            disabled={pending}
                            onClick={() => void deleteDraft()}
                        >
                            {tCommon("delete")}
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
        </div>
    );
}
