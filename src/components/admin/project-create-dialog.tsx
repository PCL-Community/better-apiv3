"use client";

import { useFlash } from "@/components/admin/flash";
import { FormDialog } from "@/components/admin/form-dialog";
import { SUPPORTED_LOCALES } from "@/infrastructure/i18n/locales";
import { apiFetch } from "@/lib/api";
import type { ProjectDto } from "@/modules/projects/schemas";
import { PlusIcon } from "@primer/octicons-react";
import { Banner, Button, Checkbox, FormControl, Select, TextInput } from "@primer/react";
import { useRouter } from "next/navigation";
import { useState } from "react";

const CHANNEL_PRESETS = [
    { slug: "stable", name: "稳定版", description: "面向正式用户的默认通道" },
    { slug: "beta", name: "测试版", description: "预发布验证与公测轨道" },
    { slug: "nightly", name: "每日构建", description: "持续集成快照轨道" },
];

export function ProjectCreateDialog(
    {
        organizationId,
        canManage,
    }: {
        organizationId: string;
        canManage: boolean;
    },
) {
    const router = useRouter();
    const { showFlash } = useFlash();
    const [open, setOpen] = useState(false);
    const [name, setName] = useState("");
    const [slug, setSlug] = useState("");
    const [defaultLocale, setDefaultLocale] = useState("zh-CN");
    const [supportedLocales, setSupportedLocales] = useState<string[]>(["zh-CN"]);
    const [channels, setChannels] = useState<string[]>(["stable"]);
    const [pending, setPending] = useState(false);
    const [error, setError] = useState<string | null>(null);

    if (!canManage) {
        return null;
    }

    function reset() {
        setName("");
        setSlug("");
        setDefaultLocale("zh-CN");
        setSupportedLocales(["zh-CN"]);
        setChannels(["stable"]);
        setError(null);
    }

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

    function toggleChannel(channel: string) {
        setChannels((current) => {
            if (current.includes(channel)) {
                return current.length === 1
                    ? current
                    : current.filter((item) => item !== channel);
            }
            return [...current, channel];
        });
    }

    async function submit() {
        const trimmedName = name.trim();
        const trimmedSlug = slug.trim();
        if (!trimmedName || !trimmedSlug) {
            setError("请填写项目名称和 slug");
            return;
        }
        if (!supportedLocales.includes(defaultLocale)) {
            setError("默认语言必须在支持的语言中");
            return;
        }

        setPending(true);
        setError(null);
        try {
            const project = await apiFetch<ProjectDto>(
                `/api/v3/organizations/${organizationId}/projects`,
                {
                    method: "POST",
                    body: JSON.stringify({
                        name: trimmedName,
                        slug: trimmedSlug,
                        defaultLocale,
                        supportedLocales,
                        channels: CHANNEL_PRESETS
                            .filter((channel) => channels.includes(channel.slug))
                            .map((channel) => (
                                { slug: channel.slug, name: channel.name }
                            )),
                    }),
                },
            );
            showFlash("项目已创建", "success");
            setOpen(false);
            reset();
            router.push(`/admin/organizations/${organizationId}/projects/${project.id}`);
            router.refresh();
        } catch (submitError) {
            setError(submitError instanceof Error
                ? submitError.message
                : "创建项目失败");
        } finally {
            setPending(false);
        }
    }

    return (
        <>
            <Button variant="primary" leadingVisual={PlusIcon} onClick={() => setOpen(true)}>
                新建项目
            </Button>
            {open
                ? (
                    <FormDialog
                        title="新建项目"
                        subtitle="配置项目基本标识、多语言支持范围与初始发布频道。"
                        confirmLabel="创建项目"
                        width="xlarge"
                        pending={pending}
                        confirmDisabled={!name.trim() || !slug.trim()}
                        onCancel={() => {
                            if (!pending) {
                                setOpen(false);
                                reset();
                            }
                        }}
                        onConfirm={() => {
                            void submit();
                        }}
                    >
                        <div className="gh-dialog-stack">
                            {error
                                ? <Banner variant="critical" title={error}/>
                                : null}

                            <div className="gh-dialog-section">
                                <span className="gh-dialog-section-title">基础信息</span>
                                <div className="dialog-grid-2">
                                    <FormControl disabled={pending} required>
                                        <FormControl.Label>项目名称</FormControl.Label>
                                        <TextInput
                                            block
                                            value={name}
                                            maxLength={100}
                                            placeholder="例如 PCL 社区版"
                                            onChange={(event) => setName(event.target.value)}
                                        />
                                    </FormControl>
                                    <FormControl disabled={pending} required>
                                        <FormControl.Label>slug</FormControl.Label>
                                        <TextInput
                                            block
                                            value={slug}
                                            maxLength={63}
                                            placeholder="pcl-ce"
                                            onChange={(event) => setSlug(event.target.value.toLowerCase())}
                                        />
                                        <FormControl.Caption>
                                            用于公开接口路径，创建后不可修改。
                                        </FormControl.Caption>
                                    </FormControl>
                                </div>
                            </div>

                            <div className="gh-dialog-section">
                                <span className="gh-dialog-section-title">多语言配置</span>
                                <FormControl disabled={pending}>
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
                                        公告或版本说明缺失对应译文时将回退到默认语言。
                                    </FormControl.Caption>
                                </FormControl>
                                <FormControl disabled={pending}>
                                    <FormControl.Label>支持的语言</FormControl.Label>
                                    <div className="gh-dialog-choice-grid">
                                        {SUPPORTED_LOCALES.map((locale) => {
                                            const checked = supportedLocales.includes(locale.code);
                                            const locked = locale.code === defaultLocale;
                                            return (
                                                <label
                                                    key={locale.code}
                                                    className="gh-dialog-choice-card"
                                                    data-checked={checked
                                                        ? "true"
                                                        : undefined}
                                                    data-disabled={pending || locked
                                                        ? "true"
                                                        : undefined}
                                                >
                                                    <Checkbox
                                                        checked={checked}
                                                        disabled={pending || locked}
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
                                </FormControl>
                            </div>

                            <div className="gh-dialog-section">
                                <span className="gh-dialog-section-title">初始发布频道</span>
                                <div className="gh-dialog-choice-grid">
                                    {CHANNEL_PRESETS.map((channel) => {
                                        const checked = channels.includes(channel.slug);
                                        const locked = checked && channels.length === 1;
                                        return (
                                            <label
                                                key={channel.slug}
                                                className="gh-dialog-choice-card"
                                                data-checked={checked
                                                    ? "true"
                                                    : undefined}
                                                data-disabled={pending || locked
                                                    ? "true"
                                                    : undefined}
                                            >
                                                <Checkbox
                                                    checked={checked}
                                                    disabled={pending || locked}
                                                    onChange={() => toggleChannel(channel.slug)}
                                                />
                                                <span className="gh-dialog-choice-label">
                                                    {channel.name}
                                                    <span className="gh-dialog-choice-meta">
                                                        {channel.slug}
                                                    </span>
                                                </span>
                                            </label>
                                        );
                                    })}
                                </div>
                            </div>
                        </div>
                    </FormDialog>
                )
                : null}
        </>
    );
}
