import { ConfirmDialog } from "@/components/admin/confirm-dialog";
import { useFlash } from "@/components/admin/flash";
import { SettingsNavigation } from "@/components/admin/settings-navigation";
import { localizeApiError } from "@/i18n/errors";
import { useQuery } from "@tanstack/react-query";
import { actionSignal, ApiClientError, post, confirmAction } from "@/lib/api";
import { githubUrl } from "@/lib/github-url";
import { renderMarkdown } from "@/lib/markdown";
import {
    composeReleaseNotes,
    hasReleaseNotes,
    releaseMarkdown,
    splitReleaseNotes,
} from "@/lib/release-notes";

import type { Draft } from "@/client/release-model";
import { releaseSettings, type draftsFor } from "@/client/releases";
import type { TargetDto } from "@/client/types";

import { GitBranchIcon, LinkExternalIcon, RepoIcon, SyncIcon } from "@primer/octicons-react";
import {
    Banner,
    Button,
    FormControl,
    Link,
    LinkButton,
    Select,
    Textarea,
    TextInput,
} from "@primer/react";
import { useTranslations } from "use-intl";
import { usePageQueries } from "@/client/queries";
import { useRouter, useRefresh } from "@/client/navigation";
import { useEffect, useState, useTransition } from "react";
import type { PublicationAccess } from "../../automation/access";
import { getDeviceKey, authorize } from "../../automation/device";
import type { Channel } from "../../automation/release-dialogs";
import { usePublication, usePublicationRefresh } from "../../automation/use-publication";
import styles from "../releases.module.css";
import { filterSuffix, type ReleaseFilters } from "./release-filters";

type Saved = Pick<
    Awaited<ReturnType<typeof draftsFor>>[number],
    "id" | "revision" | "channelId" | "version" | "translations" | "versionCode"
>;

