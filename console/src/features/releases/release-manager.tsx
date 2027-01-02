import { PlusIcon } from "@primer/octicons-react";
import { Label, Link, LinkButton } from "@primer/react";
import type { Column } from "@primer/react/experimental";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useLocale, useTranslations } from "use-intl";

import { AdminDataTable } from "@/components/admin-data-table";
import { CursorPagination } from "@/components/cursor-pagination";
import { ListResults } from "@/components/list-results";
import { FilterBar } from "@/components/filter-bar";
import ConsoleLink from "@/components/router-link";
import { useListFilters } from "@/components/use-list-filters";
import type { ProjectScope } from "@/features/projects/queries";
import { formatDateTime } from "@/lib/format";

import { filterSuffix, releaseFilters, searchLimit, states, type ReleaseFilters } from "./filters";
import { releaseList, type ReleaseSummary as Row } from "./list";
import { PlanStatus } from "./plan-actions";
import styles from "./releases.module.css";

function releaseHref(path: string, row: Row, filters: ReleaseFilters) {
    return row.kind === "plan"
        ? `${path}/${row.id}${filterSuffix(filters)}`
        : `${path}/new${filterSuffix(filters, { draft: row.id })}`;
}

export function ReleaseManager({
    scope,
    filters,
    canManage,
}: {
    scope: ProjectScope;
    filters: ReleaseFilters;
    canManage: boolean;
}) {
    const { orgId: organizationId, projectId } = scope;
    const t = useTranslations("ReleaseFlow");
    const r = useTranslations("Releases");
    const a = useTranslations("Automation");
    const locale = useLocale();
    const path = `/admin/organizations/${organizationId}/projects/${projectId}/releases`;
    const { params, changeFilters, changing } = useListFilters();
    const selected = releaseFilters(Object.fromEntries(params));
    const result = useQuery({
        ...releaseList(scope, filters),
        placeholderData: keepPreviousData,
        refetchOnMount: true,
    });
    const { data } = result;
    const [channels, setChannels] = useState(data?.channels);

    if (data && data.channels !== channels) {
        setChannels(data.channels);
    }

    const change = (delta: Partial<ReleaseFilters>) => {
        changeFilters(delta.state === "all" ? { ...delta, state: "" } : delta);
    };

    const status = {
        all: r("stateAll"),
        draft: t("draft"),
        published: a("published"),
        cancelled: a("cancelled"),
        failed: a("failed"),
        processing: r("stateProcessing"),
    };
    const columns: Column<Row>[] = [
        {
            id: "version",
            header: t("version"),
            rowHeader: true,
            renderCell: (row) => (
                <div>
                    <Link
                        as={ConsoleLink}
                        href={releaseHref(path, row, filters)}
                    >
                        <strong>{row.version || t("untitled")}</strong>
                    </Link>
                    {"state" in row && row.commit && (
                        <div className={styles.caption}>
                            <code>{row.commit.slice(0, 12)}</code>
                        </div>
                    )}
                </div>
            ),
        },
        { id: "channel", header: t("channel"), renderCell: (row) => row.channelName },
        {
            id: "state",
            header: t("state"),
            renderCell: (row) =>
                "state" in row ? (
                    <div className={styles.summary}>
                        <PlanStatus plan={row} />
                        {row.current && (
                            <Label variant={row.paused ? "attention" : "success"}>
                                {row.paused ? t("paused") : r("live")}
                            </Label>
                        )}
                    </div>
                ) : (
                    <Label>{t("draft")}</Label>
                ),
        },
        {
            id: "files",
            header: t("files"),
            renderCell: (row) =>
                "state" in row ? t("artifactCount", { count: row.fileCount }) : "—",
        },
        {
            id: "date",
            header: t("created"),
            renderCell: (row) => (
                <span className="gh-muted">{formatDateTime(row.createdAt, locale)} UTC</span>
            ),
        },
    ];
    return (
        <div className={`gh-page-sections ${styles.list}`}>
            <FilterBar
                resetKey={params.toString()}
                label={t("search")}
                fields={[
                    { key: "q", label: t("search"), maxLength: searchLimit },
                    {
                        key: "channel",
                        label: t("channel"),
                        options:
                            channels?.map(({ id, name }) => ({ value: id, label: name })) ?? [],
                    },
                    {
                        key: "state",
                        label: t("state"),
                        options: states
                            .filter((value) => value !== "all")
                            .map((value) => ({ value, label: status[value] })),
                    },
                ]}
                textKey="q"
                values={{
                    q: selected.q,
                    channel: selected.channel,
                    state: selected.state === "all" ? "" : selected.state,
                }}
                onSearch={({ q, channel, state }) =>
                    change({ q, channel, state: releaseFilters({ state }).state })
                }
                action={
                    canManage && (
                        <LinkButton
                            as={ConsoleLink}
                            leadingVisual={PlusIcon}
                            variant="primary"
                            href={`${path}/new${filterSuffix(selected, "new")}`}
                        >
                            {t("new")}
                        </LinkButton>
                    )
                }
            />
            <ListResults
                busy={changing || result.isPlaceholderData || result.isPending}
                error={result.error}
                retry={() => void result.refetch()}
            >
                {data && (
                    <>
                        <AdminDataTable
                            data={data.items}
                            columns={columns}
                            ariaLabel={r("title")}
                            emptyTitle={data.hasAny ? t("emptyFiltered") : t("empty")}
                            emptyDescription={data.hasAny ? undefined : t("emptyDesc")}
                        />
                        <CursorPagination
                            pending={changing || result.isPlaceholderData}
                            page={data}
                            href={(cursor) => path + filterSuffix({ ...filters, cursor })}
                        />
                    </>
                )}
            </ListResults>
        </div>
    );
}
