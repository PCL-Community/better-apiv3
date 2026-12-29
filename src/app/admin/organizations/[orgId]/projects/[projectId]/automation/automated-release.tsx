"use client";

import { ConfirmDialog } from "@/components/admin/confirm-dialog";
import { CopyButton } from "@/components/admin/copy-button";
import { isKnownApiErrorCode } from "@/i18n/errors";
import { formatBytes, formatDateTime } from "@/lib/format";
import { githubUrl } from "@/lib/github-url";
import { renderMarkdown } from "@/lib/markdown";
import { splitReleaseNotes } from "@/lib/release-notes";
import type { listDistributionJobs } from "@/modules/automation/distribution";
import type { publicationFiles, publicationHistory } from "@/modules/automation/service";
import type { ProjectDto } from "@/modules/projects/schemas";
import type { listReleaseNotes } from "@/modules/publishing/service";
import {
    BookIcon,
    CheckCircleFillIcon,
    ChevronDownIcon,
    CircleIcon,
    ClockIcon,
    DotFillIcon,
    DownloadIcon,
    GitCommitIcon,
    HistoryIcon,
    MarkGithubIcon,
    PackageIcon,
    SkipIcon,
    TagIcon,
    WorkflowIcon,
    XCircleFillIcon,
} from "@primer/octicons-react";
import { Banner, Button, CounterLabel, Label, Link, Select } from "@primer/react";
import { useLocale, useTranslations } from "next-intl";
import { useState } from "react";
import type { PublicationAccess } from "./access";
import { PlanActions, usePlanLabel } from "./plan-actions";
import styles from "./release-detail.module.css";
import { type Plan, usePublication, useRefreshPlans } from "./use-publication";

function FailureMessage({ message }: { message: string }) {
    const t = useTranslations("ApiErrors");
    return isKnownApiErrorCode(message) ? t(message) : message;
}

type Jobs = Awaited<ReturnType<typeof listDistributionJobs>>;