export function PublishForm({
    access,
    channels,
    initialChannel,
    filters,
    targets,
    locales,
    defaultLocale,
    draft: initialDraft,
}: {
    access: NonNullable<PublicationAccess>;
    channels: Channel[];
    initialChannel: string | undefined;
    filters: ReleaseFilters;
    targets: TargetDto[];
    locales: string[];
    defaultLocale: string;
    draft?: Saved;
}) {
    const t = useTranslations("ReleaseFlow");
    const a = useTranslations("Automation");
    const common = useTranslations("Common");
    const errors = useTranslations("ApiErrors");
    const { showFlash } = useFlash();
    const router = useRouter();
    const queries = usePageQueries();
    const refreshData = useRefresh();
    const tools = usePublication(access);
    const { scope, deviceId } = access;
    const path = `/organizations/${scope.orgId}/projects/${scope.projectId}`;
    const project = `/admin${path}`;
    const listQuery = filterSuffix(filters);
    const list = `${project}/releases${listQuery}`;
    const api = `/control/projects/${scope.projectId}`;
    const available = channels.filter((c) => c.settings?.enabled && !c.settings.schedule);
    const [draft, setDraft] = useState(initialDraft);
    const [initialId] = useState(
        () =>
            draft?.channelId
            ?? channels.find((c) => c.channelId === initialChannel && !c.settings?.schedule)
                ?.channelId
            ?? available.find((c) => !c.busy)?.channelId
            ?? available[0]?.channelId
            ?? channels.find((c) => !c.settings?.schedule)?.channelId
            ?? "",
    );
    const [id, setId] = useState(initialId);
    const channel = channels.find((c) => c.channelId === id);
    const settings = channel?.settings;
    const enabled = !!settings?.enabled && !settings.schedule;
    const [version, setVersion] = useState(draft?.version ?? "");
    const [translations, setTranslations] = useState<Record<string, string>>(
        draft?.translations ?? {},
    );
    const [language, setLanguage] = useState(defaultLocale);
    const [preview, setPreview] = useState(false);
    const [confirm, setConfirm] = useState(false);
    const [device, setDevice] = useState<string | null>(null);
    const [refresh, setRefresh] = useState(0);
    const [submitting, setSubmitting] = useState<"publish" | "save" | "delete" | null>(null);
    const [navigating, startNavigation] = useTransition();
    const pending = !!submitting || navigating;
    const dirty =
        id !== (draft?.channelId ?? initialId)
        || version !== (draft?.version ?? "")
        || locales.some((l) => (translations[l] ?? "") !== (draft?.translations[l] ?? ""));
    const [error, setError] = useState("");
    const [conflict, setConflict] = useState(false);
    const [invalid, setInvalid] = useState(false);
    const source = useQuery({
        ...queries.options<{ commit: string }>(
            `${api}/release-ref`,
            id,
            channel?.revision ?? 0,
            refresh,
        ),
        enabled,
        staleTime: 0,
        gcTime: 0,
        refetchOnMount: "always",
    });
    const commit = source.isError ? "" : source.data?.commit;
    const authorized = !!device && settings?.approvalKeys.includes(device);
    const open = !!tools.dialog;
    const busy = !!channel?.busy;
    usePublicationRefresh({ active: busy, paused: pending || open, target: "release-settings" });
    useEffect(() => {
        if (open) {
            return;
        }
        let active = true;
        getDeviceKey(deviceId)
            .then((v) => {
                if (active) {
                    setDevice(v);
                }
            })
            .catch(() => {
                if (active) {
                    setDevice("");
                }
            });
        return () => {
            active = false;
        };
    }, [open, deviceId, refresh]);
    useEffect(() => {
        if (enabled && authorized) {
            return;
        }

        function refreshSettings() {
            if (!document.hidden) {
                void refreshData("release-settings");
                setRefresh((value) => value + 1);
            }
        }

        document.addEventListener("visibilitychange", refreshSettings);
        return () => document.removeEventListener("visibilitychange", refreshSettings);
    }, [enabled, authorized, refreshData]);

    const platforms = new Map<string, string[]>();
    for (const target of targets.filter((t) => settings?.targetIds.includes(t.id))) {
        const label = { windows: "Windows", linux: "Linux", macos: "macOS" }[target.platform];
        platforms.set(label, [
            ...(platforms.get(label) ?? []),
            target.arch === "arm64" ? "ARM64" : target.arch,
        ]);
    }
    const destinations = [
        t("direct"),
        settings?.github && "GitHub Releases",
        ...(settings?.repositories?.map((r) => r.toUpperCase()) ?? []),
        settings?.sparkle && "Sparkle",
        settings?.mirrors && t("mirrors"),
    ].filter(Boolean);
    const beta = settings?.versionRule === "beta";
    const valid = beta
        ? /^\d+\.\d+\.\d+-beta\.(0|[1-9]\d*)$/
        : settings?.versionRule === "semver"
          ? /^\d+\.\d+\.\d+$/
          : /^\d+\.\d+\.\d+(?:-[\w.-]+)?$/;
    const example = beta ? "2.15.2-beta.1" : "2.15.2";
    const canPublish = !conflict && enabled && authorized && !busy && !!commit;

    async function submit(action: "publish" | "save" | "delete") {
        if (pending || !channel) {
            return;
        }
        setError("");
        setSubmitting(action);
        try {
            const signal = actionSignal();
            if (action === "delete" && draft) {
                await post(`${api}/drafts`, {
                    kind: "delete",
                    id: draft.id,
                    revision: draft.revision,
                });

                signal.throwIfAborted();
                startNavigation(() => router.replace(list, { ignoreBlocker: true }));
                return;
            }

            const notes = Object.fromEntries(
                Object.entries(translations).filter(
                    ([lang, text]) => locales.includes(lang) && hasReleaseNotes(text),
                ),
            );
            const oversized = Object.keys(notes).find((lang) => notes[lang]!.length > 32768);
            if (oversized) {
                setLanguage(oversized);
                setError(t("notesTooLong", { locale: oversized }));
                return;
            }

            const hidden =
                draft && !conflict
                    ? Object.fromEntries(
                          Object.entries(draft.translations).filter(
                              ([lang]) => !locales.includes(lang),
                          ),
                      )
                    : {};
            const savedNotes = { ...hidden, ...notes };
            if (JSON.stringify(savedNotes).length > 80000) {
                setError(t("translationsTooLong"));
                return;
            }

            const input: Draft = {
                id: !conflict && draft ? draft.id : crypto.randomUUID(),
                revision: !conflict && draft ? draft.revision : 0,
                channelId: id,
                locales,
                version: version.trim(),
                versionCode: draft?.versionCode ?? null,
                translations: notes,
            };

            async function persist() {
                signal.throwIfAborted();
                const updated = await post<{ id: string; revision: number }>(`${api}/drafts`, {
                    kind: "save",
                    draft: input,
                });

                signal.throwIfAborted();
                await queries.invalidate(["plans"]);
                return { ...input, ...updated, translations: savedNotes };
            }

            if (action === "save") {
                const result = await persist();
                setConflict(false);
                setDraft(result);
                setVersion(result.version);
                setTranslations(result.translations);
                if (!draft || conflict) {
                    const query = filterSuffix(filters, { draft: result.id });
                    await router.replace(`${project}/releases/new${query}`, {
                        ignoreBlocker: true,
                    });
                }
                showFlash(t("saved"), "success");
                return;
            }

            if (!settings || !canPublish || !commit) {
                return;
            }

            if (
                !valid.test(version.trim())
                || (settings.versionRule !== "custom"
                    && version
                        .split("-")[0]!
                        .split(".")
                        .some((n) => String(Number(n)) !== n || Number(n) > 65534))
            ) {
                setInvalid(true);
                document.getElementById("release-version")?.focus();
                return;
            }

            const context = await releaseSettings(queries.fresh, scope.projectId);
            const config = context.channels.find((c) => c.id === id);

            if (!config || context.revision !== channel.projectRevision) {
                setError(a("mismatch"));
                return;
            }

            const saved = await persist();
            setDraft(saved);

            if (!draft) {
                const query = filterSuffix(filters, { draft: saved.id });
                await router.replace(`${project}/releases/new${query}`, {
                    scroll: false,
                    ignoreBlocker: true,
                });
            }

            const { body } = await post<{ body: string }>(
                `${api}/proposals`,
                {
                    draft: saved.id,
                    revision: saved.revision,
                },
                signal,
            );

            const approval = await authorize(
                body,
                scope,
                defaultLocale,
                deviceId,
                context,
                config,
                { ...input, revision: saved.revision },
                commit,
            );

            const result = await confirmAction<{ id: string }>(
                `${api}/plans`,
                { edit: approval },
                {
                    action: "publish",
                    labels: [channel.name, version.trim(), commit],
                    changes: [
                        { field: "repository", after: settings.repository },
                        { field: "branch", after: settings.ref },
                    ],
                },
                signal,
            );

            showFlash(a("queued"), "success");
            startNavigation(() =>
                router.replace(`${project}/releases/${result.id}${listQuery}`, {
                    ignoreBlocker: true,
                }),
            );
        } catch (e) {
            if (e instanceof ApiClientError && e.code === "DRAFT_STALE") {
                setConflict(true);
            }
            setError(localizeApiError(e, errors, a("failedAction")));
        } finally {
            setSubmitting(null);
            setConfirm(false);
        }
    }

    const configure = access.owner ? (
        <Link
            href={`${project}${channel ? `/channels/${id}?tab=settings` : "/channels"}`}
            target="_blank"
            rel="noopener noreferrer"
        >
            {t("configure")} <LinkExternalIcon aria-hidden="true" />
        </Link>
    ) : null;
    if (!draft && !channels.some((item) => !item.settings?.schedule)) {
        return (
            <Banner
                variant="info"
                title={t("enable")}
            >
                {configure ?? t("askOwner")}
            </Banner>
        );
    }
    const dormant = Object.keys(translations).filter((code) => !locales.includes(code));
    const translation = translations[language] ?? "";
    const { description, markdown: note } = splitReleaseNotes(translation);
    const previewMarkdown = preview ? releaseMarkdown(translation) : "";

    function editNotes(text: string, markdown: string) {
        setTranslations({
            ...translations,
            [language]: composeReleaseNotes(text, markdown),
        });
    }

    return (
        <form
            noValidate
            className={styles.compose}
            onSubmit={(e) => e.preventDefault()}
        >
            <SettingsNavigation
                dirty={dirty && !navigating}
                pending={pending}
            />
            {tools.dialog}
            {dormant.length > 0 && (
                <Banner
                    variant="warning"
                    title={t("dormantTitle", { codes: dormant.join(", ") })}
                >
                    {t("dormantNotes")}{" "}
                    <Link href={`${project}/settings/locales`}>{t("manageLocales")}</Link>
                </Banner>
            )}
            <section className={styles.section}>
                <div className={styles.fields}>
                    <FormControl
                        required
                        disabled={pending}
                    >
                        <FormControl.Label>{t("channel")}</FormControl.Label>
                        <Select
                            block
                            value={channel ? id : ""}
                            onChange={(e) => {
                                setId(e.target.value);
                                setInvalid(false);
                                setError("");
                            }}
                        >
                            {!channel && (
                                <Select.Option
                                    disabled
                                    value=""
                                >
                                    {a("channel")}
                                </Select.Option>
                            )}
                            {channels.map((c) => (
                                <Select.Option
                                    key={c.channelId}
                                    value={c.channelId}
                                    disabled={!!c.settings?.schedule}
                                >
                                    {c.name} ({c.channel})
                                </Select.Option>
                            ))}
                        </Select>
                    </FormControl>
                    <FormControl
                        id="release-version"
                        required
                        disabled={pending}
                    >
                        <FormControl.Label>{t("version")}</FormControl.Label>
                        <TextInput
                            name="version"
                            block
                            maxLength={64}
                            value={version}
                            placeholder={example}
                            onChange={(e) => {
                                setVersion(e.target.value);
                                setInvalid(false);
                            }}
                        />
                        {invalid && (
                            <FormControl.Validation variant="error">
                                {t("invalid", { example })}
                            </FormControl.Validation>
                        )}
                    </FormControl>
                </div>
                {enabled ? (
                    busy ? (
                        <Banner
                            variant="warning"
                            title={a("busy")}
                        />
                    ) : device !== null && !authorized ? (
                        <Banner
                            variant="warning"
                            title={a("unauthorized")}
                        >
                            <div className={styles.summary}>
                                <Button
                                    type="button"
                                    size="small"
                                    onClick={() => void tools.open("device")}
                                >
                                    {a("devices")}
                                </Button>
                                {configure}
                            </div>
                        </Banner>
                    ) : null
                ) : (
                    <Banner
                        variant="warning"
                        title={t(
                            channel
                                ? settings?.schedule
                                    ? "scheduled"
                                    : "disabled"
                                : id
                                  ? "missing"
                                  : "enable",
                        )}
                    >
                        <div className={styles.summary}>
                            {configure ?? t("askOwner")}
                            <Button
                                type="button"
                                size="small"
                                variant="invisible"
                                leadingVisual={SyncIcon}
                                onClick={() => refreshData("plans", "release-settings")}
                            >
                                {t("refreshSettings")}
                            </Button>
                        </div>
                    </Banner>
                )}
                {enabled && settings && (
                    <div className={styles.row}>
                        <div className={styles.summary}>
                            <RepoIcon />
                            <span>{settings.repository}</span>
                            <GitBranchIcon />
                            <code>{settings.ref}</code>
                            {commit ? (
                                <Link
                                    href={githubUrl(`${settings.repository}/commit/${commit}`)}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                >
                                    <code>{commit.slice(0, 12)}</code>
                                </Link>
                            ) : (
                                <span
                                    role="status"
                                    className="gh-muted"
                                >
                                    {t(commit === "" ? "noSource" : "load")}
                                </span>
                            )}
                        </div>
                        <Button
                            type="button"
                            variant="invisible"
                            leadingVisual={SyncIcon}
                            size="small"
                            disabled={pending || commit === undefined}
                            onClick={() => {
                                setRefresh((i) => i + 1);
                                setError("");
                            }}
                        >
                            {t("refresh")}
                        </Button>
                    </div>
                )}
            </section>
            <section className={styles.section}>
                <div className={styles.row}>
                    <h2 className={styles.title}>{t("releaseText")}</h2>
                    {locales.length > 1 && (
                        <Select
                            aria-label={t("locale")}
                            value={language}
                            onChange={(e) => setLanguage(e.target.value)}
                        >
                            {locales.map((l) => (
                                <Select.Option
                                    key={l}
                                    value={l}
                                >
                                    {l}
                                    {l === defaultLocale ? ` (${t("defaultLocale")})` : ""}
                                    {hasReleaseNotes(translations[l] ?? "") ? " ✓" : ""}
                                </Select.Option>
                            ))}
                        </Select>
                    )}
                </div>
                <FormControl disabled={pending}>
                    <FormControl.Label>{t("description")}</FormControl.Label>
                    <Textarea
                        block
                        resize="vertical"
                        name="description"
                        rows={3}
                        maxLength={32768}
                        value={description}
                        onChange={(e) => editNotes(e.target.value, note)}
                    />
                    <FormControl.Caption>{t("descriptionHint")}</FormControl.Caption>
                </FormControl>
                <FormControl
                    id="release-notes"
                    disabled={pending}
                >
                    <FormControl.Label as={preview ? "span" : "label"}>
                        {t("notes")}
                    </FormControl.Label>
                    <div className={styles.editor}>
                        <div className={styles.toolbar}>
                            <button
                                type="button"
                                aria-pressed={!preview}
                                onClick={() => setPreview(false)}
                            >
                                {t("write")}
                            </button>
                            <button
                                type="button"
                                aria-pressed={preview}
                                onClick={() => setPreview(true)}
                            >
                                {t("preview")}
                            </button>
                            <span className={styles.hint}>{t("markdown")}</span>
                        </div>
                        <div className={styles.body}>
                            {preview ? (
                                previewMarkdown.trim() ? (
                                    <>
                                        {!note.trim() && (
                                            <p className={styles.previewSource}>
                                                {t("previewFromDescription")}
                                            </p>
                                        )}
                                        <div
                                            className="markdown-body"
                                            dangerouslySetInnerHTML={{
                                                __html: renderMarkdown(previewMarkdown),
                                            }}
                                        />
                                    </>
                                ) : (
                                    <span className="gh-muted">{t("previewEmpty")}</span>
                                )
                            ) : (
                                <Textarea
                                    block
                                    resize="vertical"
                                    name="changes"
                                    id="release-notes"
                                    maxLength={32768}
                                    rows={10}
                                    disabled={pending}
                                    value={note}
                                    onChange={(e) => editNotes(description, e.target.value)}
                                />
                            )}
                        </div>
                    </div>
                </FormControl>
            </section>
            {enabled && (
                <section className={styles.section}>
                    <h2 className={styles.title}>{t("scope")}</h2>
                    <div className="gh-box">
                        <div className={`gh-box-row ${styles.summary}`}>
                            {[...platforms].map(([name, arches]) => (
                                <span key={name}>
                                    <strong>{name}</strong>{" "}
                                    <span className="gh-muted">{arches.join(", ")}</span>
                                </span>
                            ))}
                        </div>
                        <div className="gh-box-row gh-meta-strip">
                            {destinations.map((name) => (
                                <span key={String(name)}>{name}</span>
                            ))}
                        </div>
                    </div>
                </section>
            )}
            {error && (
                <Banner
                    variant="critical"
                    title={error}
                />
            )}
            <div className={styles.actions}>
                <LinkButton href={list}>{common("cancel")}</LinkButton>
                {draft && !conflict && (
                    <Button
                        type="button"
                        variant="danger"
                        disabled={pending}
                        onClick={() => setConfirm(true)}
                    >
                        {t("remove")}
                    </Button>
                )}
                <Button
                    type="button"
                    disabled={pending || !channel || !!settings?.schedule}
                    loading={submitting === "save"}
                    onClick={() => void submit("save")}
                >
                    {t(conflict ? "saveCopy" : "save")}
                </Button>
                <Button
                    type="button"
                    variant="primary"
                    className={styles.publish}
                    disabled={pending || !canPublish}
                    loading={submitting === "publish"}
                    onClick={() => void submit("publish")}
                >
                    {t("publish")}
                </Button>
            </div>
            {confirm && (
                <ConfirmDialog
                    title={t("remove")}
                    pending={pending}
                    onCancel={() => setConfirm(false)}
                    onConfirm={() => void submit("delete")}
                >
                    {t("removeBody")}
                </ConfirmDialog>
            )}
        </form>
    );
}
