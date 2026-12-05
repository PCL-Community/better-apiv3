"use client";

import { useFlash } from "@/components/admin/flash";
import { SUPPORTED_LOCALES } from "@/infrastructure/i18n/locales";
import { apiFetch } from "@/lib/api";
import { copyText } from "@/lib/clipboard";
import type { ProjectDto } from "@/modules/projects/schemas";
import { CopyIcon, GearIcon, GlobeIcon } from "@primer/octicons-react";
import {
    Banner,
    Button,
    Checkbox,
    FormControl,
    IconButton,
    Label,
    Select,
    Text,
    TextInput,
} from "@primer/react";
import { useRouter } from "next/navigation";
import { useState } from "react";

function sameStringSet(a: string[], b: string[]): boolean {
    if (a.length !== b.length) {
        return false;
    }
    const set = new Set(a);
    return b.every((item) => set.has(item));
}

export function ProjectSettingsForm(
    {
        project,
        canManage,
        canManageLocales,
    }: {
        project: ProjectDto;
        canManage: boolean;
        canManageLocales: boolean;
    },
) {
    const router = useRouter();
    const { showFlash } = useFlash();
    const [name, setName] = useState(project.name);
    const [defaultLocale, setDefaultLocale] = useState(project.defaultLocale);
    const [supportedLocales, setSupportedLocales] = useState<string[]>(
        project.supportedLocales,
    );
    const [pending, setPending] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const trimmedName = name.trim();
    const nameDirty = trimmedName !== project.name;
    const localesDirty =
        canManageLocales &&
        (
            defaultLocale !== project.defaultLocale ||
            !sameStringSet(supportedLocales, project.supportedLocales)
        );
    const isDirty = nameDirty || localesDirty;

    function toggleLocale(locale: string) {
        setSupportedLocales((current) => {
            if (current.includes(locale)) {
                return locale === defaultLocale
                    ? current
                    : current.filter((item) => item !== locale);
            }
            return [...current, locale];
        });
    }

    return (
        <form
            className="gh-settings-stack"
            onSubmit={async (event) => {
                event.preventDefault();
                if (!canManage || pending || !trimmedName || !isDirty) {
                    return;
                }

                const body: Record<string, unknown> = { name: trimmedName };
                if (canManageLocales) {
                    body.defaultLocale = defaultLocale;
                    body.supportedLocales = supportedLocales;
                }

                setPending(true);
                setError(null);
                try {
                    await apiFetch<ProjectDto>(
                        `/api/v3/organizations/${project.organizationId}/projects/${project.id}`,
                        { method: "PATCH", body: JSON.stringify(body) },
                    );
                    showFlash("项目设置已更新", "success");
                    router.refresh();
                } catch (submitError) {
                    setError(submitError instanceof Error
                        ? submitError.message
                        : "更新失败");
                } finally {
                    setPending(false);
                }
            }}
        >
            {error
                ? <Banner variant="critical" title={error}/>
                : null}
            {!canManage
                ? <Banner variant="info" title="当前角色仅支持查看项目设置，无法修改"/>
                : null}

            <section className="gh-box">
                <div className="gh-box-header">
                    <span className="gh-box-title">
                        <GearIcon size={16}/>
                        <span>基本信息</span>
                    </span>
                    {nameDirty
                        ? <Label variant="attention">已修改</Label>
                        : null}
                </div>
                <div className="gh-box-body">
                    <FormControl disabled={!canManage || pending}>
                        <FormControl.Label>项目名称</FormControl.Label>
                        <TextInput
                            block
                            value={name}
                            maxLength={100}
                            placeholder="例如 PCL 社区版"
                            onChange={(event) => setName(event.target.value)}
                        />
                        <FormControl.Caption>
                            展示在管理后台、侧边栏与公开元数据中（最多 100 字）。
                        </FormControl.Caption>
                    </FormControl>

                    <div className="gh-dialog-summary">
                        <div className="gh-dialog-kv">
                            <span className="gh-dialog-kv-label">项目标识（slug）</span>
                            <span
                                className="gh-dialog-kv-value"
                                style={{ display: "inline-flex", alignItems: "center", gap: 4 }}
                            >
                                <code className="gh-code">{project.slug}</code>
                                <IconButton
                                    aria-label="复制项目 slug"
                                    title="复制 slug"
                                    icon={CopyIcon}
                                    size="small"
                                    variant="invisible"
                                    onClick={async () => {
                                        if (await copyText(project.slug)) {
                                            showFlash("slug 已复制", "success");
                                        } else {
                                            showFlash("复制失败，请允许剪贴板权限后重试", "danger");
                                        }
                                    }}
                                />
                            </span>
                        </div>
                        <div className="gh-dialog-kv">
                            <span className="gh-dialog-kv-label">项目 ID</span>
                            <span className="gh-dialog-kv-value">
                                <code className="gh-code">{project.id}</code>
                            </span>
                        </div>
                    </div>
                    <Text size="small" style={{ color: "var(--fgColor-muted)" }}>
                        项目标识（slug）创建后固定，以保障已有客户端更新与公告接口路径稳定。
                    </Text>
                </div>
            </section>

            <section className="gh-box">
                <div className="gh-box-header">
                    <span className="gh-box-title">
                        <GlobeIcon size={16}/>
                        <span>多语言配置</span>
                    </span>
                    {localesDirty
                        ? <Label variant="attention">已修改</Label>
                        : <Label variant="secondary">{supportedLocales.length} 种语言</Label>}
                </div>
                <div className="gh-box-body">
                    <FormControl disabled={!canManageLocales || pending}>
                        <FormControl.Label>默认语言</FormControl.Label>
                        <Select
                            block
                            value={defaultLocale}
                            onChange={(event) => {
                                const next = event.target.value;
                                setDefaultLocale(next);
                                setSupportedLocales((current) =>
                                    current.includes(next)
                                        ? current
                                        : [...current, next],
                                );
                            }}
                        >
                            {SUPPORTED_LOCALES.map((locale) => (
                                <Select.Option key={locale.code} value={locale.code}>
                                    {locale.label} ({locale.code})
                                </Select.Option>
                            ))}
                        </Select>
                        <FormControl.Caption>
                            公告或版本发布说明缺失对应译文时，客户端将自动回退至默认语言。
                        </FormControl.Caption>
                    </FormControl>

                    <FormControl disabled={!canManageLocales || pending}>
                        <FormControl.Label>支持的语言</FormControl.Label>
                        <div className="gh-dialog-choice-grid">
                            {SUPPORTED_LOCALES.map((locale) => {
                                const checked = supportedLocales.includes(locale.code);
                                const locked = locale.code === defaultLocale;
                                const isDisabled = !canManageLocales || pending || locked;
                                return (
                                    <label
                                        key={locale.code}
                                        className="gh-dialog-choice-card"
                                        data-checked={checked
                                            ? "true"
                                            : undefined}
                                        data-disabled={isDisabled
                                            ? "true"
                                            : undefined}
                                    >
                                        <Checkbox
                                            checked={checked}
                                            disabled={isDisabled}
                                            onChange={() => toggleLocale(locale.code)}
                                        />
                                        <span className="gh-dialog-choice-label">
                                            {locale.label}
                                            <span className="gh-dialog-choice-meta">
                                                {locale.code}{locked
                                                ? " · 默认"
                                                : ""}
                                            </span>
                                        </span>
                                    </label>
                                );
                            })}
                        </div>
                        <FormControl.Caption>
                            若某种语言下仍存在公告译文，请先删除对应译文后再取消勾选。
                        </FormControl.Caption>
                    </FormControl>
                </div>

                {canManage
                    ? (
                        <div className="gh-box-footer">
                            <Text size="small" style={{ color: "var(--fgColor-muted)" }}>
                                {canManageLocales
                                    ? isDirty
                                        ? "存在未保存的设置变更。"
                                        : "当前所有设置均为最新状态。"
                                    : "仅维护者和所有者可更改项目支持的语言范围。"}
                            </Text>
                            <Button
                                type="submit"
                                variant="primary"
                                size="small"
                                disabled={pending || !trimmedName || !isDirty}
                                loading={pending}
                            >
                                保存设置
                            </Button>
                        </div>
                    )
                    : null}
            </section>
        </form>
    );
}
