"use client";

import { AdminDataTable } from "@/components/admin/admin-data-table";
import { useFlash } from "@/components/admin/flash";
import { ListToolbar } from "@/components/admin/list-toolbar";
import { useListFilters } from "@/components/admin/use-list-filters";
import { copyText } from "@/lib/clipboard";
import { formatDateTime } from "@/lib/format";
import type { ChannelDto, TargetDto } from "@/modules/projects/schemas";
import type { ReleaseDto } from "@/modules/releases/schemas";
import type { SparkleConfigDto, SparklePublicationDto } from "@/modules/sparkle/schemas";
import { CopyIcon, SyncIcon } from "@primer/octicons-react";
import { Button, IconButton, Label, Link, Select } from "@primer/react";
import type { Column } from "@primer/react/experimental";
import { useLocale, useTranslations } from "next-intl";
import NextLink from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState, useTransition } from "react";

import { PublicationDialog } from "./publication-dialogs";
import styles from "./sparkle.module.css";

export type Publication = SparklePublicationDto & {
    pointerUpdatedAt: string | null;
    expired: boolean;
};
export type ReleaseVersion = Pick<ReleaseDto, "id" | "version" | "versionCode">;
const states = {
    awaiting_signature: "stateAwaitingSignature",
    verified: "stateVerified",
    rejected: "stateRejected",
    superseded: "stateSuperseded",
    draft: "stateDraft",
} as const;
const kinds = { release: "kindRelease", pause: "kindPause", renewal: "kindRenewal" } as const;

function publicationStateVariant(
    state: SparklePublicationDto["state"],
): "success" | "attention" | "danger" | "secondary" {
    if (state === "verified") {
        return "success";
    }
    if (state === "awaiting_signature") {
        return "attention";
    }
    if (state === "rejected") {
        return "danger";
    }
    return "secondary";
}

