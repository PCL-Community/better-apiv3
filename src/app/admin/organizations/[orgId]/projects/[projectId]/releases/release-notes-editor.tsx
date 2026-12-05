"use client";

import { useFlash } from "@/components/admin/flash";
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
            setError(previewError instanceof Error
                ? previewError.message
                : "加载 Markdown 预览失败");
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
            showFlash("发布说明已保存", "success");
        } catch (saveError) {
            setError(saveError instanceof Error
                ? saveError.message
                : "保存失败");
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
                    <span>更新日志</span>
                    <CounterLabel>
                        {filledCount}/{localeItems.length}
                    </CounterLabel>
                    {isDirty
                        ? <Label variant="attention">未保存</Label>
                        : savedValue.trim()
                            ? <Label variant="success">已保存</Label>
                            : <Label variant="secondary">待填写</Label>}
                </span>
                <ActionMenu>
                    <ActionMenu.Button
                        size="small"
                        leadingVisual={GlobeIcon}
                        disabled={pending}
                        aria-label="切换更新日志语言"
                    >
                        {currentLocaleItem?.label ?? locale}
                        {locale === defaultLocale
                            ? "（默认）"
                            : ""}
                    </ActionMenu.Button>
                    <ActionMenu.Overlay width="medium" maxHeight="large">
                        <ActionList selectionVariant="single">
                            <ActionList.Group>
                                <ActionList.GroupHeading>
                                    选择语言（已填写 {filledCount}/{localeItems.length}）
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
                                                    ? " · 默认"
                                                    : ""}
                                            </span>
                                            <ActionList.Description variant="block">
                                                {item.code}
                                            </ActionList.Description>
                                            <ActionList.TrailingVisual>
                                                {itemDirty
                                                    ? <Label variant="attention">未保存</Label>
                                                    : hasNote
                                                        ? <CheckIcon size={14}
                                                                     fill="var(--fgColor-success)"/>
                                                        : (
                                                            <Text size="small" style={{
                                                                color: "var(--fgColor-muted)",
                                                                fontSize: 11,
                                                            }}>
                                                                待填写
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
                <SegmentedControl aria-label="更新日志编辑模式" size="small">
                    <SegmentedControl.Button
                        selected={mode === "write"}
                        onClick={() => setMode("write")}
                    >
                        编写
                    </SegmentedControl.Button>
                    <SegmentedControl.Button
                        selected={mode === "preview"}
                        onClick={() => {
                            void loadPreview(value);
                        }}
                    >
                        {previewing
                            ? "预览中…"
                            : "预览"}
                    </SegmentedControl.Button>
                </SegmentedControl>
                <Text size="small" style={{ color: "var(--fgColor-muted)" }}>
                    面向客户端更新弹窗 · {currentLocaleItem?.label ?? locale}（{locale}）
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
                            aria-label="发布说明内容"
                            value={value}
                            disabled={!canManage || pending}
                            onChange={(event) => {
                                const nextValue = event.target.value;
                                setDrafts((current) => (
                                    { ...current, [locale]: nextValue }
                                ));
                            }}
                            placeholder="使用 Markdown 编写面向用户的更新内容，例如新功能、问题修复与兼容性说明…"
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
                                当前语言暂无内容可预览。
                            </div>
                        )}
            </div>

            <div className="gh-box-footer">
                <Text size="small" style={{ color: "var(--fgColor-muted)" }}>
                    {isDirty
                        ? `有未保存更改（切换语言将保留本地草稿） · ${value.length} 字符`
                        : `支持 Markdown，未配置语言自动回退默认语言 · ${value.length} 字符`}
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
                                        放弃更改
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
                                保存发布说明
                            </Button>
                        </div>
                    )
                    : null}
            </div>
        </section>
    );
}
