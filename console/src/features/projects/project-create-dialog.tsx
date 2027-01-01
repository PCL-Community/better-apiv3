import { PlusIcon } from "@primer/octicons-react";
import { Banner, Button, Checkbox, FormControl, TextInput } from "@primer/react";
import { useNavigate } from "@tanstack/react-router";
import { useRef, useState } from "react";
import { useTranslations } from "use-intl";

import { ApiClientError } from "@/api/errors";
import { actionSignal } from "@/app/session-events";
import { useFlash } from "@/components/flash";
import { FormDialog } from "@/components/form-dialog";
import { useFormError } from "@/components/use-form-error";
import { useCreateProject } from "@/features/organizations/queries";
import { localizeApiError } from "@/i18n/errors";
import { DEFAULT_LOCALE } from "@/i18n/locales";

import { slugPattern } from "./identifiers";
import { ProjectLocaleEditor } from "./project-locale-editor";

type ChannelPresetKey = "presetStableName" | "presetBetaName" | "presetNightlyName";

const CHANNEL_PRESETS: Array<{ slug: string; nameKey: ChannelPresetKey }> = [
    { slug: "stable", nameKey: "presetStableName" },
    { slug: "beta", nameKey: "presetBetaName" },
    { slug: "nightly", nameKey: "presetNightlyName" },
];

