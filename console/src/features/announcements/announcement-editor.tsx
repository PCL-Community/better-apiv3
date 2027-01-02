import {
    AlertIcon,
    CheckCircleIcon,
    ClockIcon,
    CopyIcon,
    GlobeIcon,
    LinkIcon,
    NoteIcon,
    PlusIcon,
    SlidersIcon,
    TrashIcon,
    XCircleIcon,
} from "@primer/octicons-react";
import {
    ActionList,
    ActionMenu,
    Banner,
    Button,
    Dialog,
    FormControl,
    IconButton,
    Label,
    SegmentedControl,
    Text,
    TextInput,
} from "@primer/react";
import { useNavigate } from "@tanstack/react-router";
import React, { useState } from "react";
import { useLocale, useTranslations } from "use-intl";

import { ApiClientError } from "@/api/errors";
import { useUnsavedChanges } from "@/app/navigation";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { DialogOptionRow } from "@/components/dialog-option-row";
import { LabeledToggle } from "@/components/labeled-toggle";
import { actionSignal } from "@/app/session-events";
import { useFlash } from "@/components/flash";
import { useFormError } from "@/components/use-form-error";
import { packageFormatPattern } from "@/features/projects/identifiers";
import { packagePresets } from "@/features/projects/packages";
import { localizeApiError } from "@/i18n/errors";
import { getLocaleLabel } from "@/i18n/locales";
import { formatDateTime } from "@/lib/format";
import { renderMarkdown } from "@/lib/markdown";

import styles from "./announcement-editor.module.css";
import {
    useAnnouncementEditor,
    type AnnouncementAction,
    type AnnouncementDetailDto,
} from "./queries";

function toLocalInput(value: string | null): string {
    if (!value) {
        return "";
    }
    const date = new Date(value);
    const offset = date.getTimezoneOffset() * 60_000;
    return new Date(date.getTime() - offset).toISOString().slice(0, 16);
}

function fromLocalInput(value: string): string | null {
    return value ? new Date(value).toISOString() : null;
}

const platformScopeValues = ["windows", "linux", "macos"] as const;

type AnnouncementField =
    | "title"
    | "bodyMarkdown"
    | "endsAt"
    | "scopeChannels"
    | "scopePlatforms"
    | "scopePackages"
    | `actions.${number}.label`
    | `actions.${number}.url`;

const PLATFORM_SCOPE_LABELS: Record<(typeof platformScopeValues)[number], string> = {
    windows: "Windows",
    linux: "Linux",
    macos: "macOS",
};

function parseList(value: string): string[] {
    return value
        .split(",")
        .map((item) => item.trim())
        .filter(Boolean);
}

function ChecklistItem({ ok, children }: { ok: boolean; children: React.ReactNode }) {
    return (
        <span
            className="gh-checklist-item"
            data-ok={ok ? "true" : "false"}
        >
            {ok ? <CheckCircleIcon size={15} /> : <XCircleIcon size={15} />}
            <span>{children}</span>
        </span>
    );
}

type MultiSelectOption = {
    value: string;
    label: string;
};

function MultiSelectMenu({
    label,
    values,
    options,
    placeholder,
    name,
    disabled,
    onChange,
    customEntry,
}: {
    label: string;
    values: string[];
    options: readonly MultiSelectOption[];
    placeholder: string;
    name: string;
    disabled?: boolean;
    onChange: (values: string[]) => void;
    customEntry?: { placeholder: string; addLabel: string };
}) {
    const [custom, setCustom] = useState("");
    const selected = new Set(values);
    const optionLabels = new Map(options.map((option) => [option.value, option.label]));
    const fullSummary = values.length
        ? values.map((value) => optionLabels.get(value) ?? value).join(", ")
        : placeholder;
    const visibleSummary =
        values.length > 2
            ? `${values
                  .slice(0, 2)
                  .map((value) => optionLabels.get(value) ?? value)
                  .join(", ")} +${values.length - 2}`
            : fullSummary;

    function addCustom() {
        const additions = parseList(custom);
        if (!additions.length) {
            return;
        }
        const next = [...values];
        for (const value of additions) {
            if (!next.includes(value)) {
                next.push(value);
            }
        }
        onChange(next);
        setCustom("");
    }

    return (
        <ActionMenu>
            <ActionMenu.Button
                size="small"
                name={name}
                disabled={disabled || options.length === 0}
                aria-label={label}
                title={fullSummary}
                className={styles.multiSelectButton}
            >
                <span className={styles.multiSelectSummary}>{visibleSummary}</span>
            </ActionMenu.Button>
            <ActionMenu.Overlay align="end">
                <ActionList
                    selectionVariant="multiple"
                    style={{ minWidth: 260, maxWidth: 340 }}
                >
                    <ActionList.Group>
                        <ActionList.GroupHeading>{label}</ActionList.GroupHeading>
                        {options.map((option) => (
                            <ActionList.Item
                                key={option.value}
                                selected={selected.has(option.value)}
                                disabled={disabled}
                                onSelect={(event) => {
                                    event.preventDefault();
                                    onChange(
                                        selected.has(option.value)
                                            ? values.filter((value) => value !== option.value)
                                            : [...values, option.value],
                                    );
                                }}
                            >
                                {option.label}
                            </ActionList.Item>
                        ))}
                    </ActionList.Group>
                </ActionList>
                {customEntry ? (
                    <div className={styles.customEntry}>
                        <TextInput
                            size="small"
                            block
                            value={custom}
                            aria-label={customEntry.placeholder}
                            placeholder={customEntry.placeholder}
                            disabled={disabled}
                            onChange={(event) => setCustom(event.target.value)}
                            onKeyDown={(event) => {
                                if (event.key === "Enter") {
                                    event.preventDefault();
                                    addCustom();
                                }
                            }}
                        />
                        <IconButton
                            type="button"
                            icon={PlusIcon}
                            variant="invisible"
                            size="small"
                            aria-label={customEntry.addLabel}
                            title={customEntry.addLabel}
                            disabled={disabled || !custom.trim()}
                            onClick={addCustom}
                        />
                    </div>
                ) : null}
            </ActionMenu.Overlay>
        </ActionMenu>
    );
}

