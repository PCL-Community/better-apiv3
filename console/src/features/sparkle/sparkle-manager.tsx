import { CopyIcon, SyncIcon } from "@primer/octicons-react";
import { ActionList, ActionMenu, Button, IconButton, Label, Link } from "@primer/react";
import type { Column } from "@primer/react/experimental";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { useLocale, useTranslations } from "use-intl";

import { AdminDataTable } from "@/components/admin-data-table";
import { useFlash } from "@/components/flash";
import { FilterBar } from "@/components/filter-bar";
import ConsoleLink from "@/components/router-link";
import { useListFilters } from "@/components/use-list-filters";
import type { SparkleConfigDto } from "@/features/distribution/queries";
import type { ChannelDto, TargetDto } from "@/features/projects/queries";
import { localizeApiError } from "@/i18n/errors";
import { copyText } from "@/lib/clipboard";
import { formatDateTime } from "@/lib/format";

import { PublicationDialog } from "./publication-dialogs";
import { feedHistory, feedStates, feedStatus, type SparklePublicationDto } from "./queries";
import styles from "./sparkle.module.css";

export type Publication = SparklePublicationDto;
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
    config,
    canManage,
}: {
    organizationId: string;
    projectId: string;
    tab: "overview" | "publications";
    feedBase: string;
    channels: ChannelDto[];
    targets: TargetDto[];
    config: SparkleConfigDto | null;
    canManage: boolean;
}) {
    const t = useTranslations("Sparkle");
    const common = useTranslations("Common");
    const locale = useLocale();
    const { showFlash } = useFlash();
    const errors = useTranslations("ApiErrors");
    const { params, changeFilters } = useListFilters();
    const channelFilter = channels.find(({ id }) => id === params.get("channel"))?.id ?? "";
    const state = feedStates.find((s) => s === params.get("state")) ?? "";
    const [modal, setModal] = useState<Publication | null>(null);
    const channelMap = useMemo(() => new Map(channels.map((item) => [item.id, item])), [channels]);
    const targetMap = useMemo(() => new Map(targets.map((item) => [item.id, item])), [targets]);
    const projectPath = `/admin/organizations/${organizationId}/projects/${projectId}`;
    const path = `${projectPath}/sparkle`;
    const overview = tab === "overview";
    const channel = channelMap.get(channelFilter) ?? channels[0];
    const channelId = overview ? (channel?.id ?? "") : channelFilter;
    const historyHref = `${path}?tab=publications${channelId ? `&channel=${channelId}` : ""}`;
    const feedsTitle = t(config?.enabled ? "pointersHeading" : "previewHeading");
    const scope = { orgId: organizationId, projectId };
    const pointers = useQuery({
        ...feedStatus(scope, channelId),
        enabled: overview && !!channelId,
    });
    const history = useInfiniteQuery({
        ...feedHistory(scope, channelFilter, state),
        enabled: !overview,
    });
    const live = pointers.data?.current ?? [];
    const pending = pointers.data?.pending ?? [];
    const publications = history.data?.pages.flatMap((page) => page.items) ?? [];
    const firstPage = history.data?.pages[0];
    const remaining = (firstPage?.total ?? 0) - publications.length;
    const refreshing = overview ? pointers.isFetching : history.isRefetching;
    const needsTarget =
        live.length > 1
        && !live.some(({ targetId }) => targetId && targetMap.get(targetId)?.arch === "universal");

    async function refresh() {
        const result = overview ? await pointers.refetch() : await history.refetch();
        if (result.isError) {
            showFlash(localizeApiError(result.error, errors, common("retry")), "danger");
        }
    }

    async function loadMore() {
        const result = await history.fetchNextPage({ cancelRefetch: false });
        if (result.isError) {
            showFlash(localizeApiError(result.error, errors, common("retry")), "danger");
        }
    }

    const status = config
        ? config.enabled
            ? t("statusEnabled")
            : t("statusDisabled")
        : t("statusNotConfigured");

    function targetLabel(id: string | null) {
        const target = id && targetMap.get(id);
        return target ? `${target.arch} (${target.packageFormat})` : t("unknownTarget");
    }

    function versionLabel(row: Publication) {
        return row.version || (row.releaseId ?? t("kindPause"));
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
                    const target = row.targetId ? targetMap.get(row.targetId) : undefined;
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
                                    as={ConsoleLink}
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
    const channelField = {
        key: "channel",
        label: t("channelLabel"),
        options: channels.map(({ id, name }) => ({ value: id, label: name })),
    };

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
                                        as={ConsoleLink}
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
                                <div className={styles.feedChannel}>
                                    <span className={styles.feedChannelLabel}>
                                        {t("channelLabel")}
                                    </span>
                                    <ActionMenu>
                                        <ActionMenu.Button
                                            size="small"
                                            aria-label={t("channelLabel")}
                                            className={styles.channelButton}
                                        >
                                            <span className={styles.channelName}>
                                                {channel.name}
                                            </span>
                                            <span className={styles.channelSlug}>
                                                {channel.slug}
                                            </span>
                                        </ActionMenu.Button>
                                        <ActionMenu.Overlay align="start">
                                            <ActionList
                                                selectionVariant="single"
                                                style={{ minWidth: 220 }}
                                            >
                                                <ActionList.Group>
                                                    <ActionList.GroupHeading>
                                                        {t("channelLabel")}
                                                    </ActionList.GroupHeading>
                                                    {channels.map((item) => (
                                                        <ActionList.Item
                                                            key={item.id}
                                                            selected={item.id === channel.id}
                                                            onSelect={() =>
                                                                changeFilters({
                                                                    channel: item.id,
                                                                })
                                                            }
                                                        >
                                                            {item.name}
                                                            <ActionList.Description variant="inline">
                                                                {item.slug}
                                                            </ActionList.Description>
                                                        </ActionList.Item>
                                                    ))}
                                                </ActionList.Group>
                                            </ActionList>
                                        </ActionMenu.Overlay>
                                    </ActionMenu>
                                </div>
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
                                as={ConsoleLink}
                                href={historyHref}
                            >
                                {t("viewHistory")}
                            </Link>
                        </header>
                        {pending.length ? (
                            <AdminDataTable
                                ariaLabel={t("pending")}
                                data={pending}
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
                    <FilterBar
                        resetKey={params.toString()}
                        label={t("publicationsHeading")}
                        fields={[
                            channelField,
                            {
                                key: "state",
                                label: t("colState"),
                                options: Object.entries(states).map(([value, label]) => ({
                                    value,
                                    label: t(label),
                                })),
                            },
                        ]}
                        values={{ channel: channelId, state }}
                        onSearch={changeFilters}
                        action={<div className={styles.actions}>{refreshButton}</div>}
                    />
                    <AdminDataTable
                        ariaLabel={t("publicationsHeading")}
                        data={publications}
                        columns={publicationColumns(false)}
                        emptyTitle={firstPage?.hasAny ? t("noResults") : t("emptyPublications")}
                        emptyDescription={
                            firstPage?.hasAny
                                ? t("filterHint")
                                : config?.enabled
                                  ? t("publicationsDesc")
                                  : t("noConfig")
                        }
                    />
                </>
            )}
            {!overview && history.hasNextPage && (
                <Button
                    block
                    loading={history.isFetchingNextPage}
                    disabled={refreshing}
                    onClick={() => void loadMore()}
                >
                    {t("more", { count: Math.max(remaining, 1) })}
                </Button>
            )}
            {modal && (
                <PublicationDialog
                    projectId={projectId}
                    row={modal}
                    summary={summary(modal)}
                    onClose={() => setModal(null)}
                />
            )}
        </div>
    );
}
