"use client";

import { ConfirmDialog } from "@/components/admin/confirm-dialog";
import { DialogOptionRow } from "@/components/admin/dialog-option-row";
import { useFlash } from "@/components/admin/flash";
import { SUPPORTED_LOCALES } from "@/infrastructure/i18n/locales";
import { apiFetch } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import type { AnnouncementAction, AnnouncementDetailDto } from "@/modules/announcements/schemas";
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
import { useRouter } from "next/navigation";
import React, { useEffect, useRef, useState } from "react";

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

const PACKAGE_PRESETS = ["portable", "installer", "deb", "rpm", "appimage", "macos-app"] as const;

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
    const [startsAt, setStartsAt] = useState(toLocalInput(initialAnnouncement.startsAt));
    const [endsAt, setEndsAt] = useState(toLocalInput(initialAnnouncement.endsAt));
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
            ? "已发布"
            : detail.state === "archived"
                ? "已归档"
                : "草稿";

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

    function friendlyError(error: unknown, fallback: string): string {
        const message = error instanceof Error
            ? error.message
            : fallback;
        if (/ROW_VERSION|row version|版本冲突|已被(其他)?人修改/i.test(message)) {
            return "公告已被其他人修改，请刷新页面后重新编辑。";
        }
        return message;
    }

    async function saveAll(): Promise<AnnouncementDetailDto | null> {
        if (!canEdit || pending) {
            return null;
        }
        if (!dirty) {
            return detail;
        }
        if (metaDirty && invalidChannels.length > 0) {
            setError(`频道不存在：${invalidChannels.join(", ")}`);
            return null;
        }
        if (metaDirty && invalidPlatforms.length > 0) {
            setError(`平台必须是 ${platformScopeValues.join("、")}`);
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
            showFlash("公告已保存", "success");
            router.refresh();
            return current;
        } catch (submitError) {
            setError(friendlyError(submitError, "保存失败"));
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
            setError("默认语言的标题和正文必须填写后才能发布。");
            return;
        }
        if (startsAt && endsAt && new Date(endsAt) <= new Date(startsAt)) {
            setError("结束时间必须晚于开始时间。");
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
            showFlash(action === "publish"
                ? "公告已发布"
                : "公告已归档", "success");
            router.refresh();
        } catch (submitError) {
            setError(friendlyError(submitError, "操作失败"));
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
            setError(submitError instanceof Error
                ? submitError.message
                : "删除失败");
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
            showFlash("已从默认语言复制，标记为待审阅", "success");
            router.refresh();
        } catch (submitError) {
            setError(submitError instanceof Error
                ? submitError.message
                : "复制失败");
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
            setError(submitError instanceof Error
                ? submitError.message
                : "预览失败");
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
                        ? <Label variant="attention">未保存的修改</Label>
                        : (
                            <Text size="small" style={{ color: "var(--fgColor-muted)" }}>
                                所有更改已保存
                            </Text>
                        )}
                    {detail.publishedAt
                        ? (
                            <Text size="small" style={{ color: "var(--fgColor-muted)" }}>
                                · 发布于 {formatDateTime(detail.publishedAt)}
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
                                保存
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
                                发布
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
                                <span>公告内容</span>
                                {activeLocale === defaultLocale
                                    ? <Label variant="accent">源语言</Label>
                                    : activeTranslation
                                        ? <Label variant="success">已翻译</Label>
                                        : <Label variant="danger">缺失译文</Label>}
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
                                        从默认语言复制
                                    </Button>
                                )
                                : null}
                        </div>

                        <div className="gh-box-body">
                            <FormControl disabled={pending}>
                                <FormControl.Label>语言</FormControl.Label>
                                <Select
                                    block
                                    value={activeLocale}
                                    onChange={(event) => requestLocale(event.target.value)}
                                >
                                    {supportedLocales.map((locale) => (
                                        <Select.Option key={locale} value={locale}>
                                            {localeLabel(locale)} ({locale})
                                            {locale === defaultLocale
                                                ? " · 源语言"
                                                : ""}
                                            {!availableLocales.has(locale)
                                                ? " · 缺失"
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
                                                title="请先完善默认语言内容"
                                                description="填写默认语言的标题与正文后即可保存并发布此公告。"
                                            />
                                        )
                                        : (
                                            <Banner
                                                variant="warning"
                                                title="当前语言尚未翻译，客户端将回退展示默认语言"
                                                description={
                                                    canEdit
                                                        ? "可直接填写译文，或点击右上角“从默认语言复制”快速起草。"
                                                        : undefined
                                                }
                                            />
                                        )
                                )
                                : activeTranslation.stale
                                    ? (
                                        <Banner
                                            variant="warning"
                                            title="默认语言已更新，当前译文可能已过时"
                                            description="核对并保存当前语言译文后，将同步更新源版本号。"
                                        />
                                    )
                                    : null}

                            <FormControl disabled={!canEdit || pending}>
                                <FormControl.Label>标题</FormControl.Label>
                                <TextInput
                                    block
                                    value={title}
                                    maxLength={120}
                                    placeholder="输入清晰简明的公告标题…"
                                    onChange={(event) => {
                                        setTitle(event.target.value);
                                        setTranslationDirty(true);
                                    }}
                                />
                                <FormControl.Caption>
                                    已输入 {title.length} / 120 字
                                </FormControl.Caption>
                            </FormControl>

                            <div className="gh-md-composer">
                                <div className="gh-md-composer-header">
                                    <Text size="small" weight="semibold">正文</Text>
                                    <SegmentedControl aria-label="正文模式" size="small">
                                        <SegmentedControl.Button
                                            selected={previewMode === "write"}
                                            onClick={() => setPreviewMode("write")}
                                        >
                                            编写
                                        </SegmentedControl.Button>
                                        <SegmentedControl.Button
                                            selected={previewMode === "preview"}
                                            onClick={() => {
                                                void preview();
                                            }}
                                            disabled={pending || !bodyMarkdown.trim()}
                                        >
                                            预览
                                        </SegmentedControl.Button>
                                    </SegmentedControl>
                                </div>
                                <div className="gh-md-composer-body">
                                    {previewMode === "write"
                                        ? (
                                            <textarea
                                                className="gh-md-textarea"
                                                rows={14}
                                                aria-label="正文"
                                                placeholder="支持 Markdown 语法，例如标题、粗体、列表与链接…"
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
                                                    <Text size="small">暂无可预览的正文内容</Text>
                                                </div>
                                            )}
                                </div>
                                <div className="gh-md-composer-footer">
                                    <span>支持 GitHub 风格 Markdown，原始 HTML 会被安全过滤</span>
                                    <span>{bodyMarkdown.length} 字符</span>
                                </div>
                            </div>

                            <FormControl disabled={!canEdit || pending}>
                                <FormControl.Label>
                                    操作按钮（{actions.length} / 3）
                                </FormControl.Label>
                                <div style={{ display: "grid", gap: 8, width: "100%" }}>
                                    {actions.map((action, index) => (
                                        <div key={index} className="gh-action-row">
                                            <TextInput
                                                block
                                                value={action.label}
                                                placeholder="按钮文案，如 查看详情"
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
                                                aria-label="删除按钮"
                                                title="删除按钮"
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
                                            添加操作按钮
                                        </Button>
                                    </div>
                                </div>
                                <FormControl.Caption>
                                    最多附带 3 个外链操作按钮，将展示在客户端公告底部。
                                </FormControl.Caption>
                            </FormControl>

                            <div className="gh-dialog-option-list">
                                <DialogOptionRow
                                    title="标记当前译文已审阅"
                                    description="确认此语言内容核对无误后勾选；从默认语言复制的内容默认标记为待审阅。"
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
                                <span>发布前检查</span>
                            </span>
                        </div>
                        <div className="gh-box-body" style={{ gap: 10 }}>
                            <div className="gh-checklist">
                                <ChecklistItem ok={Boolean(defaultTranslation)}>
                                    默认语言翻译已创建
                                </ChecklistItem>
                                <ChecklistItem ok={Boolean(checklistTitle.trim())}>
                                    默认语言标题已填写
                                </ChecklistItem>
                                <ChecklistItem ok={Boolean(checklistBody.trim())}>
                                    默认语言正文已填写
                                </ChecklistItem>
                                <ChecklistItem ok={!timeInvalid}>
                                    展示时间窗口有效
                                </ChecklistItem>
                            </div>
                            {dirty
                                ? (
                                    <Text size="small" style={{ color: "var(--fgColor-muted)" }}>
                                        存在未保存修改，点击“发布”时会自动先保存。
                                    </Text>
                                )
                                : null}
                        </div>
                    </section>

                    <section className="gh-box">
                        <div className="gh-box-header">
                            <span className="gh-box-title">
                                <ClockIcon size={16}/>
                                <span>展示时间</span>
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
                                        清空
                                    </Button>
                                )
                                : null}
                        </div>
                        <div className="gh-box-body" style={{ gap: 12 }}>
                            <FormControl disabled={!canEdit || pending}>
                                <FormControl.Label>开始时间</FormControl.Label>
                                <TextInput
                                    block
                                    type="datetime-local"
                                    value={startsAt}
                                    onChange={(event) => {
                                        setStartsAt(event.target.value);
                                        setMetaDirty(true);
                                    }}
                                />
                                <FormControl.Caption>留空表示发布后立即生效。</FormControl.Caption>
                            </FormControl>
                            <FormControl disabled={!canEdit || pending}>
                                <FormControl.Label>结束时间</FormControl.Label>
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
                                            结束时间必须晚于开始时间
                                        </FormControl.Validation>
                                    )
                                    : (
                                        <FormControl.Caption>留空表示长期展示。</FormControl.Caption>
                                    )}
                            </FormControl>
                        </div>
                    </section>

                    <section className="gh-box">
                        <div className="gh-box-header">
                            <span className="gh-box-title">
                                <SlidersIcon size={16}/>
                                <span>受众与置顶</span>
                            </span>
                        </div>
                        <div className="gh-box-body" style={{ gap: 14 }}>
                            <FormControl disabled={!canEdit || pending}>
                                <FormControl.Label>频道范围</FormControl.Label>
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
                                            该项目暂无可选频道。
                                        </Text>
                                    )}
                                {invalidChannels.length > 0
                                    ? (
                                        <FormControl.Validation variant="error">
                                            频道不存在：{invalidChannels.join(", ")}
                                        </FormControl.Validation>
                                    )
                                    : (
                                        <FormControl.Caption>
                                            {channelScope.length === 0
                                                ? "未选择时对所有频道生效。"
                                                : `仅对 ${channelScope.join("、")} 频道生效。`}
                                        </FormControl.Caption>
                                    )}
                            </FormControl>

                            <FormControl disabled={!canEdit || pending}>
                                <FormControl.Label>平台范围</FormControl.Label>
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
                                            平台必须是 {platformScopeValues.join("、")}
                                        </FormControl.Validation>
                                    )
                                    : (
                                        <FormControl.Caption>
                                            {selectedPlatformSet.size === 0
                                                ? "未选择时对所有操作系统生效。"
                                                : `仅对 ${Array.from(selectedPlatformSet).join("、")} 生效。`}
                                        </FormControl.Caption>
                                    )}
                            </FormControl>

                            <FormControl disabled={!canEdit || pending}>
                                <FormControl.Label>安装包范围</FormControl.Label>
                                <TextInput
                                    block
                                    value={scopePackages}
                                    placeholder="留空表示不限制，例如 portable, deb"
                                    onChange={(event) => {
                                        setScopePackages(event.target.value);
                                        setMetaDirty(true);
                                    }}
                                />
                                <div className="gh-chip-group" style={{ marginTop: 6 }}>
                                    {PACKAGE_PRESETS.map((preset) => {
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
                                    title="置顶公告"
                                    description="在客户端公告列表顶部优先展示。"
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
                                <span>翻译覆盖</span>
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
                                                ? "（源）"
                                                : ""}
                                        </Button>
                                        {!translation
                                            ? <Label variant="danger">缺失</Label>
                                            : translation.sourceVersion < detail.sourceVersion
                                                ? <Label variant="attention">陈旧</Label>
                                                : translation.reviewedAt === null
                                                    ? <Label variant="attention">待审阅</Label>
                                                    : <Label variant="success">完成</Label>}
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
                                        <span>危险区</span>
                                    </span>
                                </div>
                                <div className="gh-box-list">
                                    {canArchive
                                        ? (
                                            <div className="gh-danger-row">
                                                <div className="gh-danger-copy">
                                                    <Text size="small"
                                                          weight="semibold">归档此公告</Text>
                                                    <Text size="small"
                                                          style={{ color: "var(--fgColor-muted)" }}>
                                                        {dirty
                                                            ? "请先保存更改后再归档。"
                                                            : "归档后公开接口不再返回此公告。"}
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
                                                    归档公告
                                                </Button>
                                            </div>
                                        )
                                        : null}
                                    {canDeleteDraft && detail.state === "draft"
                                        ? (
                                            <div className="gh-danger-row">
                                                <div className="gh-danger-copy">
                                                    <Text size="small"
                                                          weight="semibold">删除公告草稿</Text>
                                                    <Text size="small"
                                                          style={{ color: "var(--fgColor-muted)" }}>
                                                        永久删除草稿及其所有语言翻译。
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
                                                    删除草稿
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
                        title="切换语言"
                        subtitle="当前语言存在尚未保存的更改。"
                        width="medium"
                        onClose={() => {
                            if (!pending) {
                                setPendingLocale(null);
                            }
                        }}
                        footerButtons={[
                            {
                                content: "继续编辑",
                                onClick: () => setPendingLocale(null),
                                disabled: pending,
                            },
                            {
                                content: "放弃修改",
                                buttonType: "danger",
                                onClick: discardAndSwitchLocale,
                                disabled: pending,
                            },
                            {
                                content: "保存并切换",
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
                                    <span className="gh-dialog-kv-label">目标语言</span>
                                    <span className="gh-dialog-kv-value">
                                        {localeLabel(pendingLocale)} (<code
                                        className="gh-code">{pendingLocale}</code>)
                                    </span>
                                </div>
                            </div>
                            <Text>
                                切换前可以选择保存当前修改，或直接放弃未保存内容。
                            </Text>
                        </div>
                    </Dialog>
                )
                : null}

            {pendingNavigation
                ? (
                    <Dialog
                        title="未保存的修改"
                        subtitle="离开当前编辑页将丢失尚未保存的内容。"
                        width="medium"
                        onClose={() => {
                            if (!pending) {
                                setPendingNavigation(null);
                            }
                        }}
                        footerButtons={[
                            {
                                content: "继续编辑",
                                onClick: () => setPendingNavigation(null),
                                disabled: pending,
                            },
                            {
                                content: "放弃并离开",
                                buttonType: "danger",
                                onClick: discardAndNavigate,
                                disabled: pending,
                            },
                            {
                                content: "保存并离开",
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
                                离开此页面前，需要先保存当前公告的修改吗？
                            </Text>
                        </div>
                    </Dialog>
                )
                : null}

            {publishOpen
                ? (
                    <ConfirmDialog
                        title="发布公告"
                        confirmLabel="发布"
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
                                <span className="gh-dialog-kv-label">公告标题</span>
                                <span className="gh-dialog-kv-value">
                                    {publishTranslation?.title ?? "缺少默认语言内容"}
                                </span>
                            </div>
                            <div className="gh-dialog-kv">
                                <span className="gh-dialog-kv-label">语言覆盖</span>
                                <span className="gh-dialog-kv-value">
                                    {(
                                        publishDetail ?? detail
                                    ).translations.length} / {supportedLocales.length} 种
                                    （默认 {localeLabel(defaultLocale)}）
                                </span>
                            </div>
                            <div className="gh-dialog-kv">
                                <span className="gh-dialog-kv-label">生效范围</span>
                                <span className="gh-dialog-kv-value">
                                    频道 {scopeChannels || "不限"} · 平台 {scopePlatforms
                                                                           || "不限"} · 安装包 {scopePackages
                                                                                                || "不限"}
                                </span>
                            </div>
                            <div className="gh-dialog-kv">
                                <span className="gh-dialog-kv-label">展示时间</span>
                                <span className="gh-dialog-kv-value">
                                    {startsAt || "立即"} → {endsAt || "长期有效"}
                                </span>
                            </div>
                        </div>
                        <Text size="small" style={{ color: "var(--fgColor-muted)" }}>
                            发布后公开接口最多 60 秒内生效
                            {(
                                 publishDetail ?? detail
                             ).translations.length < supportedLocales.length
                                ? "；尚未翻译的语言将自动回退到默认语言展示。"
                                : "。"}
                        </Text>
                    </ConfirmDialog>
                )
                : null}

            {archiveOpen
                ? (
                    <ConfirmDialog
                        title="归档公告"
                        confirmLabel="归档"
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
                            归档后公开接口将不再向客户端返回此公告；归档记录仍会保留在后台供查阅。
                        </Text>
                    </ConfirmDialog>
                )
                : null}

            {deleteOpen
                ? (
                    <ConfirmDialog
                        title="删除公告草稿"
                        confirmLabel="删除"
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
                            确定永久删除此公告草稿及其所有语言翻译吗？删除后无法恢复。
                        </Text>
                    </ConfirmDialog>
                )
                : null}

        </div>
    );
}