export function SparkleManager({
    organizationId,
    projectId,
    tab,
    feedBase,
    channels,
    targets,
    releases,
    config,
    publications,
    canManage,
}: {
    organizationId: string;
    projectId: string;
    tab: "overview" | "publications";
    feedBase: string;
    channels: ChannelDto[];
    targets: TargetDto[];
    releases: ReleaseVersion[];
    config: SparkleConfigDto | null;
    publications: Publication[];
    canManage: boolean;
}) {
    const t = useTranslations("Sparkle");
    const common = useTranslations("Common");
    const locale = useLocale();
    const { showFlash } = useFlash();
    const router = useRouter();
    const [refreshing, startTransition] = useTransition();
    const refresh = () => startTransition(() => router.refresh());
    const { params, changeFilters } = useListFilters();
    const channelFilter = channels.find(({ id }) => id === params.get("channel"))?.id ?? "";
    const state = params.get("state") ?? "";
    const [modal, setModal] = useState<Publication | null>(null);
    const [limit, setLimit] = useState(30);
    const channelMap = useMemo(() => new Map(channels.map((item) => [item.id, item])), [channels]);
    const targetMap = useMemo(() => new Map(targets.map((item) => [item.id, item])), [targets]);
    const releaseMap = useMemo(() => new Map(releases.map((item) => [item.id, item])), [releases]);
    const active = useMemo(
        () =>
            publications.filter(
                (row) => row.pointerUpdatedAt && !row.expired && row.state === "verified",
            ),
        [publications],
    );
    const projectPath = `/admin/organizations/${organizationId}/projects/${projectId}`;
    const path = `${projectPath}/sparkle`;
    const overview = tab === "overview";
    const channel = channelMap.get(channelFilter) ?? channels[0];
    const channelId = overview ? (channel?.id ?? "") : channelFilter;
    const historyHref = `${path}?tab=publications${channelId ? `&channel=${channelId}` : ""}`;
    const feedsTitle = t(config?.enabled ? "pointersHeading" : "previewHeading");
    const live = active.filter((row) => row.channelId === channelId);
    const needsTarget =
        live.length > 1
        && !live.some(({ targetId }) => targetMap.get(targetId)?.arch === "universal");
    const pending = useMemo(
        () =>
            publications.filter(
                (row) =>
                    row.channelId === channelId
                    && !row.pointerUpdatedAt
                    && !row.publishedAt
                    && !row.expired
                    && (row.state === "awaiting_signature"
                        || row.state === "verified"
                        || row.state === "draft"),
            ),
        [publications, channelId],
    );
    const filteredPublications = useMemo(
        () =>
            publications.filter(
                (row) =>
                    (!channelFilter || row.channelId === channelFilter)
                    && (!state || state === row.state),
            ),
        [publications, channelFilter, state],
    );
    const count = filteredPublications.length;
    const status = config
        ? config.enabled
            ? t("statusEnabled")
            : t("statusDisabled")
        : t("statusNotConfigured");

    function targetLabel(id: string) {
        const target = targetMap.get(id);
        return target ? `${target.arch} (${target.packageFormat})` : t("unknownTarget");
    }

    function versionLabel(row: Publication) {
        return row.releaseId
            ? (releaseMap.get(row.releaseId)?.version ?? row.releaseId)
            : t("kindPause");
    }

    function summary(row: Publication) {
        return [
            versionLabel(row),
            channelMap.get(row.channelId)?.name,
            targetLabel(row.targetId),
            `#${row.publicationSequence}`,
        ]
            .filter(Boolean)
            .join(", ");
    }

    function feedUrl(slug: string) {
        return `${feedBase}/${slug}/appcast.xml`;
    }

    async function copyUrl(url: string) {
        if (await copyText(url)) {
            showFlash(t("urlCopiedFlash"), "success");
        } else {
            showFlash(common("copyFailed"), "danger");
        }
    }

    function publicationColumns(feeds: boolean): Column<Publication>[] {
        return [
            {
                id: "version",
                rowHeader: true,
                header: t("colPublication"),
                renderCell: (row) => (
                    <div className={styles.cell}>
                        <button
                            type="button"
                            className={styles.detailLink}
                            onClick={() => setModal(row)}
                        >
                            {versionLabel(row)}
                        </button>
                        <span className={styles.muted}>
                            {t(kinds[row.kind])} #{row.publicationSequence}
                        </span>
                    </div>
                ),
            },
            {
                id: "channel",
                header: t("channelLabel"),
                renderCell: (row) => (
                    <div className={styles.cell}>
                        {channelMap.get(row.channelId)?.name ?? row.channelId}
                        <span className={styles.muted}>{targetLabel(row.targetId)}</span>
                    </div>
                ),
            },
            {
                id: "state",
                header: t(feeds ? "colUpdatedAt" : "colState"),
                renderCell: (row) =>
                    feeds ? (
                        <span className={styles.muted}>
                            {formatDateTime(row.pointerUpdatedAt, locale)}
                        </span>
                    ) : (
                        <div className={styles.inline}>
                            <Label variant={publicationStateVariant(row.state)}>
                                {t(states[row.state])}
                            </Label>
                            {row.pointerUpdatedAt && config?.enabled && (
                                <Label variant="accent">{t("currentPointer")}</Label>
                            )}
                        </div>
                    ),
            },
            {
                id: "expiresAt",
                header: t("colExpiresAt"),
                renderCell: (row) => (
                    <div className={styles.cell}>
                        <span className={styles.muted}>
                            {formatDateTime(row.expiresAt, locale)}
                        </span>
                        {row.expired && (
                            <span>
                                <Label variant="danger">{t("expired")}</Label>
                            </span>
                        )}
                    </div>
                ),
            },
            {
                id: "actions",
                header: "",
                renderCell: (row) => {
                    const target = targetMap.get(row.targetId);
                    const slug = channelMap.get(row.channelId)?.slug;
                    const url =
                        feeds
                        && slug
                        && target
                        && `${feedUrl(slug)}?${new URLSearchParams({
                            arch: target.arch,
                            package_format: target.packageFormat,
                        })}`;
                    return (
                        <div className={styles.actions}>
                            {url && (
                                <Button
                                    size="small"
                                    leadingVisual={CopyIcon}
                                    onClick={() => copyUrl(url)}
                                >
                                    {t("copyFeed")}
                                </Button>
                            )}
                            {row.releaseId && !feeds && (
                                <Link
                                    as={NextLink}
                                    href={`${projectPath}/releases/${row.releaseId}`}
                                >
                                    {t("releaseLabel")}
                                </Link>
                            )}
                        </div>
                    );
                },
            },
        ];
    }

    const refreshButton = (
        <IconButton
            variant="invisible"
            icon={SyncIcon}
            aria-label={t("refresh")}
            disabled={refreshing}
            onClick={refresh}
        />
    );
    const selectChannel = (
        <Select
            aria-label={t("channelLabel")}
            className={styles.select}
            value={channelId}
            disabled={!channels.length}
            onChange={(event) => {
                changeFilters({ channel: event.target.value });
                setLimit(30);
            }}
        >
            {!overview && <Select.Option value="">{t("allChannels")}</Select.Option>}
            {channels.map(({ id, name }) => (
                <Select.Option
                    key={id}
                    value={id}
                >
                    {name}
                </Select.Option>
            ))}
        </Select>
    );

    return (
        <div className={styles.stack}>
            {overview ? (
                <div className="gh-page-sections">
                    <section className="gh-section">
                        <header className="gh-section-header">
                            <div className={styles.inline}>
                                <h2 className="gh-section-title">{feedsTitle}</h2>
                                <Label variant={config?.enabled ? "success" : "secondary"}>
                                    {status}
                                </Label>
                                {config && (
                                    <span className={styles.muted}>{config.bundleIdentifier}</span>
                                )}
                            </div>
                            <div className={styles.actions}>
                                {refreshButton}
                                {canManage && !config?.enabled && (
                                    <Button
                                        as={NextLink}
                                        variant="primary"
                                        href={`${path}?tab=settings`}
                                    >
                                        {t("configure")}
                                    </Button>
                                )}
                            </div>
                        </header>
                        {channel && (
                            <div className={styles.feedBar}>
                                {selectChannel}
                                {needsTarget ? (
                                    <span className={styles.muted}>{t("needsTarget")}</span>
                                ) : (
                                    <div className={styles.address}>
                                        <code className={styles.url}>{feedUrl(channel.slug)}</code>
                                        <IconButton
                                            aria-label={t("copyUrlAriaLabel")}
                                            icon={CopyIcon}
                                            variant="invisible"
                                            onClick={() => copyUrl(feedUrl(channel.slug))}
                                        />
                                    </div>
                                )}
                            </div>
                        )}
                        <AdminDataTable
                            ariaLabel={feedsTitle}
                            data={live}
                            columns={publicationColumns(true)}
                            emptyTitle={t(config?.enabled ? "emptyPointers" : "inactive")}
                            emptyDescription={
                                config?.enabled
                                    ? channels.length
                                        ? targets.length
                                            ? t("pointersDesc")
                                            : t("noTarget")
                                        : t("noChannel")
                                    : t("noConfig")
                            }
                        />
                    </section>
                    <section className="gh-section">
                        <header className="gh-section-header">
                            <h2 className="gh-section-title">{t("pending")}</h2>
                            <Link
                                as={NextLink}
                                href={historyHref}
                            >
                                {t("viewHistory")}
                            </Link>
                        </header>
                        {pending.length ? (
                            <AdminDataTable
                                ariaLabel={t("pending")}
                                data={pending.slice(0, 5)}
                                columns={publicationColumns(false)}
                                emptyTitle={t("nothingPending")}
                            />
                        ) : (
                            <span className={styles.description}>{t("nothingPending")}</span>
                        )}
                    </section>
                </div>
            ) : (
                <>
                    <ListToolbar
                        filters={
                            <>
                                {selectChannel}
                                <Select
                                    aria-label={t("colState")}
                                    value={state}
                                    onChange={(event) => {
                                        changeFilters({ state: event.target.value });
                                        setLimit(30);
                                    }}
                                >
                                    <Select.Option value="">{t("allStates")}</Select.Option>
                                    {Object.entries(states).map(([id, label]) => (
                                        <Select.Option
                                            key={id}
                                            value={id}
                                        >
                                            {t(label)}
                                        </Select.Option>
                                    ))}
                                </Select>
                            </>
                        }
                        action={<div className={styles.actions}>{refreshButton}</div>}
                    />
                    <AdminDataTable
                        ariaLabel={t("publicationsHeading")}
                        data={filteredPublications.slice(0, limit)}
                        columns={publicationColumns(false)}
                        emptyTitle={publications.length ? t("noResults") : t("emptyPublications")}
                        emptyDescription={
                            publications.length
                                ? t("filterHint")
                                : config?.enabled
                                  ? t("publicationsDesc")
                                  : t("noConfig")
                        }
                    />
                </>
            )}
            {!overview && count > limit && (
                <Button
                    block
                    onClick={() => setLimit(limit + 30)}
                >
                    {t("more", { count: count - limit })}
                </Button>
            )}
            {modal && (
                <PublicationDialog
                    projectPath={projectPath}
                    row={modal}
                    summary={summary(modal)}
                    onClose={() => setModal(null)}
                />
            )}
        </div>
    );
}