function Progress({ plan, jobs }: { plan: Plan; jobs: Jobs }) {
    const t = useTranslations("ReleaseFlow");
    const r = useTranslations("Releases");
    const a = useTranslations("Automation");
    const followUp =
        plan.publishedAt && (plan.operation === "pause" || plan.operation === "renew")
            ? plan.operation
            : null;
    const keys = ["prepare", "build", "sign", "distribute", "activate", followUp] as const;
    const withdrawing =
        plan.current
        && plan.paused
        && jobs.some((j) => j.destination !== "mirrors" && !j.withdrawn);
    useRefreshPlans(withdrawing, false, false);
    const [expanded, setExpanded] = useState(plan.current && plan.paused);
    const failed = plan.state === "failed";
    const cancelled = plan.state === "cancelled";
    const destinations = [
        ...plan.destinations,
        ...(plan.sparkle ? ["sparkle"] : []),
        ...(plan.mirrors ? ["mirrors"] : []),
    ];
    const hasDistribution = plan.github || destinations.length > 0;
    const stage =
        plan.state === "published"
            ? keys.length
            : followUp
              ? 5
              : plan.activating
                ? 4
                : plan.signatureCount === 2
                  ? hasDistribution
                      ? 3
                      : 4
                  : plan.prepared
                    ? 2
                    : 1;
    const items = destinations.flatMap((name) => {
        const matches = jobs.filter((j) => j.destination === name);
        const label =
            name === "mirrors" ? t("mirrors") : name === "sparkle" ? "Sparkle" : name.toUpperCase();
        return matches.length
            ? matches.map((j) => ({
                  label: `${label}${j.arch ? ` (${j.arch})` : ""}`,
                  state: t(
                      j.withdrawn
                          ? "withdrawn"
                          : plan.current && plan.paused && j.destination !== "mirrors"
                            ? "withdrawing"
                            : j.state,
                  ),
                  error: j.error,
              }))
            : [{ label, state: t("pending"), error: null }];
    });
    if (plan.github) {
        items.unshift({
            label: "GitHub Release",
            state: t(plan.githubPublishedAt ? "active" : stage === 3 ? "preparing" : "pending"),
            error: null,
        });
    }
    return (
        <>
            {plan.state === "published" && (
                <button
                    type="button"
                    className={styles.completed}
                    aria-controls="release-steps"
                    aria-expanded={expanded}
                    onClick={() => setExpanded(!expanded)}
                >
                    <CheckCircleFillIcon
                        size={16}
                        fill="var(--fgColor-success)"
                    />
                    {plan.current && plan.paused
                        ? t(withdrawing ? "withdrawing" : "paused")
                        : items.length && items.every((item) => item.state === t("active"))
                          ? t("completeDestinations", { count: items.length })
                          : t("complete")}
                    <ChevronDownIcon size={16} />
                </button>
            )}
            <ol
                id="release-steps"
                className={styles.steps}
            >
                {keys.map((key, i) => {
                    if (!key || (key === "distribute" && !hasDistribution)) {
                        return null;
                    }
                    const done = i < stage;
                    const current = i === stage;
                    const skipped = !done && !current && (cancelled || failed);
                    const Icon = done
                        ? CheckCircleFillIcon
                        : current
                          ? failed
                              ? XCircleFillIcon
                              : cancelled
                                ? SkipIcon
                                : DotFillIcon
                          : CircleIcon;
                    const color = done
                        ? "success"
                        : !current || cancelled
                          ? "muted"
                          : failed
                            ? "danger"
                            : "attention";
                    const status = done
                        ? t("success")
                        : skipped
                          ? r("skippedStep")
                          : current
                            ? failed || cancelled
                                ? failed
                                    ? t("failed")
                                    : a("cancelled")
                                : key === "sign"
                                    || key === "renew"
                                    || key === "pause"
                                    || (key === "activate" && plan.activating)
                                  ? r("approvalCount", { count: plan.signatureCount })
                                  : plan.state === "queued"
                                    ? t("dispatch")
                                    : t("running")
                            : t("pending");
                    return (
                        <li
                            key={key}
                            className={styles.step}
                            data-skipped={skipped || undefined}
                            aria-current={current && !cancelled ? "step" : undefined}
                        >
                            <span className={styles.marker}>
                                <Icon
                                    size={16}
                                    fill={`var(--fgColor-${color})`}
                                />
                            </span>
                            <div className={styles.stepMain}>
                                <div className={styles.stepHeading}>
                                    <span>{key === "renew" ? r("signRenewal") : t(key)}</span>
                                    <span
                                        className={styles.stepStatus}
                                        style={{
                                            color: current ? `var(--fgColor-${color})` : undefined,
                                        }}
                                    >
                                        {status}
                                    </span>
                                </div>
                                {i === 1 && plan.runId != null && (!failed || plan.publishedAt) && (
                                    <RunLink plan={plan} />
                                )}
                                {i === 1 && plan.buildNumber > 1 && (
                                    <div className={styles.subtext}>
                                        {t("buildNumber", { n: plan.buildNumber })}
                                    </div>
                                )}
                                {i === 3
                                    && !skipped
                                    && items.map((item) => (
                                        <div
                                            key={item.label}
                                            className={styles.destination}
                                        >
                                            <div className={styles.stepHeading}>
                                                <span>{item.label}</span>
                                                <span className="gh-muted">{item.state}</span>
                                            </div>
                                            {item.error && (
                                                <div style={{ color: "var(--fgColor-danger)" }}>
                                                    <FailureMessage message={item.error} />
                                                </div>
                                            )}
                                        </div>
                                    ))}
                            </div>
                        </li>
                    );
                })}
            </ol>
        </>
    );
}

type History = Awaited<ReturnType<typeof publicationHistory>>;
type Files = Awaited<ReturnType<typeof publicationFiles>>;

export function ReleaseTitle({ plan }: { plan: Plan }) {
    const r = useTranslations("Releases");
    const t = useTranslations("ReleaseFlow");
    const label = usePlanLabel(plan);
    const Icon =
        plan.state === "cancelled"
            ? SkipIcon
            : plan.state === "published"
              ? CheckCircleFillIcon
              : plan.state === "failed"
                ? XCircleFillIcon
                : DotFillIcon;
    return (
        <span className={styles.title}>
            <span>{r("detailHeading", { version: plan.version })}</span>
            <span
                className={styles.status}
                data-state={plan.state}
                role="status"
            >
                <Icon size={16} />
                {label}
            </span>
            {plan.current && (
                <Label variant={plan.paused ? "attention" : "success"}>
                    {plan.paused ? t("paused") : r("live")}
                </Label>
            )}
        </span>
    );
}