export function AnnouncementEditor({
    organizationId,
    projectId,
    defaultLocale,
    supportedLocales,
    availableChannels,
    initialAnnouncement,
    initialLocale,
    canEdit,
    canPublish,
    canArchive,
    canDeleteDraft,
}: {
    organizationId: string;
    projectId: string;
    defaultLocale: string;
    supportedLocales: string[];
    availableChannels: string[];
    initialAnnouncement: AnnouncementDetailDto;
    initialLocale: string;
    canEdit: boolean;
    canPublish: boolean;
    canArchive: boolean;
    canDeleteDraft: boolean;
}) {
    const t = useTranslations("Announcements");
    const tCommon = useTranslations("Common");
    const tApiErrors = useTranslations("ApiErrors");
    const uiLocale = useLocale();
    const navigate = useNavigate();
    const { showFlash } = useFlash();
    const initialTranslation = initialAnnouncement.translations.find(
        (translation) => translation.locale === initialLocale,
    );

    const [detail, setDetail] = useState(initialAnnouncement);
    const { updateAnnouncement, removeDraft } = useAnnouncementEditor(detail);
    const [activeLocale, setActiveLocale] = useState(initialLocale);
    const [title, setTitle] = useState(initialTranslation?.title ?? "");
    const [bodyMarkdown, setBodyMarkdown] = useState(initialTranslation?.bodyMarkdown ?? "");
    const [actions, setActions] = useState<AnnouncementAction[]>(initialTranslation?.actions ?? []);
    const [reviewed, setReviewed] = useState(
        initialTranslation ? initialTranslation.reviewedAt !== null : true,
    );
    const [pinned, setPinned] = useState(initialAnnouncement.pinned);
    const [startsAtDraft, setStartsAt] = useState<string | null>(null);
    const [endsAtDraft, setEndsAt] = useState<string | null>(null);
    const startsAt = startsAtDraft ?? toLocalInput(detail.startsAt);
    const endsAt = endsAtDraft ?? toLocalInput(detail.endsAt);
    const [scopeChannels, setScopeChannels] = useState(
        initialAnnouncement.scopeChannels.join(", "),
    );
    const [scopePlatforms, setScopePlatforms] = useState(
        initialAnnouncement.scopePlatforms.join(", "),
    );
    const [scopePackages, setScopePackages] = useState(
        initialAnnouncement.scopePackages.join(", "),
    );
    const [previewMode, setPreviewMode] = useState<"write" | "preview">("write");
    const [previewHtml, setPreviewHtml] = useState<string | null>(null);
    const [translationDirty, setTranslationDirty] = useState(false);
    const [metaDirty, setMetaDirty] = useState(false);
    const [pending, setPending] = useState(false);
    const readOnly = !canEdit || pending;
    const [publishOpen, setPublishOpen] = useState(false);
    const [publishRowVersion, setPublishRowVersion] = useState<number | null>(null);
    const [publishDetail, setPublishDetail] = useState<AnnouncementDetailDto | null>(null);
    const [archiveOpen, setArchiveOpen] = useState(false);
    const [removeTranslation, setRemoveTranslation] = useState(false);
    const [deleteOpen, setDeleteOpen] = useState(false);
    const [pendingLocale, setPendingLocale] = useState<string | null>(null);
    const messages = { t, tApiErrors };
    const { formRef, error, fieldError, clearFieldError, setError } = useFormError<
        AnnouncementField,
        typeof messages
    >(messages);

    const dirty = translationDirty || metaDirty;
    const blocker = useUnsavedChanges(dirty);
    const pendingNavigation = blocker.status === "blocked";
    const channelScope = parseList(scopeChannels);
    const invalidChannels = channelScope.filter((channel) => !availableChannels.includes(channel));
    const invalidPlatforms = parseList(scopePlatforms).filter(
        (platform) =>
            !platformScopeValues.includes(platform as (typeof platformScopeValues)[number]),
    );
    const activeTranslation = detail.translations.find((item) => item.locale === activeLocale);
    const defaultTranslation = detail.translations.find((item) => item.locale === defaultLocale);
    const defaultTitle = defaultTranslation?.title ?? "";
    const defaultBody = defaultTranslation?.bodyMarkdown ?? "";
    const stateLabel =
        detail.state === "published"
            ? t("statePublished")
            : detail.state === "archived"
              ? t("stateArchived")
              : t("stateDraft");

    function applyLocale(locale: string, source: AnnouncementDetailDto) {
        const translation = source.translations.find((item) => item.locale === locale);
        setError(null);
        setActiveLocale(locale);
        setTitle(translation?.title ?? "");
        setBodyMarkdown(translation?.bodyMarkdown ?? "");
        setActions(translation?.actions ?? []);
        setReviewed(translation ? translation.reviewedAt !== null : true);
        setPreviewMode("write");
        setPreviewHtml(null);
        setTranslationDirty(false);
    }

    function requestLocale(locale: string) {
        if (locale === activeLocale) {
            return;
        }
        if (dirty) {
            setPendingLocale(locale);
            return;
        }
        applyLocale(locale, detail);
    }

    async function saveAndSwitchLocale() {
        if (!pendingLocale) {
            return;
        }
        const saved = await saveAll();
        if (!saved) {
            return;
        }
        applyLocale(pendingLocale, saved);
        setPendingLocale(null);
    }

    function discardAndSwitchLocale() {
        if (!pendingLocale) {
            return;
        }
        applyMetadata(detail);
        applyLocale(pendingLocale, detail);
        setPendingLocale(null);
        setError(null);
    }

    function applyMetadata(updated: AnnouncementDetailDto) {
        setDetail(updated);
        setPinned(updated.pinned);
        setStartsAt(null);
        setEndsAt(null);
        setScopeChannels(updated.scopeChannels.join(", "));
        setScopePlatforms(updated.scopePlatforms.join(", "));
        setScopePackages(updated.scopePackages.join(", "));
        setMetaDirty(false);
    }

    function applyTranslation(updated: AnnouncementDetailDto) {
        setDetail(updated);
        const translation = updated.translations.find((item) => item.locale === activeLocale);
        setTitle(translation?.title ?? "");
        setBodyMarkdown(translation?.bodyMarkdown ?? "");
        setActions(translation?.actions ?? []);
        setReviewed(translation ? translation.reviewedAt !== null : true);
        setTranslationDirty(false);
        if ((translation?.bodyMarkdown ?? "") !== bodyMarkdown) {
            setPreviewMode("write");
            setPreviewHtml(null);
        }
    }

    function friendlyError(
        submitError: unknown,
        fallback: "saveFailed" | "actionFailed" | "deleteFailed",
    ) {
        return ({ t, tApiErrors }: typeof messages) => {
            if (
                submitError instanceof ApiClientError
                && submitError.code === "ROW_VERSION_CONFLICT"
            ) {
                return t("rowVersionConflict");
            }
            if (
                submitError instanceof Error
                && /ROW_VERSION|row version/i.test(submitError.message)
            ) {
                return t("rowVersionConflict");
            }
            return localizeApiError(submitError, tApiErrors, t(fallback));
        };
    }

    function rejectField(
        field: AnnouncementField,
        message: (translations: typeof messages) => string,
    ) {
        setPendingLocale(null);
        blocker.reset?.();
        setError(message, field);
        return null;
    }

    async function saveAll(): Promise<AnnouncementDetailDto | null> {
        if (!canEdit || pending) {
            return null;
        }
        if (!dirty) {
            return detail;
        }
        if (translationDirty) {
            if (!title.trim()) {
                return rejectField("title", ({ t }) => t("titleRequired"));
            }
            if (!bodyMarkdown.trim()) {
                setPreviewMode("write");
                return rejectField("bodyMarkdown", ({ t }) => t("bodyRequired"));
            }
            for (const [index, action] of actions.entries()) {
                const label = action.label.trim();
                const url = action.url.trim();
                if (!label && !url) {
                    continue;
                }
                if (!label) {
                    return rejectField(`actions.${index}.label`, ({ t }) =>
                        t("actionLabelRequired"),
                    );
                }
                if (!url.startsWith("https://") || !URL.canParse(url)) {
                    return rejectField(`actions.${index}.url`, ({ t }) => t("actionUrlInvalid"));
                }
            }
        }
        if (metaDirty && timeInvalid) {
            return rejectField("endsAt", ({ t }) => t("endsAtInvalid"));
        }
        if (metaDirty && invalidChannels.length > 0) {
            return rejectField("scopeChannels", ({ t }) =>
                t("invalidChannelsError", {
                    channels: invalidChannels.join(t("listSeparator")),
                }),
            );
        }
        if (metaDirty && channelScope.length > 20) {
            return rejectField("scopeChannels", ({ t }) => t("channelLimit"));
        }
        if (metaDirty && invalidPlatforms.length > 0) {
            return rejectField("scopePlatforms", ({ t }) =>
                t("invalidPlatformsError", {
                    platforms: platformScopeValues.join(t("listSeparator")),
                }),
            );
        }
        const packages = parseList(scopePackages);
        if (metaDirty && packages.length > 20) {
            return rejectField("scopePackages", ({ t }) => t("packageLimit"));
        }
        if (metaDirty && packages.some((value) => !packageFormatPattern.test(value))) {
            return rejectField("scopePackages", ({ t }) => t("packageInvalid"));
        }
        setPending(true);
        setError(null);
        try {
            const current = await updateAnnouncement({
                kind: "save_announcement",
                revision: detail.rowVersion,
                settings: metaDirty
                    ? {
                          pinned,
                          starts_at:
                              startsAtDraft === null
                                  ? detail.startsAt
                                  : fromLocalInput(startsAtDraft),
                          ends_at:
                              endsAtDraft === null ? detail.endsAt : fromLocalInput(endsAtDraft),
                          channels: channelScope,
                          platforms: parseList(scopePlatforms),
                          packages,
                      }
                    : undefined,
                translation: translationDirty
                    ? {
                          locale: activeLocale,
                          title: title.trim(),
                          body_markdown: bodyMarkdown,
                          actions: actions
                              .filter((action) => action.label.trim() || action.url.trim())
                              .map((action) => ({ ...action, url: action.url.trim() })),
                          reviewed,
                      }
                    : undefined,
            });

            applyMetadata(current);
            applyTranslation(current);
            showFlash(t("savedFlash"), "success");
            return current;
        } catch (submitError) {
            const reason = friendlyError(submitError, "saveFailed");
            if (submitError instanceof ApiClientError) {
                if (submitError.code === "INVALID_TIME_WINDOW") {
                    return rejectField("endsAt", ({ t }) => t("endsAtInvalid"));
                }
                if (submitError.code === "INVALID_CHANNEL_SCOPE") {
                    return rejectField("scopeChannels", reason);
                }
            }
            setError(
                submitError instanceof ApiClientError && [400, 422].includes(submitError.status)
                    ? (messages) => messages.t("saveRejected", { reason: reason(messages) })
                    : reason,
            );
            return null;
        } finally {
            setPending(false);
        }
    }

    async function openPublish() {
        if (pending) {
            return;
        }
        setError(null);
        let current = detail;
        if (dirty) {
            const saved = await saveAll();
            if (!saved) {
                return;
            }
            current = saved;
        }
        const translation = current.translations.find((item) => item.locale === defaultLocale);
        if (!translation?.title.trim() || !translation.bodyMarkdown.trim()) {
            setError(({ t }) => t("publishMissingDefaultError"));
            return;
        }
        if (startsAt && endsAt && new Date(endsAt) <= new Date(startsAt)) {
            setError(({ t }) => t("publishInvalidWindowError"));
            return;
        }
        setPublishRowVersion(current.rowVersion);
        setPublishDetail(current);
        setPublishOpen(true);
    }

    async function transition(action: "publish" | "archive", rowVersion: number) {
        if (pending) {
            return;
        }
        setPending(true);
        setError(null);
        try {
            const updated = await updateAnnouncement({
                kind: action,
                revision: rowVersion,
            });

            setDetail(updated);
            setPublishOpen(false);
            setArchiveOpen(false);
            setPublishRowVersion(null);
            setPublishDetail(null);
            showFlash(action === "publish" ? t("publishedFlash") : t("archivedFlash"), "success");
        } catch (submitError) {
            setError(friendlyError(submitError, "actionFailed"));
        } finally {
            setPending(false);
        }
    }

    async function deleteTranslation() {
        if (pending || dirty || !activeTranslation || activeLocale === defaultLocale) {
            return;
        }
        setPending(true);
        setError(null);
        try {
            const updated = await updateAnnouncement({
                kind: "remove_translation",
                revision: detail.rowVersion,
                locale: activeLocale,
            });

            setDetail(updated);
            applyLocale(activeLocale, updated);
            showFlash(t("translationDeleted", { code: activeLocale }), "success");
        } catch (submitError) {
            setError(friendlyError(submitError, "deleteFailed"));
        } finally {
            setPending(false);
            setRemoveTranslation(false);
        }
    }

    async function deleteDraft() {
        if (pending) {
            return;
        }
        setPending(true);
        setError(null);
        try {
            const signal = actionSignal();
            await removeDraft();
            if (signal.aborted) {
                return;
            }
            void navigate({
                href: `/admin/organizations/${organizationId}/projects/${projectId}/announcements`,
                replace: true,
                ignoreBlocker: true,
            });
        } catch (submitError) {
            setError(({ t, tApiErrors }) =>
                localizeApiError(submitError, tApiErrors, t("deleteFailed")),
            );
        } finally {
            setPending(false);
        }
    }

    function proceedWithNavigation() {
        blocker.proceed?.();
    }

    async function saveAndNavigate() {
        if (pendingNavigation && (await saveAll())) {
            proceedWithNavigation();
        }
    }

    function copyDefault() {
        if (!defaultTranslation || readOnly || translationDirty) {
            return;
        }
        setTitle(defaultTranslation.title);
        setBodyMarkdown(defaultTranslation.bodyMarkdown);
        setActions(defaultTranslation.actions.map((action) => ({ ...action })));
        setReviewed(false);
        setTranslationDirty(true);
        setPreviewMode("write");
        setPreviewHtml(null);
        setError(null);
        showFlash(t("copiedFromDefaultFlash"), "success");
    }

    async function preview() {
        setPending(true);
        setError(null);

        try {
            setPreviewHtml(renderMarkdown(bodyMarkdown));
            setPreviewMode("preview");
        } catch (submitError) {
            setError(({ t, tApiErrors }) =>
                localizeApiError(submitError, tApiErrors, t("previewFailed")),
            );
        } finally {
            setPending(false);
        }
    }

    const timeInvalid = Boolean(startsAt && endsAt && new Date(endsAt) <= new Date(startsAt));
    const checklistTitle = activeLocale === defaultLocale ? title : defaultTitle;
    const checklistBody = activeLocale === defaultLocale ? bodyMarkdown : defaultBody;
    const canAttemptPublish =
        Boolean(defaultTranslation?.title.trim() && defaultTranslation.bodyMarkdown.trim())
        || (activeLocale === defaultLocale
            && Boolean(title.trim())
            && Boolean(bodyMarkdown.trim()));

    const reviewedCount = (publishDetail ?? detail).translations.filter(
        (entry) => entry.reviewedAt !== null && supportedLocales.includes(entry.locale),
    ).length;
    const publishTranslation = (publishDetail ?? detail).translations.find(
        (item) => item.locale === defaultLocale,
    );

    const selectedPlatformSet = new Set(parseList(scopePlatforms));
    const channelOptions = [...invalidChannels, ...availableChannels];
    const selectedPackageSet = new Set(parseList(scopePackages));
    const presets = platformScopeValues.flatMap((platform) =>
        selectedPlatformSet.size === 0 || selectedPlatformSet.has(platform)
            ? packagePresets[platform]
            : packagePresets[platform].filter((name) => selectedPackageSet.has(name)),
    );
    const channelMenuOptions = channelOptions.map((channel) => ({
        value: channel,
        label: channel,
    }));
    const platformMenuOptions = [
        ...invalidPlatforms.map((platform) => ({ value: platform, label: platform })),
        ...platformScopeValues.map((platform) => ({
            value: platform,
            label: PLATFORM_SCOPE_LABELS[platform],
        })),
    ];
    const packageMenuOptions = [...new Set([...presets, ...parseList(scopePackages)])].map(
        (format) => ({ value: format, label: format }),
    );

    function actionInput(action: AnnouncementAction, index: number, key: "label" | "url") {
        const field: AnnouncementField = `actions.${index}.${key}`;
        const label = key === "label";
        return (
            <FormControl disabled={readOnly}>
                <FormControl.Label visuallyHidden>
                    {t(label ? "actionLabel" : "actionUrl", { number: index + 1 })}
                </FormControl.Label>
                <TextInput
                    block
                    name={field}
                    value={action[key]}
                    leadingVisual={label ? undefined : LinkIcon}
                    maxLength={label ? 40 : undefined}
                    placeholder={label ? t("actionLabelPlaceholder") : "https://example.com"}
                    onChange={(event) => {
                        const next = [...actions];
                        next[index] = { ...action, [key]: event.target.value };
                        setActions(next);
                        clearFieldError(field);
                        setTranslationDirty(true);
                    }}
                />
                {fieldError(field) && (
                    <FormControl.Validation variant="error">
                        {fieldError(field)}
                    </FormControl.Validation>
                )}
            </FormControl>
        );
    }

    return (
        <div
            className={styles.page}
            ref={formRef}
        >
            <div className={styles.editorBar}>
                <div className={styles.barContext}>
                    <div className={styles.barHeading}>
                        <Label
                            variant={
                                detail.state === "published"
                                    ? "success"
                                    : detail.state === "archived"
                                      ? "secondary"
                                      : "attention"
                            }
                        >
                            {stateLabel}
                        </Label>
                        <span className={styles.barTitle}>{title.trim() || t("untitled")}</span>
                    </div>
                    <div className={styles.barMeta}>
                        {dirty ? (
                            <span className={styles.unsaved}>
                                <span
                                    className={styles.unsavedDot}
                                    aria-hidden="true"
                                />
                                {t("unsavedChanges")}
                            </span>
                        ) : (
                            <span className={styles.saved}>
                                <CheckCircleIcon size={14} />
                                {t("allChangesSaved")}
                            </span>
                        )}
                        {detail.publishedAt ? (
                            <span>
                                {t("publishedAt", {
                                    time: formatDateTime(detail.publishedAt, uiLocale),
                                })}
                            </span>
                        ) : null}
                    </div>
                </div>
                <div className={styles.barActions}>
                    {canEdit ? (
                        <Button
                            size="small"
                            onClick={() => {
                                void saveAll();
                            }}
                            loading={pending}
                            disabled={!dirty}
                        >
                            {t("saveButton")}
                        </Button>
                    ) : null}
                    {canPublish ? (
                        <Button
                            size="small"
                            variant="primary"
                            onClick={() => {
                                void openPublish();
                            }}
                            disabled={pending || !canAttemptPublish}
                        >
                            {t("publishButton")}
                        </Button>
                    ) : null}
                </div>
            </div>

            {error
                && !publishOpen
                && !archiveOpen
                && !deleteOpen
                && !pendingLocale
                && !pendingNavigation && (
                    <div
                        role="alert"
                        tabIndex={-1}
                    >
                        <Banner
                            variant="critical"
                            title={error}
                            onDismiss={() => setError(null)}
                        />
                    </div>
                )}

            <div className={styles.workspace}>
                <section className={`gh-box ${styles.content}`}>
                    <div className={`gh-box-header ${styles.contentHeader}`}>
                        <div className={styles.contentHeading}>
                            <span className="gh-box-title">
                                <NoteIcon size={16} />
                                <span>{t("contentTitle")}</span>
                            </span>
                            {activeLocale === defaultLocale ? (
                                <Label variant="accent">{t("sourceLocaleBadge")}</Label>
                            ) : activeTranslation ? (
                                <Label variant="success">{t("translatedBadge")}</Label>
                            ) : (
                                <Label variant="danger">{t("missingTranslationBadge")}</Label>
                            )}
                        </div>
                        <div className={styles.localeTools}>
                            <ActionMenu>
                                <ActionMenu.Button
                                    size="small"
                                    aria-label={t("languageLabel")}
                                    leadingVisual={GlobeIcon}
                                    className={styles.localeButton}
                                >
                                    <span className={styles.localeButtonText}>
                                        {getLocaleLabel(activeLocale)}
                                        <span className={styles.localeCode}>{activeLocale}</span>
                                    </span>
                                </ActionMenu.Button>
                                <ActionMenu.Overlay align="end">
                                    <ActionList
                                        selectionVariant="single"
                                        style={{ minWidth: 280, maxWidth: 360 }}
                                    >
                                        <ActionList.Group>
                                            <ActionList.GroupHeading>
                                                {t("languageLabel")}
                                            </ActionList.GroupHeading>
                                            {supportedLocales.map((locale) => {
                                                const translation = detail.translations.find(
                                                    (item) => item.locale === locale,
                                                );
                                                const status =
                                                    locale === defaultLocale
                                                        ? {
                                                              label: t("sourceLocaleBadge"),
                                                              tone: "muted",
                                                          }
                                                        : !translation
                                                          ? {
                                                                label: t("coverageMissing"),
                                                                tone: "danger",
                                                            }
                                                          : translation.sourceVersion
                                                              < detail.sourceVersion
                                                            ? {
                                                                  label: t("coverageStale"),
                                                                  tone: "attention",
                                                              }
                                                            : translation.reviewedAt === null
                                                              ? {
                                                                    label: t("coverageUnreviewed"),
                                                                    tone: "attention",
                                                                }
                                                              : {
                                                                    label: t("coverageComplete"),
                                                                    tone: "success",
                                                                };
                                                return (
                                                    <ActionList.Item
                                                        key={locale}
                                                        selected={locale === activeLocale}
                                                        disabled={
                                                            pending || locale === activeLocale
                                                        }
                                                        onSelect={() => requestLocale(locale)}
                                                    >
                                                        {getLocaleLabel(locale)}
                                                        <ActionList.Description variant="inline">
                                                            {locale}
                                                        </ActionList.Description>
                                                        <ActionList.TrailingVisual>
                                                            <span
                                                                className={styles.localeStatus}
                                                                data-tone={status.tone}
                                                            >
                                                                {status.label}
                                                            </span>
                                                        </ActionList.TrailingVisual>
                                                    </ActionList.Item>
                                                );
                                            })}
                                        </ActionList.Group>
                                    </ActionList>
                                </ActionMenu.Overlay>
                            </ActionMenu>
                            {activeLocale !== defaultLocale && canEdit ? (
                                <Button
                                    size="small"
                                    leadingVisual={CopyIcon}
                                    onClick={copyDefault}
                                    disabled={readOnly || !defaultTranslation || translationDirty}
                                >
                                    {t("copyFromDefaultButton")}
                                </Button>
                            ) : null}
                        </div>
                    </div>
                    <div className={`gh-box-body ${styles.contentBody}`}>
                        {activeTranslation ? (
                            activeTranslation.stale ? (
                                <Banner
                                    variant="warning"
                                    title={t("bannerStaleTitle")}
                                    description={t("bannerStaleDesc")}
                                />
                            ) : null
                        ) : activeLocale === defaultLocale ? (
                            <Banner
                                variant="info"
                                title={t("bannerFillDefaultTitle")}
                                description={t("bannerFillDefaultDesc")}
                            />
                        ) : (
                            <Banner
                                variant="warning"
                                title={t("bannerUntranslatedTitle")}
                                description={canEdit ? t("bannerUntranslatedDesc") : undefined}
                            />
                        )}

                        <FormControl disabled={readOnly}>
                            <FormControl.Label>{t("titleLabel")}</FormControl.Label>
                            <TextInput
                                block
                                name="title"
                                value={title}
                                maxLength={120}
                                placeholder={t("titlePlaceholder")}
                                onChange={(event) => {
                                    setTitle(event.target.value);
                                    clearFieldError("title");
                                    setTranslationDirty(true);
                                }}
                            />
                            {fieldError("title") && (
                                <FormControl.Validation variant="error">
                                    {fieldError("title")}
                                </FormControl.Validation>
                            )}
                            <FormControl.Caption>
                                {t("titleCountCaption", { count: title.length })}
                            </FormControl.Caption>
                        </FormControl>

                        <div className="gh-md-composer">
                            <div className="gh-md-composer-header">
                                <Text
                                    size="small"
                                    weight="semibold"
                                >
                                    {t("bodyLabel")}
                                </Text>
                                <SegmentedControl
                                    aria-label={t("bodyModeAriaLabel")}
                                    size="small"
                                >
                                    <SegmentedControl.Button
                                        selected={previewMode === "write"}
                                        onClick={() => setPreviewMode("write")}
                                    >
                                        {t("modeWrite")}
                                    </SegmentedControl.Button>
                                    <SegmentedControl.Button
                                        selected={previewMode === "preview"}
                                        onClick={() => {
                                            void preview();
                                        }}
                                        disabled={pending || !bodyMarkdown.trim()}
                                    >
                                        {t("modePreview")}
                                    </SegmentedControl.Button>
                                </SegmentedControl>
                            </div>
                            <div className="gh-md-composer-body">
                                {fieldError("bodyMarkdown") && (
                                    <FormControl.Validation
                                        variant="error"
                                        id="announcement-body-error"
                                    >
                                        {fieldError("bodyMarkdown")}
                                    </FormControl.Validation>
                                )}
                                {previewMode === "write" ? (
                                    <textarea
                                        className="gh-md-textarea"
                                        name="bodyMarkdown"
                                        rows={14}
                                        maxLength={20_000}
                                        aria-label={t("bodyLabel")}
                                        aria-invalid={!!fieldError("bodyMarkdown")}
                                        aria-describedby={
                                            fieldError("bodyMarkdown")
                                                ? "announcement-body-error"
                                                : undefined
                                        }
                                        placeholder={t("bodyPlaceholder")}
                                        value={bodyMarkdown}
                                        onChange={(event) => {
                                            setBodyMarkdown(event.target.value);
                                            clearFieldError("bodyMarkdown");
                                            setTranslationDirty(true);
                                        }}
                                        disabled={readOnly}
                                    />
                                ) : previewHtml ? (
                                    <div
                                        className="gh-md-preview-pane markdown-body"
                                        style={{ minHeight: 280 }}
                                        dangerouslySetInnerHTML={{ __html: previewHtml }}
                                    />
                                ) : (
                                    <div
                                        className="gh-md-preview-pane"
                                        style={{
                                            alignItems: "center",
                                            color: "var(--fgColor-muted)",
                                            display: "flex",
                                            justifyContent: "center",
                                            minHeight: 280,
                                        }}
                                    >
                                        <Text size="small">{t("bodyPreviewEmpty")}</Text>
                                    </div>
                                )}
                            </div>
                            <div className="gh-md-composer-footer">
                                <span>{t("bodyFooterHint")}</span>
                                <span>{t("charCount", { count: bodyMarkdown.length })}</span>
                            </div>
                        </div>

                        <FormControl
                            className={styles.actionField}
                            disabled={readOnly}
                        >
                            <FormControl.Label>
                                {t("actionsLabel", { count: actions.length })}
                            </FormControl.Label>
                            <div style={{ display: "grid", gap: 8, width: "100%" }}>
                                {actions.map((action, index) => (
                                    <div
                                        key={index}
                                        className="gh-action-row"
                                    >
                                        {actionInput(action, index, "label")}
                                        {actionInput(action, index, "url")}
                                        <IconButton
                                            aria-label={t("deleteActionAriaLabel")}
                                            title={t("deleteActionAriaLabel")}
                                            icon={TrashIcon}
                                            variant="invisible"
                                            className={styles.actionDelete}
                                            onClick={() => {
                                                setActions(
                                                    actions.filter((_, item) => item !== index),
                                                );
                                                setError(null);
                                                setTranslationDirty(true);
                                            }}
                                            disabled={readOnly}
                                        />
                                    </div>
                                ))}
                                <div>
                                    <Button
                                        size="small"
                                        leadingVisual={PlusIcon}
                                        onClick={() => {
                                            setActions([...actions, { label: "", url: "" }]);
                                            setTranslationDirty(true);
                                        }}
                                        disabled={readOnly || actions.length >= 3}
                                    >
                                        {t("addActionButton")}
                                    </Button>
                                </div>
                            </div>
                            <FormControl.Caption>{t("actionsCaption")}</FormControl.Caption>
                        </FormControl>

                        <div className="gh-dialog-option-list">
                            <DialogOptionRow
                                title={t("reviewedTitle")}
                                description={t("reviewedDesc")}
                                checked={reviewed}
                                disabled={readOnly}
                                onChange={(checked) => {
                                    setReviewed(checked);
                                    setTranslationDirty(true);
                                }}
                            />
                        </div>
                    </div>
                </section>

                <aside className={styles.side}>
                    <section className="gh-box">
                        <div className="gh-box-header">
                            <span className="gh-box-title">
                                <CheckCircleIcon size={16} />
                                <span>{t("checklistTitle")}</span>
                            </span>
                        </div>
                        <div
                            className="gh-box-body"
                            style={{ gap: 10 }}
                        >
                            <div className="gh-checklist">
                                <ChecklistItem ok={Boolean(defaultTranslation)}>
                                    {t("checklistDefaultCreated")}
                                </ChecklistItem>
                                <ChecklistItem ok={Boolean(checklistTitle.trim())}>
                                    {t("checklistDefaultTitle")}
                                </ChecklistItem>
                                <ChecklistItem ok={Boolean(checklistBody.trim())}>
                                    {t("checklistDefaultBody")}
                                </ChecklistItem>
                                <ChecklistItem ok={!timeInvalid}>
                                    {t("checklistWindowValid")}
                                </ChecklistItem>
                            </div>
                            {dirty ? (
                                <Text
                                    size="small"
                                    style={{ color: "var(--fgColor-muted)" }}
                                >
                                    {t("checklistAutoSaveHint")}
                                </Text>
                            ) : null}
                        </div>
                    </section>

                    <section className="gh-box">
                        <div className="gh-box-header">
                            <span className="gh-box-title">
                                <GlobeIcon size={16} />
                                <span>{t("coverageTitle")}</span>
                            </span>
                            <Label variant="secondary">
                                {detail.translations.length} / {supportedLocales.length}
                            </Label>
                        </div>
                        <div className="gh-box-list">
                            {supportedLocales.map((locale) => {
                                const translation = detail.translations.find(
                                    (item) => item.locale === locale,
                                );
                                const isActive = locale === activeLocale;
                                return (
                                    <div
                                        key={locale}
                                        className="gh-locale-row"
                                        data-active={isActive ? "true" : undefined}
                                    >
                                        <Button
                                            size="small"
                                            variant="invisible"
                                            onClick={() => requestLocale(locale)}
                                            disabled={pending}
                                        >
                                            {getLocaleLabel(locale)}
                                            {locale === defaultLocale ? t("sourceTagShort") : ""}
                                        </Button>
                                        {translation ? (
                                            translation.sourceVersion < detail.sourceVersion ? (
                                                <Label variant="attention">
                                                    {t("coverageStale")}
                                                </Label>
                                            ) : translation.reviewedAt === null ? (
                                                <Label variant="attention">
                                                    {t("coverageUnreviewed")}
                                                </Label>
                                            ) : (
                                                <Label variant="success">
                                                    {t("coverageComplete")}
                                                </Label>
                                            )
                                        ) : (
                                            <Label variant="danger">{t("coverageMissing")}</Label>
                                        )}
                                    </div>
                                );
                            })}
                        </div>
                    </section>
                </aside>

                <div className={styles.settings}>
                    <section className="gh-box">
                        <div className="gh-box-header">
                            <span className="gh-box-title">
                                <SlidersIcon size={16} />
                                <span>{t("audienceTitle")}</span>
                            </span>
                        </div>
                        <div className={styles.settingList}>
                            <div className={styles.settingRow}>
                                <div className={styles.settingCopy}>
                                    <span className={styles.settingTitle}>
                                        {t("channelScopeLabel")}
                                    </span>
                                    <span className={styles.settingDesc}>
                                        {channelOptions.length > 0
                                            ? t("channelScopeAllCaption")
                                            : t("noChannelsAvailable")}
                                    </span>
                                    {invalidChannels.length > 0 || fieldError("scopeChannels") ? (
                                        <span className={styles.settingError}>
                                            {fieldError("scopeChannels")
                                                ?? t("invalidChannelsError", {
                                                    channels: invalidChannels.join(
                                                        t("listSeparator"),
                                                    ),
                                                })}
                                        </span>
                                    ) : null}
                                </div>
                                <div className={styles.settingControl}>
                                    <MultiSelectMenu
                                        label={t("channelScopeLabel")}
                                        values={channelScope}
                                        options={channelMenuOptions}
                                        placeholder={t("scopeUnlimited")}
                                        name="scopeChannels"
                                        disabled={readOnly}
                                        onChange={(next) => {
                                            setScopeChannels(next.join(", "));
                                            clearFieldError("scopeChannels");
                                            setMetaDirty(true);
                                        }}
                                    />
                                </div>
                            </div>

                            <div className={styles.settingRow}>
                                <div className={styles.settingCopy}>
                                    <span className={styles.settingTitle}>
                                        {t("platformScopeLabel")}
                                    </span>
                                    <span className={styles.settingDesc}>
                                        {t("platformScopeAllCaption")}
                                    </span>
                                    {invalidPlatforms.length > 0 ? (
                                        <span className={styles.settingError}>
                                            {t("invalidPlatformsError", {
                                                platforms: platformScopeValues.join(
                                                    t("listSeparator"),
                                                ),
                                            })}
                                        </span>
                                    ) : null}
                                </div>
                                <div className={styles.settingControl}>
                                    <MultiSelectMenu
                                        label={t("platformScopeLabel")}
                                        values={parseList(scopePlatforms)}
                                        options={platformMenuOptions}
                                        placeholder={t("scopeUnlimited")}
                                        name="scopePlatforms"
                                        disabled={readOnly}
                                        onChange={(next) => {
                                            setScopePlatforms(next.join(", "));
                                            clearFieldError("scopePlatforms");
                                            setMetaDirty(true);
                                        }}
                                    />
                                </div>
                            </div>

                            <div className={styles.settingRow}>
                                <div className={styles.settingCopy}>
                                    <span className={styles.settingTitle}>
                                        {t("packageScopeLabel")}
                                    </span>
                                    <span className={styles.settingDesc}>
                                        {t("packageScopePlaceholder")}
                                    </span>
                                    {fieldError("scopePackages") ? (
                                        <span className={styles.settingError}>
                                            {fieldError("scopePackages")}
                                        </span>
                                    ) : null}
                                </div>
                                <div className={styles.settingControl}>
                                    <MultiSelectMenu
                                        label={t("packageScopeLabel")}
                                        values={parseList(scopePackages)}
                                        options={packageMenuOptions}
                                        placeholder={t("scopeUnlimited")}
                                        name="scopePackages"
                                        disabled={readOnly}
                                        customEntry={{
                                            placeholder: t("customPackagePlaceholder"),
                                            addLabel: t("customPackageAdd"),
                                        }}
                                        onChange={(next) => {
                                            setScopePackages(next.join(", "));
                                            clearFieldError("scopePackages");
                                            setMetaDirty(true);
                                        }}
                                    />
                                </div>
                            </div>

                            <div className={styles.settingRow}>
                                <div className={styles.settingCopy}>
                                    <span className={styles.settingTitle}>{t("pinnedTitle")}</span>
                                    <span className={styles.settingDesc}>{t("pinnedDesc")}</span>
                                </div>
                                <div className={styles.settingControl}>
                                    <LabeledToggle
                                        id="announcement-pinned-toggle"
                                        label={t("pinnedTitle")}
                                        checked={pinned}
                                        disabled={readOnly}
                                        onChange={(checked) => {
                                            setPinned(checked);
                                            setMetaDirty(true);
                                        }}
                                    />
                                </div>
                            </div>
                        </div>
                    </section>

                    <section className="gh-box">
                        <div className="gh-box-header">
                            <span className="gh-box-title">
                                <ClockIcon size={16} />
                                <span>{t("scheduleTitle")}</span>
                            </span>
                            {(startsAt || endsAt) && canEdit ? (
                                <Button
                                    size="small"
                                    variant="invisible"
                                    disabled={pending}
                                    onClick={() => {
                                        setStartsAt("");
                                        setEndsAt("");
                                        clearFieldError("endsAt");
                                        setMetaDirty(true);
                                    }}
                                >
                                    {t("clearScheduleButton")}
                                </Button>
                            ) : null}
                        </div>
                        <div className={styles.settingList}>
                            <div className={styles.settingRow}>
                                <div className={styles.settingCopy}>
                                    <label
                                        className={styles.settingTitle}
                                        htmlFor="announcement-starts-at"
                                    >
                                        {t("startsAtLabel")}
                                    </label>
                                    <span className={styles.settingDesc}>
                                        {t("startsAtCaption")}
                                    </span>
                                </div>
                                <div className={styles.settingControl}>
                                    <TextInput
                                        id="announcement-starts-at"
                                        className={styles.dateInput}
                                        name="startsAt"
                                        type="datetime-local"
                                        value={startsAt}
                                        disabled={readOnly}
                                        onChange={(event) => {
                                            setStartsAt(event.target.value);
                                            clearFieldError("endsAt");
                                            setMetaDirty(true);
                                        }}
                                    />
                                </div>
                            </div>

                            <div className={styles.settingRow}>
                                <div className={styles.settingCopy}>
                                    <label
                                        className={styles.settingTitle}
                                        htmlFor="announcement-ends-at"
                                    >
                                        {t("endsAtLabel")}
                                    </label>
                                    {timeInvalid || fieldError("endsAt") ? (
                                        <span
                                            id="announcement-ends-at-error"
                                            className={styles.settingError}
                                        >
                                            {t("endsAtInvalid")}
                                        </span>
                                    ) : (
                                        <span className={styles.settingDesc}>
                                            {t("endsAtCaption")}
                                        </span>
                                    )}
                                </div>
                                <div className={styles.settingControl}>
                                    <TextInput
                                        id="announcement-ends-at"
                                        className={styles.dateInput}
                                        name="endsAt"
                                        type="datetime-local"
                                        value={endsAt}
                                        disabled={readOnly}
                                        aria-invalid={timeInvalid || !!fieldError("endsAt")}
                                        aria-describedby={
                                            timeInvalid || fieldError("endsAt")
                                                ? "announcement-ends-at-error"
                                                : undefined
                                        }
                                        onChange={(event) => {
                                            setEndsAt(event.target.value);
                                            clearFieldError("endsAt");
                                            setMetaDirty(true);
                                        }}
                                    />
                                </div>
                            </div>
                        </div>
                    </section>
                </div>

                {canEdit
                && ((activeTranslation && activeLocale !== defaultLocale)
                    || canArchive
                    || (canDeleteDraft && detail.state === "draft")) ? (
                    <section className={`gh-box gh-danger-box ${styles.danger}`}>
                        <div className="gh-box-header">
                            <span className="gh-box-title">
                                <AlertIcon size={16} />
                                <span>{t("dangerZoneTitle")}</span>
                            </span>
                        </div>
                        <div className="gh-box-list">
                            {activeTranslation && activeLocale !== defaultLocale && (
                                <div className="gh-danger-row">
                                    <div className="gh-danger-copy">
                                        <Text
                                            size="small"
                                            weight="semibold"
                                        >
                                            {t("deleteTranslation", { code: activeLocale })}
                                        </Text>
                                        <Text
                                            size="small"
                                            style={{ color: "var(--fgColor-muted)" }}
                                        >
                                            {dirty
                                                ? t("translationDirty")
                                                : t("deleteTranslationHint")}
                                        </Text>
                                    </div>
                                    <Button
                                        size="small"
                                        variant="danger"
                                        disabled={pending || dirty}
                                        onClick={() => setRemoveTranslation(true)}
                                    >
                                        {t("deleteTranslationButton")}
                                    </Button>
                                </div>
                            )}
                            {canArchive ? (
                                <div className="gh-danger-row">
                                    <div className="gh-danger-copy">
                                        <Text
                                            size="small"
                                            weight="semibold"
                                        >
                                            {t("archiveRowTitle")}
                                        </Text>
                                        <Text
                                            size="small"
                                            style={{ color: "var(--fgColor-muted)" }}
                                        >
                                            {dirty ? t("archiveRowDirtyDesc") : t("archiveRowDesc")}
                                        </Text>
                                    </div>
                                    <Button
                                        size="small"
                                        variant="danger"
                                        onClick={() => {
                                            setError(null);
                                            setArchiveOpen(true);
                                        }}
                                        disabled={pending || dirty || detail.state === "archived"}
                                    >
                                        {t("archiveButton")}
                                    </Button>
                                </div>
                            ) : null}
                            {canDeleteDraft && detail.state === "draft" ? (
                                <div className="gh-danger-row">
                                    <div className="gh-danger-copy">
                                        <Text
                                            size="small"
                                            weight="semibold"
                                        >
                                            {t("deleteDraftRowTitle")}
                                        </Text>
                                        <Text
                                            size="small"
                                            style={{ color: "var(--fgColor-muted)" }}
                                        >
                                            {t("deleteDraftRowDesc")}
                                        </Text>
                                    </div>
                                    <Button
                                        size="small"
                                        variant="danger"
                                        onClick={() => {
                                            setError(null);
                                            setDeleteOpen(true);
                                        }}
                                        disabled={pending}
                                    >
                                        {t("deleteDraftButton")}
                                    </Button>
                                </div>
                            ) : null}
                        </div>
                    </section>
                ) : null}
            </div>

            {pendingLocale ? (
                <Dialog
                    title={t("switchLocaleDialogTitle")}
                    subtitle={t("switchLocaleDialogSubtitle")}
                    width="medium"
                    onClose={() => {
                        if (!pending) {
                            setPendingLocale(null);
                        }
                    }}
                    footerButtons={[
                        {
                            content: t("continueEditingButton"),
                            onClick: () => setPendingLocale(null),
                            disabled: pending,
                        },
                        {
                            content: t("discardChangesButton"),
                            buttonType: "danger",
                            onClick: discardAndSwitchLocale,
                            disabled: pending,
                        },
                        {
                            content: t("saveAndSwitchButton"),
                            buttonType: "primary",
                            onClick: () => {
                                void saveAndSwitchLocale();
                            },
                            disabled: pending,
                            loading: pending,
                        },
                    ]}
                >
                    <div className="gh-dialog-confirm-body">
                        {error && (
                            <Banner
                                variant="critical"
                                title={error}
                            />
                        )}
                        <div className="gh-dialog-summary">
                            <div className="gh-dialog-kv">
                                <span className="gh-dialog-kv-label">{t("targetLocaleLabel")}</span>
                                <span className="gh-dialog-kv-value">
                                    {getLocaleLabel(pendingLocale)} (
                                    <code className="gh-code">{pendingLocale}</code>)
                                </span>
                            </div>
                        </div>
                        <Text>{t("switchLocaleBody")}</Text>
                    </div>
                </Dialog>
            ) : null}

            {pendingNavigation ? (
                <Dialog
                    title={t("unsavedNavDialogTitle")}
                    subtitle={t("unsavedNavDialogSubtitle")}
                    width="medium"
                    onClose={() => {
                        if (!pending) {
                            blocker.reset?.();
                        }
                    }}
                    footerButtons={[
                        {
                            content: t("continueEditingButton"),
                            onClick: () => blocker.reset?.(),
                            disabled: pending,
                        },
                        {
                            content: t("discardAndLeaveButton"),
                            buttonType: "danger",
                            onClick: () => {
                                applyMetadata(detail);
                                applyLocale(activeLocale, detail);
                                proceedWithNavigation();
                            },
                            disabled: pending,
                        },
                        {
                            content: t("saveAndLeaveButton"),
                            buttonType: "primary",
                            onClick: () => {
                                void saveAndNavigate();
                            },
                            disabled: pending,
                            loading: pending,
                        },
                    ]}
                >
                    <div className="gh-dialog-confirm-body">
                        {error && (
                            <Banner
                                variant="critical"
                                title={error}
                            />
                        )}
                        <Text>{t("unsavedNavBody")}</Text>
                    </div>
                </Dialog>
            ) : null}

            {publishOpen ? (
                <ConfirmDialog
                    title={t("publishDialogTitle")}
                    confirmLabel={t("publishButton")}
                    confirmButtonType="primary"
                    pending={pending}
                    onCancel={() => {
                        if (!pending) {
                            setPublishOpen(false);
                            setPublishDetail(null);
                        }
                    }}
                    onConfirm={() => {
                        void transition("publish", publishRowVersion ?? detail.rowVersion);
                    }}
                >
                    {error && (
                        <Banner
                            variant="critical"
                            title={error}
                        />
                    )}
                    <div className="gh-dialog-summary">
                        <div className="gh-dialog-kv">
                            <span className="gh-dialog-kv-label">
                                {t("publishSummaryTitleLabel")}
                            </span>
                            <span className="gh-dialog-kv-value">
                                {publishTranslation?.title ?? t("missingDefaultContent")}
                            </span>
                        </div>
                        <div className="gh-dialog-kv">
                            <span className="gh-dialog-kv-label">
                                {t("publishSummaryCoverageLabel")}
                            </span>
                            <span className="gh-dialog-kv-value">
                                {t("publishSummaryCoverageValue", {
                                    filled: reviewedCount,
                                    total: supportedLocales.length,
                                    defaultLocale: getLocaleLabel(defaultLocale),
                                })}
                            </span>
                        </div>
                        <div className="gh-dialog-kv">
                            <span className="gh-dialog-kv-label">
                                {t("publishSummaryScopeLabel")}
                            </span>
                            <span className="gh-dialog-kv-value">
                                {t("publishSummaryScopeValue", {
                                    channels: scopeChannels || t("scopeUnlimited"),
                                    platforms: scopePlatforms || t("scopeUnlimited"),
                                    packages: scopePackages || t("scopeUnlimited"),
                                })}
                            </span>
                        </div>
                        <div className="gh-dialog-kv">
                            <span className="gh-dialog-kv-label">
                                {t("publishSummaryScheduleLabel")}
                            </span>
                            <span className="gh-dialog-kv-value">
                                {startsAt || t("scheduleImmediate")} →{" "}
                                {endsAt || t("scheduleIndefinite")}
                            </span>
                        </div>
                    </div>
                    <Text
                        size="small"
                        style={{ color: "var(--fgColor-muted)" }}
                    >
                        {reviewedCount < supportedLocales.length
                            ? t("publishHintFallback")
                            : t("publishHintFull")}
                    </Text>
                </ConfirmDialog>
            ) : null}

            {archiveOpen ? (
                <ConfirmDialog
                    title={t("archiveDialogTitle")}
                    confirmLabel={t("archiveConfirmButton")}
                    pending={pending}
                    onCancel={() => {
                        if (!pending) {
                            setArchiveOpen(false);
                        }
                    }}
                    onConfirm={() => {
                        void transition("archive", detail.rowVersion);
                    }}
                >
                    {error && (
                        <Banner
                            variant="critical"
                            title={error}
                        />
                    )}
                    <Text>{t("archiveDialogDesc")}</Text>
                </ConfirmDialog>
            ) : null}

            {removeTranslation && (
                <ConfirmDialog
                    title={t("deleteTranslation", { code: activeLocale })}
                    confirmLabel={t("deleteTranslationButton")}
                    pending={pending}
                    width="medium"
                    onCancel={() => !pending && setRemoveTranslation(false)}
                    onConfirm={() => void deleteTranslation()}
                >
                    {t("deleteTranslationConfirm", { title: activeTranslation?.title ?? "" })}
                </ConfirmDialog>
            )}

            {deleteOpen ? (
                <ConfirmDialog
                    title={t("deleteDialogTitle")}
                    confirmLabel={tCommon("delete")}
                    pending={pending}
                    onCancel={() => {
                        if (!pending) {
                            setDeleteOpen(false);
                        }
                    }}
                    onConfirm={() => {
                        void deleteDraft();
                    }}
                >
                    {error && (
                        <Banner
                            variant="critical"
                            title={error}
                        />
                    )}
                    <Text>{t("deleteDialogDesc")}</Text>
                </ConfirmDialog>
            ) : null}
        </div>
    );
}
