"use client";

import { useFlash } from "@/components/admin/flash";
import { FormDialog } from "@/components/admin/form-dialog";
import { LabeledCheckbox } from "@/components/admin/labeled-checkbox";
import { SUPPORTED_LOCALES } from "@/infrastructure/i18n/locales";
import { apiFetch } from "@/lib/api";
import type { ProjectDto } from "@/modules/projects/schemas";
import { PlusIcon } from "@primer/octicons-react";
import { Banner, Button, FormControl, Select, TextInput } from "@primer/react";
import { useRouter } from "next/navigation";
import { useState } from "react";

const CHANNEL_PRESETS = [
    { slug: "stable", name: "稳定版" },
    { slug: "beta", name: "测试版" },
    { slug: "nightly", name: "每日构建" },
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
                        channels: CHANNEL_PRESETS.filter((channel) => channels.includes(channel.slug)),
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
                        confirmLabel="创建项目"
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
                        <div style={{ display: "grid", gap: 16 }}>
                            {error
                                ? <Banner variant="critical" title={error}/>
                                : null}
                            <FormControl disabled={pending}>
                                <FormControl.Label>项目名称</FormControl.Label>
                                <TextInput
                                    block
                                    value={name}
                                    maxLength={100}
                                    onChange={(event) => setName(event.target.value)}
                                />
                            </FormControl>
                            <FormControl disabled={pending}>
                                <FormControl.Label>slug</FormControl.Label>
                                <TextInput
                                    block
                                    value={slug}
                                    maxLength={63}
                                    placeholder="pcl-ce"
                                    onChange={(event) => setSlug(event.target.value.toLowerCase())}
                                />
                                <FormControl.Caption>创建后不可修改，用于 URL 和 API
                                    路径。</FormControl.Caption>
                            </FormControl>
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
                            </FormControl>
                            <FormControl disabled={pending}>
                                <FormControl.Label>支持的语言</FormControl.Label>
                                <div style={{ display: "flex", flexWrap: "wrap", gap: 12 }}>
                                    {SUPPORTED_LOCALES.map((locale) => (
                                        <LabeledCheckbox
                                            key={locale.code}
                                            checked={supportedLocales.includes(locale.code)}
                                            onChange={() => toggleLocale(locale.code)}
                                            disabled={pending}
                                        >
                                            {locale.label}
                                        </LabeledCheckbox>
                                    ))}
                                </div>
                            </FormControl>
                            <FormControl disabled={pending}>
                                <FormControl.Label>初始频道</FormControl.Label>
                                <div style={{ display: "flex", flexWrap: "wrap", gap: 12 }}>
                                    {CHANNEL_PRESETS.map((channel) => (
                                        <LabeledCheckbox
                                            key={channel.slug}
                                            checked={channels.includes(channel.slug)}
                                            onChange={() => toggleChannel(channel.slug)}
                                            disabled={pending}
                                        >
                                            {channel.name}
                                        </LabeledCheckbox>
                                    ))}
                                </div>
                            </FormControl>
                        </div>
                    </FormDialog>
                )
                : null}
        </>
    );
}