export function ReleaseMetadata({ plan, project }: { plan: Plan; project: ProjectDto }) {
    const locale = useLocale();
    const t = useTranslations("ReleaseFlow");
    const r = useTranslations("Releases");
    const base = `/admin/organizations/${project.organizationId}/projects/${project.id}`;
    return (
        <span className={styles.meta}>
            <span>
                <TagIcon size={16} />
                <Link href={`${base}/channels/${plan.channelId}`}>{plan.channelName}</Link>
            </span>
            <span>
                {r("versionCodeLabel")} <code>#{plan.versionCode}</code>
            </span>
            {plan.commit && (
                <span>
                    <GitCommitIcon size={16} />
                    {plan.repository ? (
                        <Link
                            href={githubUrl(`${plan.repository}/commit/${plan.commit}`)}
                            target="_blank"
                            rel="noopener noreferrer"
                        >
                            <code>{plan.commit.slice(0, 12)}</code>
                        </Link>
                    ) : (
                        <code>{plan.commit.slice(0, 12)}</code>
                    )}
                </span>
            )}
            <span title={t("created")}>
                <ClockIcon size={16} />
                <time dateTime={plan.createdAt.toISOString()}>
                    {formatDateTime(plan.createdAt, locale)} UTC
                </time>
            </span>
        </span>
    );
}

function RunLink({ plan }: { plan: Plan }) {
    if (!plan.runId) {
        return null;
    }
    return (
        <Link
            className={styles.run}
            href={githubUrl(`${plan.repository}/actions/runs/${plan.runId}`)}
            target="_blank"
            rel="noopener noreferrer"
        >
            <MarkGithubIcon size={14} />
            GitHub Actions #{plan.runId}
        </Link>
    );
}

export function ReleaseActions({ plan, access }: { plan: Plan; access: PublicationAccess }) {
    const t = useTranslations("ReleaseFlow");
    const tools = usePublication(access);
    const config = access?.channels.find((item) => item.id === plan.channelId);
    const [confirm, setConfirm] = useState(false);
    const active = !["failed", "published", "cancelled"].includes(plan.state);
    useRefreshPlans(active, false, confirm || tools.pending);
    if (!access) {
        return null;
    }
    return (
        <span className={styles.actions}>
            <PlanActions
                plan={plan}
                channel={config}
                pending={tools.pending}
                onControl={tools.control}
            />
            {plan.current
                && !plan.paused
                && plan.state === "published"
                && config?.enabled
                && config.lastError !== "HEAD_EXPIRED"
                && !config.busy && (
                    <Button
                        variant="danger"
                        onClick={() => setConfirm(true)}
                    >
                        {t("pause")}
                    </Button>
                )}
            {confirm && (
                <ConfirmDialog
                    title={t("pause")}
                    confirmLabel={t("pause")}
                    pending={tools.pending}
                    onCancel={() => setConfirm(false)}
                    onConfirm={() => {
                        void tools.control(plan, "pause");
                        setConfirm(false);
                    }}
                >
                    {t("pauseBody")}
                </ConfirmDialog>
            )}
        </span>
    );
}

function Activity({ history, plan }: { history: History; plan: Plan }) {
    const t = useTranslations("ReleaseFlow");
    const a = useTranslations("Automation");
    const r = useTranslations("Releases");
    const locale = useLocale();
    if (!history.length) {
        return null;
    }
    return (
        <details className={styles.activity}>
            <summary>
                <HistoryIcon size={16} />
                {t("activity")}
                <ChevronDownIcon size={16} />
            </summary>
            <ol>
                {history.map((item) => (
                    <li key={item.id}>
                        <div className={styles.stepHeading}>
                            <strong>
                                {item.state === "failed" && item.operation === "pause"
                                    ? a("pauseFailed")
                                    : item.state === "failed" && item.operation === "renew"
                                      ? a("renewFailed")
                                      : a(item.state)}
                            </strong>
                            {item.runId && (
                                <Link
                                    href={githubUrl(
                                        `${plan.repository}/actions/runs/${item.runId}`,
                                    )}
                                >
                                    #{item.runId}
                                </Link>
                            )}
                        </div>
                        {item.state === "signing" && (
                            <div>
                                {item.operation === "renew"
                                    ? r("signRenewal")
                                    : item.operation === "pause"
                                      ? t("pause")
                                      : item.operation === "prepare"
                                        ? t("distribute")
                                        : t("activate")}{" "}
                                {r("approvalCount", { count: item.signatureCount })}
                            </div>
                        )}
                        <div className={styles.subtext}>
                            {t("buildNumber", { n: item.buildNumber })}{" "}
                            <time dateTime={item.recordedAt.toISOString()}>
                                {formatDateTime(item.recordedAt, locale)} UTC
                            </time>
                        </div>
                        {item.error && (
                            <div className={styles.error}>
                                <FailureMessage message={item.error} />
                            </div>
                        )}
                    </li>
                ))}
            </ol>
        </details>
    );
}

