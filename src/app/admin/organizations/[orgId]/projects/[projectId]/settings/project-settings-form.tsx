"use client";

import { useFlash } from "@/components/admin/flash";
import { ProjectLocaleEditor } from "@/components/admin/project-locale-editor";
import { SettingsNavigation } from "@/components/admin/settings-navigation";
import { localizeApiError } from "@/i18n/errors";
import { apiFetch } from "@/lib/api";
import { copyText } from "@/lib/clipboard";
import type { projectTranslationUsage } from "@/modules/projects/queries";
import type { ProjectDto } from "@/modules/projects/schemas";
import { CopyIcon } from "@primer/octicons-react";
import { Banner, Button, FormControl, IconButton, Label, TextInput } from "@primer/react";
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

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
        locales,
        usage,
    }: {
        project: ProjectDto;
        canManage: boolean;
        locales: boolean;
        usage?: Awaited<ReturnType<typeof projectTranslationUsage>>;
    },
) {
    const t = useTranslations("ProjectSettings");
    const tCommon = useTranslations("Common");
    const tApiErrors = useTranslations("ApiErrors");
    const router = useRouter();
    const { showFlash } = useFlash();
    const [name, setName] = useState(project.name);
    const [languages, setLanguages] = useState({
        defaultLocale: project.defaultLocale, supportedLocales: project.supportedLocales, input: "",
    });
    const { defaultLocale, supportedLocales } = languages;
    const [saving, setSaving] = useState(false);
    const [refreshing, startTransition] = useTransition();
    const pending = saving || refreshing;
    const [error, setError] = useState<string | null>(null);

    const trimmedName = name.trim();
    const nameDirty = trimmedName !== project.name;
    const localesDirty =
        locales && canManage &&
        (
            defaultLocale !== project.defaultLocale ||
            !sameStringSet(supportedLocales, project.supportedLocales)
        );
    const isDirty = nameDirty || localesDirty;
    const canSave = canManage && !pending && !!trimmedName && isDirty && !languages.input.trim();

    const hasDraft = name !== project.name || localesDirty || !!languages.input;

    function reset() {
        setName(project.name);
        setLanguages({
            defaultLocale: project.defaultLocale,
            supportedLocales: project.supportedLocales,
            input: "",
        });
        setError(null);
    }

    async function save() {
        if (!canSave) {
            return;
        }
        setSaving(true);
        setError(null);
        try {
            const updated = await apiFetch<ProjectDto>(
                `/api/v3/organizations/${project.organizationId}/projects/${project.id}`,
                {
                    method: "PATCH",
                    body: JSON.stringify({
                        ...(
                            nameDirty && { name: trimmedName }
                        ),
                        ...(
                            localesDirty && { defaultLocale, supportedLocales }
                        ),
                    }),
                },
            );
            setName(updated.name);
            setLanguages({
                defaultLocale: updated.defaultLocale,
                supportedLocales: updated.supportedLocales,
                input: "",
            });
            showFlash(t("updatedFlash"), "success");
            startTransition(() => router.refresh());
        } catch (submitError) {
            setError(localizeApiError(submitError, tApiErrors, t("updateFailed")));
        } finally {
            setSaving(false);
        }
    }

    function identifier(label: string, value: string, copyLabel: string) {
        return (
            <FormControl>
                <FormControl.Label>{label}</FormControl.Label>
                <TextInput block value={value} readOnly trailingAction={
                                                             <IconButton type="button"
                                                                         aria-label={copyLabel}
                                                                         icon={CopyIcon}
                                                                         size="small"
                                                                         variant="invisible"
                                                                         onClick={async () => {
                                                                             if (await copyText(
                                                                                 value)) {
                                                                                 showFlash(
                                                                                     tCommon(
                                                                                         "copiedToClipboard"),
                                                                                     "success",
                                                                                 );
                                                                             } else {
                                                                                 showFlash(
                                                                                     tCommon(
                                                                                         "copyFailed"),
                                                                                     "danger",
                                                                                 );
                                                                             }
                                                                         }}/>
                                                        }/>
            </FormControl>
        );
    }

    return (
        <form className="gh-page-sections" onSubmit={(event) => {
            event.preventDefault();
            void save();
        }}>
            {!canManage && <Banner variant="info" title={t(locales
                ? "localesPermissionHint"
                : "readOnlyBanner")}/>}
            {!locales
                ? <section className="gh-section">
                    <header className="gh-section-header">
                        <h2 className="gh-section-title">{t("basicInfo")}</h2>
                        {nameDirty && <Label variant="attention">{t("modifiedBadge")}</Label>}
                    </header>
                    <FormControl required disabled={!canManage || pending}>
                        <FormControl.Label>{t("nameLabel")}</FormControl.Label>
                        <TextInput block value={name} maxLength={100}
                                   placeholder={t("namePlaceholder")}
                                   onChange={(event) => setName(event.target.value)}/>
                        {!trimmedName && <FormControl.Validation
                            variant="error">{t("nameRequired")}</FormControl.Validation>}
                        <FormControl.Caption>{t("nameCaption")}</FormControl.Caption>
                    </FormControl>
                    <div className="gh-form-row">
                        {identifier(t("slugLabel"), project.slug, t("copySlugAriaLabel"))}
                        {identifier(t("projectIdLabel"), project.id, t("copyId"))}
                    </div>
                    <p className="gh-muted">{t("slugImmutableHint")}</p>
                </section>
                : <section className="gh-section">
                    <header className="gh-section-header">
                        <h2 className="gh-section-title">{t("localesSectionTitle")}</h2>
                        <div className="gh-row-actions">
                            {localesDirty && <Label
                                variant="attention">{t("modifiedBadge")}</Label>}
                            <Label variant="secondary">{t(
                                "localeCount",
                                { count: supportedLocales.length },
                            )}</Label>
                        </div>
                    </header>
                    <p className="gh-muted">{t("defaultLocaleCaption")}</p>
                    <ProjectLocaleEditor
                        value={languages}
                        onChange={(next) => {
                            setLanguages(next);
                            setError(null);
                        }}
                        disabled={pending}
                        readOnly={!canManage}
                        savedLocales={project.supportedLocales}
                        usage={usage}
                        projectPath={`/admin/organizations/${project.organizationId}/projects/${project.id}`}
                    />
                </section>}

            {canManage && (
                <div className="gh-section">
                    {error && <Banner variant="critical" title={error}/>}
                    <div className="gh-row-actions">
                        <Button type="submit" variant="primary" disabled={!canSave}
                                loading={pending}>
                            {t("saveButton")}
                        </Button>
                        <SettingsNavigation dirty={hasDraft} pending={pending}/>
                        {hasDraft && <Button type="button" disabled={pending} onClick={reset}>{t(
                            "reset")}</Button>}
                        {languages.input.trim() && <span
                            className="gh-muted">{t("unfinishedLocale")}</span>}
                    </div>
                </div>
            )}
        </form>
    );
}
