import { SearchIcon } from "@primer/octicons-react";
import { Banner, Label, TextInput } from "@primer/react";
import type { Column } from "@primer/react/experimental";
import { useQuery } from "@tanstack/react-query";
import { useLocale, useTranslations } from "use-intl";

import { AdminDataTable } from "@/components/admin-data-table";
import { CursorPagination } from "@/components/cursor-pagination";
import { ListToolbar } from "@/components/list-toolbar";
import { useListSearch } from "@/components/use-list-search";
import type { ChannelDto, ProjectScope } from "@/features/projects/queries";
import { formatDateTime } from "@/lib/format";

import { repositoryPackages, type RepoPackageDto } from "./queries";
import styles from "./repositories.module.css";
import {
    ChannelFilter,
    RefreshButton,
    useRepositoryResult,
    type RepositoryNavigation,
} from "./repository-ui";

function version(pkg: RepoPackageDto) {
    return pkg.packageVersion || "—";
}

function PackageName({ pkg }: { pkg: RepoPackageDto }) {
    const t = useTranslations("Repositories");
    return (
        <div className={styles.pair}>
            <span>{pkg.packageName ?? t("packageNameUnknown")}</span>
            <span className={styles.muted}>{pkg.fileName}</span>
        </div>
    );
}

function formatBytes(bytes: number) {
    if (bytes >= 1024 ** 3) {
        return `${(bytes / 1024 ** 3).toFixed(2)} GiB`;
    }
    return bytes >= 1024 ** 2
        ? `${(bytes / 1024 ** 2).toFixed(1)} MiB`
        : `${Math.ceil(bytes / 1024)} KiB`;
}

const states = {
    verified: ["success", "packageStateVerified"],
    verifying: ["attention", "packageStateVerifying"],
    rejected: ["danger", "packageStateRejected"],
    retired: ["secondary", "packageStateRetired"],
} as const;

export function RepositoryPackages({
    scope,
    channels,
    nav,
}: {
    scope: ProjectScope;
    channels: ChannelDto[];
    nav: RepositoryNavigation;
}) {
    const t = useTranslations("Repositories");
    const locale = useLocale();
    const common = useTranslations("Common");
    const { channel, format } = nav;
    const query = nav.params.get("q") ?? "";
    const search = useListSearch(query, (value) => nav.update({ q: value }));
    const result = useQuery(
        repositoryPackages(scope, channel?.id, {
            format,
            q: query,
            cursor: nav.params.get("cursor") ?? undefined,
        }),
    );
    const { items: rows, error, loading, refresh } = useRepositoryResult(result);
    const addedAt = new Map(rows.map((row) => [row.id, row.addedAt]));
    const columns: Column<RepoPackageDto>[] = [
        {
            id: "name",
            rowHeader: true,
            header: t("colPackage"),
            width: "growCollapse",
            renderCell: (pkg) => <PackageName pkg={pkg} />,
        },
        {
            id: "format",
            header: t("colFormat"),
            width: "auto",
            renderCell: (pkg) => (
                <div className={styles.pair}>
                    <span>{pkg.format.toUpperCase()}</span>
                    <span className={styles.muted}>{pkg.repoArch}</span>
                </div>
            ),
        },
        {
            id: "version",
            header: t("colVersion"),
            width: "growCollapse",
            renderCell: (pkg) => <span className={styles.pair}>{version(pkg)}</span>,
        },
        {
            id: "state",
            header: t("colState"),
            width: "auto",
            renderCell: (pkg) => (
                <div className={styles.pair}>
                    <span>
                        <Label variant={states[pkg.state][0]}>{t(states[pkg.state][1])}</Label>
                    </span>
                </div>
            ),
        },
        {
            id: "size",
            header: t("colSize"),
            width: "auto",
            renderCell: (pkg) => formatBytes(pkg.verifiedSize ?? pkg.size),
        },
        {
            id: "registered",
            header: t(channel ? "addedAt" : "colCreatedAt"),
            renderCell: (pkg) => (
                <div className={styles.pair}>
                    <span>{formatDateTime(addedAt.get(pkg.id) ?? pkg.createdAt, locale)}</span>
                    {pkg.deleteAfterAt && (
                        <span className={styles.muted}>
                            {t("colDeleteAfter")} {formatDateTime(pkg.deleteAfterAt, locale)}
                        </span>
                    )}
                </div>
            ),
        },
    ];
    const filtered = !!query.trim();
    const emptyTitle = filtered
        ? "packagesEmptyFilteredTitle"
        : channel
          ? "emptyChannelPackages"
          : "packagesEmptyTitle";
    const emptyDesc = filtered
        ? "packagesEmptyFilteredDesc"
        : channel
          ? "channelBarHint"
          : "packagesEmptyDesc";

    return (
        <section
            className="gh-section"
            aria-labelledby="repo-packages-heading"
        >
            <div className="gh-section-header">
                <h2
                    className="gh-section-title"
                    id="repo-packages-heading"
                >
                    {channel ? t("channelPackagesHeading") : t("packagesHeading")}
                </h2>
                <div className={styles.actions}>
                    <RefreshButton
                        refresh={refresh}
                        loading={loading}
                    />
                </div>
            </div>
            <ListToolbar
                filters={
                    <>
                        <ChannelFilter
                            allowAll
                            allLabel={t("allPackages")}
                            channels={channels}
                            selected={channel?.id ?? ""}
                            onSelect={(id) => nav.update({ channel: id })}
                        />
                        <TextInput
                            className="filter-bar-search"
                            type="search"
                            leadingVisual={SearchIcon}
                            {...search}
                            maxLength={1024}
                            placeholder={t("search")}
                            aria-label={t("search")}
                        />
                    </>
                }
                action={
                    <span className={styles.muted}>
                        {t("countedPackages", { count: result.data?.total ?? 0 })}
                    </span>
                }
            />
            {error ? (
                <Banner
                    variant="critical"
                    title={error}
                />
            ) : (
                <AdminDataTable
                    ariaLabel={t(channel ? "channelPackagesHeading" : "packagesHeading")}
                    columns={columns}
                    data={rows}
                    emptyTitle={loading ? common("loading") : t(emptyTitle)}
                    emptyDescription={loading ? undefined : t(emptyDesc)}
                />
            )}
            {result.data && !error && (
                <CursorPagination
                    page={result.data}
                    href={(cursor) => nav.href("packages", { cursor })}
                />
            )}
        </section>
    );
}
