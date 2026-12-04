"use client";

import { ConfirmDialog } from "@/components/admin/confirm-dialog";
import { useFlash } from "@/components/admin/flash";
import { LabeledCheckbox } from "@/components/admin/labeled-checkbox";
import { SUPPORTED_LOCALES } from "@/infrastructure/i18n/locales";
import { apiFetch } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import type { AnnouncementAction, AnnouncementDetailDto } from "@/modules/announcements/schemas";
import { CheckIcon, PlusIcon, TrashIcon, XIcon } from "@primer/octicons-react";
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
    Textarea,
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

function parseList(value: string): string[] {
    return value
        .split(",")
        .map((item) => item.trim())
        .filter(Boolean);
}

function ChecklistItem({ ok, children }: { ok: boolean; children: React.ReactNode }) {
    return (
        <span
            style={{
                display: "flex",
                alignItems: "center",
                gap: 6,
                color: ok
                    ? "var(--fgColor-success)"
                    : "var(--fgColor-danger)",
                fontSize: 13,
            }}
        >
      {ok
          ? <CheckIcon size={16}/>
          : <XIcon size={16}/>}
            {children}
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

    return (
        <div style={{ display: "grid", gap: 16 }}>
            <div
                style={{
                    display: "flex",
                    flexWrap: "wrap",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 12,
                    padding: 12,
                    border: "1px solid var(--borderColor-default)",
                    borderRadius: "var(--borderRadius-medium)",
                    background: "var(--bgColor-muted)",
                    position: "sticky",
                    top: "var(--admin-topbar-height)",
                    zIndex: 20,
                }}
            >
                <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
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
                        ? (
                            <Label variant="attention">未保存的修改</Label>
                        )
                        : (
                            <Text size="small" style={{ color: "var(--fgColor-muted)" }}>
                                已保存
                            </Text>
                        )}
                </div>
                <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                    {canEdit
                        ? (
                            <Button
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
                    <div
                        style={{
                            padding: 16,
                            border: "1px solid var(--borderColor-default)",
                            borderRadius: "var(--borderRadius-medium)",
                            display: "grid",
                            gap: 16,
                        }}
                    >
                        <FormControl disabled={pending}>
                            <FormControl.Label>语言</FormControl.Label>
                            <Select
                                block
                                value={activeLocale}
                                onChange={(event) => requestLocale(event.target.value)}
                            >
                                {supportedLocales.map((locale) => (
                                    <Select.Option key={locale} value={locale}>
                                        {localeLabel(locale)}
                                        {locale === defaultLocale
                                            ? "（源语言）"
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
                                            title="默认语言还没有翻译"
                                        />
                                    )
                                    : (
                                        <Banner
                                            variant="warning"
                                            title="当前语言没有翻译，将回退到默认语言"
                                            description={
                                                canEdit
                                                    ? "可以从默认语言复制，复制后标记为待审阅。"
                                                    : undefined
                                            }
                                            primaryAction={
                                                canEdit
                                                    ? (
                                                        <Button
                                                            onClick={() => {
                                                                void copyDefault();
                                                            }}
                                                            loading={pending}
                                                        >
                                                            从默认语言复制
                                                        </Button>
                                                    )
                                                    : undefined
                                            }
                                        />
                                    )
                            )
                            : activeTranslation.stale
                                ? (
                                    <Banner
                                        variant="warning"
                                        title="默认语言已更新，这条翻译可能陈旧"
                                        description="保存当前翻译后会更新源版本。"
                                    />
                                )
                                : null}

                        <FormControl disabled={!canEdit || pending}>
                            <FormControl.Label>标题</FormControl.Label>
                            <TextInput
                                block
                                value={title}
                                maxLength={120}
                                onChange={(event) => {
                                    setTitle(event.target.value);
                                    setTranslationDirty(true);
                                }}
                            />
                        </FormControl>

                        <div style={{
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "space-between",
                        }}>
                            <Text weight="semibold">正文</Text>
                            <SegmentedControl aria-label="正文模式">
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

                        {previewMode === "write"
                            ? (
                                <Textarea
                                    block
                                    rows={14}
                                    aria-label="正文"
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
                                        className="markdown-body"
                                        style={{
                                            padding: 16,
                                            border: "1px solid var(--borderColor-default)",
                                            borderRadius: "var(--borderRadius-medium)",
                                            minHeight: 200,
                                        }}
                                        dangerouslySetInnerHTML={{ __html: previewHtml }}
                                    />
                                )
                                : (
                                    <div
                                        style={{
                                            alignItems: "center",
                                            border: "1px solid var(--borderColor-default)",
                                            borderRadius: "var(--borderRadius-medium)",
                                            color: "var(--fgColor-muted)",
                                            display: "flex",
                                            justifyContent: "center",
                                            minHeight: 200,
                                        }}
                                    >
                                        <Text size="small">还没有预览</Text>
                                    </div>
                                )}

                        <FormControl disabled={!canEdit || pending}>
                            <FormControl.Label>按钮</FormControl.Label>
                            <div style={{ display: "grid", gap: 8 }}>
                                {actions.map((action, index) => (
                                    <div key={index} style={{ display: "flex", gap: 8 }}>
                                        <TextInput
                                            block
                                            value={action.label}
                                            placeholder="按钮文字"
                                            onChange={(event) => {
                                                const next = [...actions];
                                                next[index] =
                                                    { ...next[index]!, label: event.target.value };
                                                setActions(next);
                                                setTranslationDirty(true);
                                            }}
                                        />
                                        <TextInput
                                            block
                                            value={action.url}
                                            placeholder="https://..."
                                            onChange={(event) => {
                                                const next = [...actions];
                                                next[index] =
                                                    { ...next[index]!, url: event.target.value };
                                                setActions(next);
                                                setTranslationDirty(true);
                                            }}
                                        />
                                        <IconButton
                                            aria-label="删除按钮"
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
                                        添加按钮
                                    </Button>
                                </div>
                            </div>
                        </FormControl>

                        <LabeledCheckbox
                            checked={reviewed}
                            onChange={(checked) => {
                                setReviewed(checked);
                                setTranslationDirty(true);
                            }}
                            disabled={!canEdit || pending}
                        >
                            已审阅
                        </LabeledCheckbox>
                    </div>
                </div>

                <aside style={{ display: "grid", gap: 16 }}>
                    <div
                        style={{
                            padding: 16,
                            border: "1px solid var(--borderColor-default)",
                            borderRadius: "var(--borderRadius-medium)",
                            display: "grid",
                            gap: 12,
                        }}
                    >
                        <Text weight="semibold">发布检查</Text>
                        <ChecklistItem ok={Boolean(defaultTranslation)}>默认语言翻译</ChecklistItem>
                        <ChecklistItem
                            ok={Boolean(checklistTitle.trim())}>默认语言标题</ChecklistItem>
                        <ChecklistItem
                            ok={Boolean(checklistBody.trim())}>默认语言正文</ChecklistItem>
                        <ChecklistItem ok={!timeInvalid}>时间窗口</ChecklistItem>
                        {dirty
                            ? (
                                <Text size="small" style={{ color: "var(--fgColor-muted)" }}>
                                    还有未保存的修改；发布会先保存当前内容。
                                </Text>
                            )
                            : null}
                        {detail.publishedAt
                            ? (
                                <Text size="small" style={{ color: "var(--fgColor-muted)" }}>
                                    发布于 {formatDateTime(detail.publishedAt)}
                                </Text>
                            )
                            : null}
                    </div>

                    <div
                        style={{
                            padding: 16,
                            border: "1px solid var(--borderColor-default)",
                            borderRadius: "var(--borderRadius-medium)",
                            display: "grid",
                            gap: 12,
                        }}
                    >
                        <Text weight="semibold">设置</Text>
                        <Text size="small" style={{ color: "var(--fgColor-muted)" }}>
                            范围留空表示不限制，多个值用逗号分隔。
                        </Text>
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
                                : null}
                        </FormControl>
                        <FormControl disabled={!canEdit || pending}>
                            <FormControl.Label>频道范围</FormControl.Label>
                            <TextInput
                                block
                                value={scopeChannels}
                                placeholder="stable, beta"
                                onChange={(event) => {
                                    setScopeChannels(event.target.value);
                                    setMetaDirty(true);
                                }}
                            />
                            {invalidChannels.length > 0
                                ? (
                                    <FormControl.Validation variant="error">
                                        频道不存在：{invalidChannels.join(", ")}
                                    </FormControl.Validation>
                                )
                                : null}
                        </FormControl>
                        <FormControl disabled={!canEdit || pending}>
                            <FormControl.Label>平台范围</FormControl.Label>
                            <TextInput
                                block
                                value={scopePlatforms}
                                placeholder="windows, linux"
                                onChange={(event) => {
                                    setScopePlatforms(event.target.value);
                                    setMetaDirty(true);
                                }}
                            />
                            {invalidPlatforms.length > 0
                                ? (
                                    <FormControl.Validation variant="error">
                                        平台必须是 {platformScopeValues.join("、")}
                                    </FormControl.Validation>
                                )
                                : null}
                        </FormControl>
                        <FormControl disabled={!canEdit || pending}>
                            <FormControl.Label>安装包范围</FormControl.Label>
                            <TextInput
                                block
                                value={scopePackages}
                                placeholder="portable, deb"
                                onChange={(event) => {
                                    setScopePackages(event.target.value);
                                    setMetaDirty(true);
                                }}
                            />
                        </FormControl>
                        <LabeledCheckbox
                            checked={pinned}
                            onChange={(checked) => {
                                setPinned(checked);
                                setMetaDirty(true);
                            }}
                            disabled={!canEdit || pending}
                        >
                            置顶
                        </LabeledCheckbox>
                    </div>

                    <div
                        style={{
                            padding: 16,
                            border: "1px solid var(--borderColor-default)",
                            borderRadius: "var(--borderRadius-medium)",
                            display: "grid",
                            gap: 8,
                        }}
                    >
                        <Text weight="semibold">翻译覆盖</Text>
                        {supportedLocales.map((locale) => {
                            const translation = detail.translations.find((item) => item.locale
                                                                                   === locale);
                            return (
                                <div
                                    key={locale}
                                    style={{
                                        display: "flex",
                                        alignItems: "center",
                                        justifyContent: "space-between",
                                        gap: 8,
                                    }}
                                >
                                    <Button
                                        variant="invisible"
                                        onClick={() => requestLocale(locale)}
                                        disabled={pending}
                                    >
                                        {localeLabel(locale)}
                                    </Button>
                                    {!translation
                                        ? (
                                            <Label variant="danger">缺失</Label>
                                        )
                                        : translation.sourceVersion < detail.sourceVersion
                                            ? (
                                                <Label variant="attention">陈旧</Label>
                                            )
                                            : translation.reviewedAt === null
                                                ? (
                                                    <Label variant="attention">待审阅</Label>
                                                )
                                                : (
                                                    <Label variant="success">完成</Label>
                                                )}
                                </div>
                            );
                        })}
                    </div>

                    {canEdit
                        ? (
                            <div
                                style={{
                                    padding: 16,
                                    border: "1px solid var(--borderColor-danger-muted)",
                                    borderRadius: "var(--borderRadius-medium)",
                                    display: "grid",
                                    gap: 8,
                                }}
                            >
                                <Text weight="semibold">危险区</Text>
                                {canArchive
                                    ? (
                                        <Button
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
                                    )
                                    : null}
                                {canDeleteDraft && detail.state === "draft"
                                    ? (
                                        <Button
                                            variant="danger"
                                            onClick={() => {
                                                setError(null);
                                                setDeleteOpen(true);
                                            }}
                                            disabled={pending}
                                        >
                                            删除草稿
                                        </Button>
                                    )
                                    : null}
                                {dirty
                                    ? (
                                        <Text size="small"
                                              style={{ color: "var(--fgColor-muted)" }}>
                                            有未保存修改时不能归档。
                                        </Text>
                                    )
                                    : null}
                            </div>
                        )
                        : null}
                </aside>
            </div>

            {pendingLocale
                ? (
                    <Dialog
                        title="切换语言"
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
                        <Text>当前语言有未保存的修改。切换语言前要保存还是放弃这些修改？</Text>
                    </Dialog>
                )
                : null}

            {pendingNavigation
                ? (
                    <Dialog
                        title="未保存的修改"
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
                        <Text>离开此页面前，要保存当前公告的修改吗？</Text>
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
                        <div style={{ display: "grid", gap: 8 }}>
                            <Text weight="semibold">{publishTranslation?.title
                                                     ?? "缺少默认语言内容"}</Text>
                            <Text>发布后公开内容最多 60 秒后生效。</Text>
                            <Text size="small" style={{ color: "var(--fgColor-muted)" }}>
                                默认语言：{localeLabel(defaultLocale)} · 已翻译{" "}
                                {(
                                    publishDetail ?? detail
                                ).translations.length} / {supportedLocales.length} 种
                                {(
                                     publishDetail ?? detail
                                 ).translations.length < supportedLocales.length
                                    ? "，缺失语言会回退到默认语言"
                                    : ""}
                            </Text>
                            <Text size="small" style={{ color: "var(--fgColor-muted)" }}>
                                范围：频道 {scopeChannels || "不限制"} · 平台 {scopePlatforms
                                                                              || "不限制"} ·
                                安装包{" "}
                                {scopePackages || "不限制"}
                            </Text>
                            <Text size="small" style={{ color: "var(--fgColor-muted)" }}>
                                时间窗口：{startsAt || "不限"} → {endsAt || "不限"}
                            </Text>
                        </div>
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
                        <Text>归档后公开接口不再返回这条公告。</Text>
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
                        <Text>删除后无法恢复。</Text>
                    </ConfirmDialog>
                )
                : null}

        </div>
    );
}