function Artifacts({ files, baseUrl }: { files: Files; baseUrl: string | null }) {
    const t = useTranslations("ReleaseFlow");
    return (
        <section className={styles.assets}>
            <h2>
                <PackageIcon size={16} />
                {t("files")} <CounterLabel>{files.length}</CounterLabel>
            </h2>
            <ul className="gh-box">
                {files.map((file) => (
                    <li
                        className={styles.file}
                        key={file.name}
                    >
                        <div>
                            {baseUrl ? (
                                <Link
                                    href={`${baseUrl}/${file.objectKey}`}
                                    download={file.name}
                                >
                                    <DownloadIcon /> {file.name}
                                </Link>
                            ) : (
                                file.name
                            )}
                            <div className={styles.digest}>
                                <span>{formatBytes(file.size)}</span>
                                <details className={styles.hash}>
                                    <summary>
                                        <code>
                                            sha256:{file.sha256.slice(0, 8)}…{file.sha256.slice(-8)}
                                        </code>
                                    </summary>
                                    <code>{file.sha256}</code>
                                </details>
                            </div>
                        </div>
                        <CopyButton
                            value={file.sha256}
                            label={t("copyHash")}
                        />
                    </li>
                ))}
            </ul>
        </section>
    );
}

function FollowUpRuns({ plan, access }: { plan: Plan; access: PublicationAccess }) {
    const t = useTranslations("Automation");
    const tools = usePublication(access);
    useRefreshPlans(!!plan.followUpAt, false, tools.pending);
    if (!access || !plan.followUps.length) {
        return null;
    }
    const retry =
        !plan.followUpAt
        && plan.current
        && !plan.paused
        && access.channels.some((c) => c.id === plan.channelId && c.enabled)
        && plan.followUps.some((task) => task.state === "failed");
    return (
        <section className="gh-section">
            <h2>
                <MarkGithubIcon size={16} /> {t("followUpTitle")}
            </h2>
            <div className="gh-box gh-box-list">
                {plan.followUps.map((task, i) => (
                    <div
                        key={i}
                        className="gh-box-row"
                    >
                        <div style={{ minWidth: 0, overflowWrap: "anywhere" }}>
                            {task.runId ? (
                                <Link
                                    href={githubUrl(
                                        `${plan.repository}/actions/runs/${task.runId}`,
                                    )}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                >
                                    {task.workflow} #{task.runId}
                                </Link>
                            ) : (
                                task.workflow
                            )}
                            {task.error && (
                                <div className={styles.error}>
                                    <FailureMessage message={task.error} />
                                </div>
                            )}
                        </div>
                        <Label
                            variant={
                                task.state === "failed"
                                    ? "danger"
                                    : task.state === "completed"
                                      ? "success"
                                      : "secondary"
                            }
                        >
                            {t(`followState.${task.state}`)}
                        </Label>
                    </div>
                ))}
            </div>
            {retry && (
                <Button
                    disabled={tools.pending}
                    onClick={() => void tools.control(plan, "retry-follow-ups")}
                >
                    {t("retryFollow")}
                </Button>
            )}
        </section>
    );
}