export function ProjectCreateDialog({
    organizationId,
    canManage,
}: {
    organizationId: string;
    canManage: boolean;
}) {
    const t = useTranslations("Projects");
    const settings = useTranslations("ProjectSettings");
    const tApiErrors = useTranslations("ApiErrors");
    const navigate = useNavigate();
    const create = useCreateProject(organizationId);
    const { showFlash } = useFlash();
    const [open, setOpen] = useState(false);
    const trigger = useRef<HTMLButtonElement>(null);
    const [name, setName] = useState("");
    const [slug, setSlug] = useState("");
    const [languages, setLanguages] = useState({
        defaultLocale: DEFAULT_LOCALE,
        supportedLocales: [DEFAULT_LOCALE],
        input: "",
    });
    const { defaultLocale, supportedLocales } = languages;
    const [channels, setChannels] = useState<string[]>(["stable"]);
    const [pending, setPending] = useState(false);
    const messages = { t, settings, tApiErrors };
    const { formRef, error, fieldError, clearFieldError, setError } = useFormError<
        "name" | "slug",
        typeof messages
    >(messages);

    if (!canManage) {
        return null;
    }

    function reset() {
        setName("");
        setSlug("");
        setLanguages({
            defaultLocale: DEFAULT_LOCALE,
            supportedLocales: [DEFAULT_LOCALE],
            input: "",
        });
        setChannels(["stable"]);
        setError(null);
    }

    function toggleChannel(channel: string) {
        setChannels((current) => {
            if (current.includes(channel)) {
                return current.length === 1 ? current : current.filter((item) => item !== channel);
            }
            return [...current, channel];
        });
    }

    async function submit() {
        const trimmedName = name.trim();
        const trimmedSlug = slug.trim();
        if (!trimmedName) {
            setError(({ settings }) => settings("nameRequired"), "name");
            return;
        }
        if (!slugPattern.test(trimmedSlug)) {
            setError(({ t }) => t("validationSlug"), "slug");
            return;
        }
        if (!supportedLocales.includes(defaultLocale)) {
            setError(({ t }) => t("validationDefaultLocale"));
            return;
        }

        const signal = actionSignal();
        setPending(true);
        setError(null);
        try {
            const project = await create.mutateAsync({
                name: trimmedName,
                slug: trimmedSlug,
                default_locale: defaultLocale,
                locales: supportedLocales,
                channels: CHANNEL_PRESETS.filter((channel) => channels.includes(channel.slug)).map(
                    (channel) => ({ slug: channel.slug, name: t(channel.nameKey) }),
                ),
            });
            if (signal.aborted) {
                return;
            }
            showFlash(t("createdFlash"), "success");
            setOpen(false);
            reset();
            void navigate({
                to: "/admin/organizations/$orgId/projects/$projectId",
                params: { orgId: organizationId, projectId: project.id },
            });
        } catch (submitError) {
            const message = ({ t, tApiErrors }: typeof messages) =>
                localizeApiError(submitError, tApiErrors, t("createFailed"));
            if (
                submitError instanceof ApiClientError
                && submitError.code === "PROJECT_SLUG_CONFLICT"
            ) {
                setError(message, "slug");
            } else {
                setError(message);
            }
        } finally {
            setPending(false);
        }
    }

    return (
        <>
            <Button
                ref={trigger}
                variant="primary"
                leadingVisual={PlusIcon}
                onClick={() => setOpen(true)}
            >
                {t("newProject")}
            </Button>
            {open ? (
                <FormDialog
                    title={t("newProject")}
                    subtitle={t("createDialogSubtitle")}
                    confirmLabel={t("createConfirm")}
                    width="xlarge"
                    pending={pending}
                    returnFocusRef={trigger}
                    confirmDisabled={!!languages.input.trim()}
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
                    <div
                        className="gh-dialog-stack"
                        ref={formRef}
                    >
                        {error && (
                            <div
                                role="alert"
                                tabIndex={-1}
                            >
                                <Banner
                                    variant="critical"
                                    title={error}
                                />
                            </div>
                        )}

                        <div className="gh-dialog-section">
                            <span className="gh-dialog-section-title">{t("sectionBasic")}</span>
                            <div className="dialog-grid-2">
                                <FormControl
                                    disabled={pending}
                                    required
                                >
                                    <FormControl.Label>{t("nameLabel")}</FormControl.Label>
                                    <TextInput
                                        block
                                        name="name"
                                        value={name}
                                        maxLength={100}
                                        placeholder={t("namePlaceholder")}
                                        onChange={(event) => {
                                            setName(event.target.value);
                                            clearFieldError("name");
                                        }}
                                    />
                                    {fieldError("name") && (
                                        <FormControl.Validation variant="error">
                                            {fieldError("name")}
                                        </FormControl.Validation>
                                    )}
                                </FormControl>
                                <FormControl
                                    disabled={pending}
                                    required
                                >
                                    <FormControl.Label>{t("slugLabel")}</FormControl.Label>
                                    <TextInput
                                        block
                                        name="slug"
                                        value={slug}
                                        maxLength={63}
                                        placeholder="pcl-ce"
                                        onChange={(event) => {
                                            setSlug(event.target.value.toLowerCase());
                                            clearFieldError("slug");
                                        }}
                                    />
                                    {fieldError("slug") && (
                                        <FormControl.Validation variant="error">
                                            {fieldError("slug")}
                                        </FormControl.Validation>
                                    )}
                                    <FormControl.Caption>{t("slugCaption")}</FormControl.Caption>
                                </FormControl>
                            </div>
                        </div>

                        <div className="gh-dialog-section">
                            <span className="gh-dialog-section-title">{t("sectionLocales")}</span>
                            <ProjectLocaleEditor
                                creating
                                value={languages}
                                onChange={setLanguages}
                                disabled={pending}
                            />
                        </div>

                        <div className="gh-dialog-section">
                            <span className="gh-dialog-section-title">{t("sectionChannels")}</span>
                            <div className="gh-dialog-choice-grid">
                                {CHANNEL_PRESETS.map((channel) => {
                                    const checked = channels.includes(channel.slug);
                                    const locked = checked && channels.length === 1;
                                    return (
                                        <label
                                            key={channel.slug}
                                            className="gh-dialog-choice-card"
                                            data-checked={checked ? "true" : undefined}
                                            data-disabled={pending || locked ? "true" : undefined}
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
            ) : null}
        </>
    );
}
