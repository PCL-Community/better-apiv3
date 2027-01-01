import { DialogOptionRow } from "@/components/admin/dialog-option-row";
import { useFlash } from "@/components/admin/flash";
import { SettingsNavigation } from "@/components/admin/settings-navigation";
import { localizeApiError } from "@/i18n/errors";
import { configureFeed, type SparkleForm } from "@/client/distribution";
import type { SparkleConfigDto } from "@/client/types";
import { Banner, Button, FormControl, Select, Textarea, TextInput } from "@primer/react";
import { useTranslations } from "use-intl";
import { usePageQueries } from "@/client/queries";
import { useRefresh } from "@/client/navigation";
import { type ReactNode, useState, useTransition } from "react";

import styles from "./sparkle.module.css";

type ConfigForm = {
    enabled: boolean;
    bundleIdentifier: string;
    feedTitle: string;
    feedDescription: string;
    defaultMinMacosVersion: string;
    notesMode: "inline_markdown" | "external_html";
    enclosureBaseUrl: string;
    includeMirrorsExtension: boolean;
};

function toConfigForm(config: SparkleConfigDto | null, projectName: string): ConfigForm {
    return {
        enabled: config?.enabled ?? true,
        bundleIdentifier: config?.bundleIdentifier ?? "",
        feedTitle: config?.feedTitle ?? projectName,
        feedDescription: config?.feedDescription ?? "",
        defaultMinMacosVersion: config?.defaultMinMacosVersion ?? "13.0.0",
        notesMode: config?.notesMode ?? "inline_markdown",
        enclosureBaseUrl: config?.enclosureBaseUrl ?? "",
        includeMirrorsExtension: config?.includeMirrorsExtension ?? true,
    };
}

function normalizeConfig(form: ConfigForm): ConfigForm {
    return {
        ...form,
        bundleIdentifier: form.bundleIdentifier.trim(),
        feedTitle: form.feedTitle.trim(),
        feedDescription: form.feedDescription.trim(),
        defaultMinMacosVersion: form.defaultMinMacosVersion.trim(),
        enclosureBaseUrl: form.enclosureBaseUrl.trim(),
    };
}

function configSignature(form: ConfigForm): string {
    return JSON.stringify(normalizeConfig(form));
}

type EditorProps = { projectId: string; editable: boolean };

function useSave() {
    const errors = useTranslations("ApiErrors");
    const { showFlash } = useFlash();
    const refreshData = useRefresh();
    const { read } = usePageQueries();
    const [error, setError] = useState("");
    const [saving, setSaving] = useState(false);
    const [refreshing, transition] = useTransition();
    const pending = saving || refreshing;

    async function save(projectId: string, body: SparkleForm, success: string, failure: string) {
        if (pending) {
            return;
        }
        setSaving(true);
        setError("");

        try {
            await configureFeed(read, projectId, body);

            showFlash(success, "success");
            transition(() => refreshData("distribution"));
        } catch (cause) {
            setError(localizeApiError(cause, errors, failure));
        } finally {
            setSaving(false);
        }
    }

    return { save, error, pending };
}

function Editor({
    editable,
    error,
    title,
    subtitle,
    confirmLabel,
    pending,
    confirmDisabled,
    onConfirm,
    onReset,
    dirty,
    children,
}: {
    dirty: boolean;
    editable: boolean;
    error: string;
    title: string;
    subtitle: ReactNode;
    confirmLabel: string;
    pending: boolean;
    confirmDisabled: boolean;
    onConfirm: () => void;
    onReset: () => void;
    children: ReactNode;
}) {
    const t = useTranslations("Sparkle");
    return (
        <form
            className="gh-form-page"
            aria-label={title}
            onSubmit={(event) => {
                event.preventDefault();
                if (editable && !pending && !confirmDisabled) {
                    onConfirm();
                }
            }}
        >
            <header className={styles.formHeading}>
                <h2 className="gh-section-title">{title}</h2>
                <div className={styles.description}>{subtitle}</div>
            </header>
            {!editable && (
                <Banner
                    variant="info"
                    title={t("readOnly")}
                />
            )}
            <fieldset
                className={styles.fields}
                disabled={!editable || pending}
            >
                {children}
            </fieldset>
            {error && (
                <Banner
                    variant="critical"
                    title={error}
                />
            )}
            {editable && (
                <div className={styles.inline}>
                    <Button
                        type="submit"
                        variant="primary"
                        disabled={pending || confirmDisabled}
                        loading={pending}
                    >
                        {confirmLabel}
                    </Button>
                    <Button
                        type="button"
                        disabled={pending}
                        onClick={onReset}
                    >
                        {t("reset")}
                    </Button>
                    <SettingsNavigation
                        dirty={dirty}
                        pending={pending}
                    />
                </div>
            )}
        </form>
    );
}

function Field({
    label,
    value,
    onChange,
    invalid,
    hint,
    required,
    ...props
}: {
    label: string;
    value: string;
    onChange: (value: string) => void;
    invalid?: string | false;
    hint?: string;
    required?: boolean;
    maxLength?: number;
    placeholder?: string;
    inputMode?: "numeric" | "url";
}) {
    return (
        <FormControl required={!!required}>
            <FormControl.Label>{label}</FormControl.Label>
            <TextInput
                block
                value={value}
                onChange={(event) => onChange(event.target.value)}
                {...props}
            />
            {invalid && <FormControl.Validation variant="error">{invalid}</FormControl.Validation>}
            {hint && <FormControl.Caption>{hint}</FormControl.Caption>}
        </FormControl>
    );
}