export function AutomatedRelease({
    plan,
    files,
    access,
    defaultLocale,
    notes,
    jobs,
    history,
    baseUrl,
}: {
    plan: Plan;
    files: Files;
    defaultLocale: string;
    access: PublicationAccess;
    notes: Awaited<ReturnType<typeof listReleaseNotes>>;
    jobs: Jobs;
    history: History;
    baseUrl: string | null;
}) {
    const t = useTranslations("ReleaseFlow");
    const r = useTranslations("Releases");
    const locale = useLocale();
    const [lang, setLang] = useState<string>(locale);
    const label = usePlanLabel(plan);
    const channel = access?.channels.find((item) => item.id === plan.channelId);
    const errors = useTranslations("ApiErrors");
    const canRetry = plan.retryable && channel?.enabled && !channel.busy;
    const retryBusy = plan.state === "failed" && plan.retryable && !!channel?.busy;
    useRefreshPlans(retryBusy, false, false);
    const settings =
        access
        && `/admin/organizations/${access.scope.orgId}/projects/${access.scope.projectId}/channels/${plan.channelId}?tab=settings`;
    const selected =
        notes.find((n) => n.locale === lang)
        ?? notes.find((n) => n.locale === defaultLocale)
        ?? notes[0];
    const { description, markdown } = splitReleaseNotes(selected?.notesMarkdown ?? "");
    return (
        <div className={styles.detail}>
            {plan.state === "failed" && access && (
                <Banner
                    variant="critical"
                    title={label}
                    description={
                        <span className={styles.failure}>
                            {plan.error && (
                                <span>
                                    <FailureMessage message={plan.error} />
                                </span>
                            )}
                            {retryBusy && <span>{t("retryBusy")}</span>}
                            {!plan.retryable && (
                                <span>
                                    {plan.publishedAt
                                        ? plan.operation === "pause" && plan.current && !plan.paused
                                            ? t("pauseUnchanged")
                                            : t("checkSigner")
                                        : r("retryUnavailable")}
                                </span>
                            )}
                            {plan.runId && !plan.publishedAt && <RunLink plan={plan} />}
                        </span>
                    }
                    primaryAction={
                        canRetry
                        || (!plan.publishedAt && !plan.activating && plan.signatureCount < 2) ? (
                            <ReleaseActions
                                plan={plan}
                                access={access}
                            />
                        ) : settings && !retryBusy ? (
                            <Link href={settings}>{t("reviewChannel")}</Link>
                        ) : undefined
                    }
                />
            )}
            {plan.error && plan.state !== "failed" && (
                <Banner
                    variant="warning"
                    title={isKnownApiErrorCode(plan.error) ? errors(plan.error) : plan.error}
                />
            )}
            <div className={styles.split}>
                <section className={styles.progress}>
                    <h2>
                        <WorkflowIcon size={16} />
                        {t("progress")}
                    </h2>
                    <Progress
                        plan={plan}
                        jobs={jobs}
                    />
                    <Activity
                        plan={plan}
                        history={history}
                    />
                    <FollowUpRuns
                        plan={plan}
                        access={access}
                    />
                </section>
                <div className={styles.content}>
                    <section className={styles.notes}>
                        <div className={styles.toolbar}>
                            <h2>
                                <BookIcon size={16} />
                                {description.trim() ? t("releaseText") : t("notes")}
                            </h2>
                            {notes.length > 1 && (
                                <Select
                                    aria-label={t("locale")}
                                    value={selected?.locale}
                                    onChange={(e) => setLang(e.target.value)}
                                >
                                    {notes.map((n) => (
                                        <Select.Option
                                            value={n.locale}
                                            key={n.locale}
                                        >
                                            {n.locale}
                                        </Select.Option>
                                    ))}
                                </Select>
                            )}
                        </div>
                        {selected && (description.trim() || markdown.trim()) ? (
                            <div
                                lang={selected.locale}
                                className={styles.body}
                            >
                                {description.trim() && (
                                    <div className={styles.description}>
                                        <strong className={styles.noteLabel}>
                                            {t("description")}
                                        </strong>
                                        <p>{description}</p>
                                    </div>
                                )}
                                {markdown.trim() && (
                                    <>
                                        {description.trim() && (
                                            <strong className={styles.noteLabel}>
                                                {t("notes")}
                                            </strong>
                                        )}
                                        <div
                                            className="markdown-body"
                                            dangerouslySetInnerHTML={{
                                                __html: renderMarkdown(markdown),
                                            }}
                                        />
                                    </>
                                )}
                            </div>
                        ) : (
                            <div className={`${styles.body} gh-muted`}>{t("emptyNotes")}</div>
                        )}
                    </section>
                    {files.length > 0 && (
                        <Artifacts
                            files={files}
                            baseUrl={baseUrl}
                        />
                    )}
                </div>
            </div>
        </div>
    );
}
