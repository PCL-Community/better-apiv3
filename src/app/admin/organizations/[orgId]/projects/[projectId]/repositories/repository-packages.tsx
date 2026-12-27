import { AdminDataTable } from "@/components/admin/admin-data-table";
import { ListToolbar } from "@/components/admin/list-toolbar";
import { formatDateTime } from "@/lib/format";
import type { ChannelDto } from "@/modules/projects/schemas";
import type { ChannelRepoMembershipDto, RepoPackageDto } from "@/modules/repositories/schemas";
import { SearchIcon } from "@primer/octicons-react";
import { Banner, Label, TextInput } from "@primer/react";
import type { Column } from "@primer/react/experimental";
import { useLocale, useTranslations } from "next-intl";
import { useState } from "react";
import styles from "./repositories.module.css";
import {
    ChannelFilter,
    RefreshButton,
    type RepositoryNavigation,
    useRepositoryList,
} from "./repository-ui";

function version(pkg: RepoPackageDto) {
    const release = [pkg.packageVersion, pkg.releaseTag].filter(Boolean).join("-");
    return [pkg.epoch, release].filter(Boolean).join(":") || "—";
}

function packageLabel(pkg: RepoPackageDto) {
    return [pkg.packageName ?? pkg.fileName, version(pkg), pkg.repoArch].join(" · ");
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
        return `${(
            bytes / 1024 ** 3
        ).toFixed(2)} GiB`;
    }
    return bytes >= 1024 ** 2
        ? `${(
            bytes / 1024 ** 2
        ).toFixed(1)} MiB`
        : `${Math.ceil(bytes / 1024)} KiB`;
}

const states = {
    verified: ["success", "packageStateVerified"],
    verifying: ["attention", "packageStateVerifying"],
    rejected: ["danger", "packageStateRejected"],
    retired: ["secondary", "packageStateRetired"],
} as const;

export function RepositoryPackages(
    { base, channels, nav }: {
        base: string;
        channels: ChannelDto[];
        nav: RepositoryNavigation;
    },
) {
    const t = useTranslations("Repositories");
    const locale = useLocale();
    const common = useTranslations("Common");
    const { channel, format } = nav;
    const packages = useRepositoryList<RepoPackageDto>(!channel
        ? `${base}/packages`
        : "");
    const members = useRepositoryList<ChannelRepoMembershipDto>(channel
        ? `${base}/channels/${channel.id}/packages`
        : "");
    const { loading, error, refresh } = channel
        ? members
        : packages;
    const items = channel
        ? members.items.map(row => row.package)
        : packages.items;
    const addedAt = new Map(members.items.map(row => [row.repoPackageId, row.addedAt]));
    const [query, setQuery] = useState(nav.params.get("q") ?? "");
    const keyword = query.trim().toLowerCase();
    const rows = items.filter(pkg => (
                                         !format || pkg.format === format
                                     )
                                     && (
                                         !keyword
                                         || `${packageLabel(pkg)} ${pkg.fileName}`.toLowerCase()
                                             .includes(keyword)
                                     ));
    const columns: Column<RepoPackageDto>[] = [
        {
            id: "name", rowHeader: true, header: t("colPackage"), width: "growCollapse",
            renderCell: pkg => <PackageName pkg={pkg}/>,
        },
        {
            id: "format", header: t("colFormat"), width: "auto",
            renderCell: pkg => (
                <div className={styles.pair}>
                    <span>{pkg.format.toUpperCase()}</span>
                    <span className={styles.muted}>{pkg.repoArch}</span>
                </div>
            ),
        },
        {
            id: "version", header: t("colVersion"), width: "growCollapse",
            renderCell: pkg => <span className={styles.pair}>{version(pkg)}</span>,
        },
        {
            id: "state", header: t("colState"), width: "auto",
            renderCell: pkg => (
                <div className={styles.pair}>
                    <span><Label
                        variant={states[pkg.state][0]}>{t(states[pkg.state][1])}</Label></span>
                    {pkg.errorCode && <span className={styles.muted}>{pkg.errorCode}</span>}
                </div>
            ),
        },
        {
            id: "size", header: t("colSize"), width: "auto",
            renderCell: pkg => formatBytes(pkg.verifiedSize ?? pkg.size),
        },
        {
            id: "registered",
            header: t(channel
                ? "addedAt"
                : "colCreatedAt"),
            renderCell: pkg => (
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
    const filtered = !!keyword;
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
        <section className="gh-section" aria-labelledby="repo-packages-heading">
            <div className="gh-section-header">
                <h2 className="gh-section-title" id="repo-packages-heading">
                    {channel
                        ? t("channelPackagesHeading")
                        : t("packagesHeading")}
                </h2>
                <div className={styles.actions}>
                    <RefreshButton refresh={refresh} loading={loading}/>
                </div>
            </div>
            <ListToolbar filters={
                             <>
                                 <ChannelFilter allowAll allLabel={t("allPackages")}
                                                channels={channels} selected={channel?.id ?? ""}
                                                onSelect={id => nav.update({ channel: id })}/>
                                 <TextInput className="filter-bar-search" type="search"
                                            leadingVisual={SearchIcon}
                                            value={query} onChange={e => {
                                     setQuery(e.target.value);
                                     nav.update({ q: e.target.value });
                                 }}
                                            placeholder={t("search")} aria-label={t("search")}/>
                             </>
                         } action={<span className={styles.muted}>{t(
                "countedPackages",
                { count: rows.length },
            )}</span>}/>
            {error
                ? <Banner variant="critical" title={error}/>
                : (
                    <AdminDataTable
                        ariaLabel={t(channel
                            ? "channelPackagesHeading"
                            : "packagesHeading")}
                        columns={columns}
                        data={rows}
                        emptyTitle={loading
                            ? common("loading")
                            : t(emptyTitle)}
                        emptyDescription={loading
                            ? undefined
                            : t(emptyDesc)}
                    />
                )}
        </section>
    );
}
