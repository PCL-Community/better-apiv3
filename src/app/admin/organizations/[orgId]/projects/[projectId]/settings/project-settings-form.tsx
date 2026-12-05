"use client";

import { useFlash } from "@/components/admin/flash";
import { localizeApiError } from "@/i18n/errors";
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
import { useTranslations } from "next-intl";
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
    const t = useTranslations("ProjectSettings");
    const tCommon = useTranslations("Common");
    const tApiErrors = useTranslations("ApiErrors");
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
                    showFlash(t("updatedFlash"), "success");
                    router.refresh();
                } catch (submitError) {
                    setError(localizeApiError(submitError, tApiErrors, t("updateFailed")));
                } finally {
                    setPending(false);
                }
            }}
        >
            {error
                ? <Banner variant="critical" title={error}/>
                : null}
            {!canManage
                ? <Banner variant="info" title={t("readOnlyBanner")}/>
                : null}

            <section className="gh-box">
                <div className="gh-box-header">
                    <span className="gh-box-title">
                        <GearIcon size={16}/>
                        <span>{t("basicInfo")}</span>
                    </span>
                    {nameDirty
                        ? <Label variant="attention">{t("modifiedBadge")}</Label>
                        : null}
                </div>
                <div className="gh-box-body">
                    <FormControl disabled={!canManage || pending}>
                        <FormControl.Label>{t("nameLabel")}</FormControl.Label>
                        <TextInput
                            block
                            value={name}
                            maxLength={100}
                            placeholder={t("namePlaceholder")}
                            onChange={(event) => setName(event.target.value)}
                        />
                        <FormControl.Caption>
                            {t("nameCaption")}
                        </FormControl.Caption>
                    </FormControl>

                    <div className="gh-dialog-summary">
                        <div className="gh-dialog-kv">
                            <span className="gh-dialog-kv-label">{t("slugLabel")}</span>
                            <span
                                className="gh-dialog-kv-value"
                                style={{ display: "inline-flex", alignItems: "center", gap: 4 }}
                            >
                                <code className="gh-code">{project.slug}</code>
                                <IconButton
                                    aria-label={t("copySlugAriaLabel")}
                                    title={t("copySlugTitle")}
                                    icon={CopyIcon}
                                    size="small"
                                    variant="invisible"
                                    onClick={async () => {
                                        if (await copyText(project.slug)) {
                                            showFlash(t("slugCopiedFlash"), "success");
                                        } else {
                                            showFlash(tCommon("copyFailed"), "danger");
                                        }
                                    }}
                                />
                            </span>
                        </div>
                        <div className="gh-dialog-kv">
                            <span className="gh-dialog-kv-label">{t("projectIdLabel")}</span>
                            <span className="gh-dialog-kv-value">
                                <code className="gh-code">{project.id}</code>
                            </span>
                        </div>
                    </div>
                    <Text size="small" style={{ color: "var(--fgColor-muted)" }}>
                        {t("slugImmutableHint")}
                    </Text>
                </div>
            </section>

            <section className="gh-box">
                <div className="gh-box-header">
                    <span className="gh-box-title">
                        <GlobeIcon size={16}/>
                        <span>{t("localesSectionTitle")}</span>
                    </span>
                    {localesDirty
                        ? <Label variant="attention">{t("modifiedBadge")}</Label>
                        : <Label variant="secondary">{t(
                            "localeCount",
                            { count: supportedLocales.length },
                        )}</Label>}
                </div>
                <div className="gh-box-body">
                    <FormControl disabled={!canManageLocales || pending}>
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

                    <FormControl disabled={!canManageLocales || pending}>
                        <FormControl.Label>{t("supportedLocalesLabel")}</FormControl.Label>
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
                                                ? ` · ${t("defaultTag")}`
                                                : ""}
                                            </span>
                                        </span>
                                    </label>
                                );
                            })}
                        </div>
                        <FormControl.Caption>
                            {t("supportedLocalesCaption")}
                        </FormControl.Caption>
                    </FormControl>
                </div>

                {canManage
                    ? (
                        <div className="gh-box-footer">
                            <Text size="small" style={{ color: "var(--fgColor-muted)" }}>
                                {canManageLocales
                                    ? isDirty
                                        ? t("unsavedFooterHint")
                                        : t("upToDateFooterHint")
                                    : t("localesPermissionHint")}
                            </Text>
                            <Button
                                type="submit"
                                variant="primary"
                                size="small"
                                disabled={pending || !trimmedName || !isDirty}
                                loading={pending}
                            >
                                {t("saveButton")}
                            </Button>
                        </div>
                    )
                    : null}
            </section>
        </form>
    );
}
