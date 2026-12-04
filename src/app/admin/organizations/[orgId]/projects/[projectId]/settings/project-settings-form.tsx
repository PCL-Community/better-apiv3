"use client";

import { useFlash } from "@/components/admin/flash";
import { LabeledCheckbox } from "@/components/admin/labeled-checkbox";
import { SUPPORTED_LOCALES } from "@/infrastructure/i18n/locales";
import { apiFetch } from "@/lib/api";
import type { ProjectDto } from "@/modules/projects/schemas";
import { Banner, Button, FormControl, Select, Text, TextInput } from "@primer/react";
import { useRouter } from "next/navigation";
import { useState } from "react";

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
            style={{ display: "grid", gap: 16, maxWidth: 640 }}
            onSubmit={async (event) => {
                event.preventDefault();
                if (!canManage || pending || !name.trim()) {
                    return;
                }

                const body: Record<string, unknown> = { name: name.trim() };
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
            <FormControl disabled={!canManage || pending}>
                <FormControl.Label>项目名称</FormControl.Label>
                <TextInput
                    block
                    value={name}
                    maxLength={100}
                    onChange={(event) => setName(event.target.value)}
                />
            </FormControl>
            <div style={{ display: "grid", gap: 4 }}>
                <Text size="small" style={{ color: "var(--fgColor-muted)" }}>
                    slug
                </Text>
                <Text>
                    <code>{project.slug}</code>
                </Text>
                <Text size="small" style={{ color: "var(--fgColor-muted)" }}>
                    创建后固定，避免破坏已有 API 路径。
                </Text>
            </div>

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
            </FormControl>

            <FormControl disabled={!canManageLocales || pending}>
                <FormControl.Label>支持的语言</FormControl.Label>
                <div style={{ display: "flex", flexWrap: "wrap", gap: 12 }}>
                    {SUPPORTED_LOCALES.map((locale) => (
                        <LabeledCheckbox
                            key={locale.code}
                            checked={supportedLocales.includes(locale.code)}
                            onChange={() => toggleLocale(locale.code)}
                            disabled={!canManageLocales || pending}
                        >
                            {locale.label}
                        </LabeledCheckbox>
                    ))}
                </div>
                <FormControl.Caption>
                    已有公告翻译的语言不能直接移除；需要先删除对应翻译。
                </FormControl.Caption>
            </FormControl>

            {canManage
                ? (
                    <div>
                        <Button
                            type="submit"
                            variant="primary"
                            disabled={pending || !name.trim()}
                            loading={pending}
                        >
                            保存设置
                        </Button>
                    </div>
                )
                : (
                    <Banner variant="info" title="当前角色只能查看项目设置"/>
                )}
        </form>
    );
}
