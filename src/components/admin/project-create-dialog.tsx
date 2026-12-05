"use client";

import { useFlash } from "@/components/admin/flash";
import { FormDialog } from "@/components/admin/form-dialog";
import { localizeApiError } from "@/i18n/errors";
import { SUPPORTED_LOCALES } from "@/infrastructure/i18n/locales";
import { apiFetch } from "@/lib/api";
import type { ProjectDto } from "@/modules/projects/schemas";
import { PlusIcon } from "@primer/octicons-react";
import { Banner, Button, Checkbox, FormControl, Select, TextInput } from "@primer/react";
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useState } from "react";

type ChannelPresetKey = "presetStableName" | "presetBetaName" | "presetNightlyName";

const CHANNEL_PRESETS: Array<{ slug: string; nameKey: ChannelPresetKey }> = [
    { slug: "stable", nameKey: "presetStableName" },
    { slug: "beta", nameKey: "presetBetaName" },
    { slug: "nightly", nameKey: "presetNightlyName" },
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
    const t = useTranslations("Projects");
    const tApiErrors = useTranslations("ApiErrors");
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
            setError(t("validationNameSlug"));
            return;
        }
        if (!supportedLocales.includes(defaultLocale)) {
            setError(t("validationDefaultLocale"));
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
                                { slug: channel.slug, name: t(channel.nameKey) }
                            )),
                    }),
                },
            );
            showFlash(t("createdFlash"), "success");
            setOpen(false);
            reset();
            router.push(`/admin/organizations/${organizationId}/projects/${project.id}`);
            router.refresh();
        } catch (submitError) {
            setError(localizeApiError(submitError, tApiErrors, t("createFailed")));
        } finally {
            setPending(false);
        }
    }

    return (
        <>
            <Button variant="primary" leadingVisual={PlusIcon} onClick={() => setOpen(true)}>
                {t("newProject")}
            </Button>
            {open
                ? (
                    <FormDialog
                        title={t("newProject")}
                        subtitle={t("createDialogSubtitle")}
                        confirmLabel={t("createConfirm")}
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
                                <span className="gh-dialog-section-title">{t("sectionBasic")}</span>
                                <div className="dialog-grid-2">
                                    <FormControl disabled={pending} required>
                                        <FormControl.Label>{t("nameLabel")}</FormControl.Label>
                                        <TextInput
                                            block
                                            value={name}
                                            maxLength={100}
                                            placeholder={t("namePlaceholder")}
                                            onChange={(event) => setName(event.target.value)}
                                        />
                                    </FormControl>
                                    <FormControl disabled={pending} required>
                                        <FormControl.Label>{t("slugLabel")}</FormControl.Label>
                                        <TextInput
                                            block
                                            value={slug}
                                            maxLength={63}
                                            placeholder="pcl-ce"
                                            onChange={(event) => setSlug(event.target.value.toLowerCase())}
                                        />
                                        <FormControl.Caption>
                                            {t("slugCaption")}
                                        </FormControl.Caption>
                                    </FormControl>
                                </div>
                            </div>

                            <div className="gh-dialog-section">
                                <span
                                    className="gh-dialog-section-title">{t("sectionLocales")}</span>
                                <FormControl disabled={pending}>
                                    <FormControl.Label>{t("defaultLocaleLabel")}</FormControl.Label>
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
                                        {t("defaultLocaleCaption")}
                                    </FormControl.Caption>
                                </FormControl>
                                <FormControl disabled={pending}>
                                    <FormControl.Label>{t("supportedLocalesLabel")}</FormControl.Label>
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
                                                            ? ` · ${t("defaultTag")}`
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
                                <span
                                    className="gh-dialog-section-title">{t("sectionChannels")}</span>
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
                                                    {t(channel.nameKey)}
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