const macVersion = /^\d+\.\d+(?:\.\d+)?$/;

export function ConfigPage({
    config,
    projectName,
    ...props
}: EditorProps & {
    config: SparkleConfigDto | null;
    projectName: string;
}) {
    const t = useTranslations("Sparkle");
    const { pending, save, error } = useSave();
    const [initial] = useState(() => toConfigForm(config, projectName));
    const [form, setForm] = useState(initial);
    const data = normalizeConfig(form);
    const invalidBundle = !/^[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/.test(data.bundleIdentifier);
    const invalidMin = !macVersion.test(data.defaultMinMacosVersion);
    const url = data.enclosureBaseUrl;
    const invalidUrl = !!url && (!/^https:\/\/[^\s?#]+$/.test(url) || !URL.canParse(url));
    const unchanged = !!config && configSignature(form) === configSignature(initial);
    const disabled = pending || !props.editable;

    if (!props.editable && !config) {
        return (
            <Banner
                variant="info"
                title={t("statusNotConfigured")}
            />
        );
    }

    return (
        <Editor
            editable={props.editable}
            error={error}
            title={t("configHeading")}
            subtitle={t("configDesc")}
            dirty={configSignature(form) !== configSignature(initial)}
            confirmLabel={t("saveConfig")}
            pending={pending}
            onReset={() => setForm(initial)}
            confirmDisabled={
                unchanged || invalidBundle || invalidMin || invalidUrl || !data.feedTitle
            }
            onConfirm={() =>
                save(
                    props.projectId,
                    { ...data, enclosureBaseUrl: url || null },
                    t("configSavedFlash"),
                    t("configSaveFailed"),
                )
            }
        >
            <div className="gh-dialog-option-list">
                <DialogOptionRow
                    title={t("enabledLabel")}
                    description={t("enabledCaption")}
                    checked={form.enabled}
                    disabled={disabled}
                    onChange={(enabled) => setForm({ ...form, enabled })}
                />
            </div>
            <div className="gh-form-row">
                <Field
                    label={t("bundleIdentifierLabel")}
                    hint={t("bundleIdentifierCaption")}
                    required
                    maxLength={128}
                    placeholder="com.example.app"
                    value={form.bundleIdentifier}
                    invalid={!!data.bundleIdentifier && invalidBundle && t("invalidBundle")}
                    onChange={(bundleIdentifier) => setForm({ ...form, bundleIdentifier })}
                />
                <Field
                    label={t("feedTitleLabel")}
                    value={form.feedTitle}
                    maxLength={200}
                    required
                    onChange={(feedTitle) => setForm({ ...form, feedTitle })}
                />
            </div>
            <FormControl>
                <FormControl.Label>{t("feedDescriptionLabel")}</FormControl.Label>
                <Textarea
                    block
                    rows={2}
                    maxLength={2000}
                    value={form.feedDescription}
                    onChange={(event) =>
                        setForm({
                            ...form,
                            feedDescription: event.target.value,
                        })
                    }
                />
            </FormControl>
            <div className="gh-form-row">
                <Field
                    label={t("defaultMinMacosVersionLabel")}
                    required
                    value={form.defaultMinMacosVersion}
                    invalid={invalidMin && t("invalidMacos")}
                    onChange={(defaultMinMacosVersion) =>
                        setForm({
                            ...form,
                            defaultMinMacosVersion,
                        })
                    }
                />
                <FormControl>
                    <FormControl.Label>{t("notesModeLabel")}</FormControl.Label>
                    <Select
                        block
                        value={form.notesMode}
                        onChange={(event) =>
                            setForm({
                                ...form,
                                notesMode: event.target.value as ConfigForm["notesMode"],
                            })
                        }
                    >
                        <Select.Option value="inline_markdown">
                            {t("notesInlineMarkdown")}
                        </Select.Option>
                        <Select.Option value="external_html">
                            {t("notesExternalHtml")}
                        </Select.Option>
                    </Select>
                </FormControl>
            </div>
            <h3 className={styles.formSection}>{t("downloads")}</h3>
            <Field
                label={t("enclosureBaseUrlLabel")}
                hint={t("enclosureBaseUrlCaption")}
                inputMode="url"
                placeholder="https://cdn.example.com"
                value={form.enclosureBaseUrl}
                invalid={invalidUrl && t("invalidUrl")}
                onChange={(enclosureBaseUrl) => setForm({ ...form, enclosureBaseUrl })}
            />
            <div className="gh-dialog-option-list">
                <DialogOptionRow
                    title={t("includeMirrorsLabel")}
                    description={t("includeMirrorsCaption")}
                    checked={form.includeMirrorsExtension}
                    disabled={disabled}
                    onChange={(includeMirrorsExtension) =>
                        setForm({
                            ...form,
                            includeMirrorsExtension,
                        })
                    }
                />
            </div>
        </Editor>
    );
}
