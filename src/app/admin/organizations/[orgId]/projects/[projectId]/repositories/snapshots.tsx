import { AdminDataTable } from "@/components/admin/admin-data-table";
import { formatDateTime } from "@/lib/format";
import type { ChannelDto } from "@/modules/projects/schemas";
import type { RepoPublicationDto } from "@/modules/repositories/schemas";
import { Banner, Dialog, Label, Link, Select } from "@primer/react";
import type { Column } from "@primer/react/experimental";
import { useLocale, useNow, useTranslations } from "next-intl";
import { useState } from "react";
import styles from "./repositories.module.css";
import {
    ChannelFilter,
    RefreshButton,
    type RepositoryNavigation,
    useRepositoryList,
} from "./repository-ui";

const states = {
    building: ["attention", "stateBuilding"],
    awaiting_signature: ["attention", "stateAwaitingSignature"],
    verified: ["success", "stateVerified"],
    rejected: ["danger", "stateRejected"],
    superseded: ["secondary", "stateSuperseded"],
} as const;

const sources = {
    release: "sourceRelease",
    withdrawal: "sourceWithdrawal",
    renewal: "sourceRenewal",
    rebuild: "sourceRebuild",
} as const;

type SnapshotContext = {
    base: string;
    channels: ChannelDto[];
    nav: RepositoryNavigation;
};

export function Snapshots({ base, channels, nav }: SnapshotContext) {
    const t = useTranslations("Repositories");
    const common = useTranslations("Common");
    const locale = useLocale();
    const { items, loading, error, refresh } = useRepositoryList<RepoPublicationDto>(
        `${base}/publications`,
    );
    const { format } = nav;
    const selectedState = nav.params.get("state") ?? "";
    const state = Object.hasOwn(states, selectedState) ? selectedState : "";
    const channelId = nav.channel?.id ?? "";
    const [selected, setSelected] = useState<RepoPublicationDto | null>(null);
    const names = new Map(channels.map((channel) => [channel.id, channel.name]));
    const rows = items.filter(
        (item) =>
            (!format || item.format === format)
            && (!state || item.state === state)
            && (!channelId || item.channelId === channelId),
    );
    const now = useNow({ updateInterval: 60_000 });
    const expired = (item: RepoPublicationDto) =>
        !!item.validUntil && Date.parse(item.validUntil) <= now.getTime();

    function describe(item: RepoPublicationDto) {
        return [
            names.get(item.channelId) ?? item.channelId,
            item.format.toUpperCase(),
            item.repoArch ?? t("allArchitectures"),
            `#${item.publicationSequence}`,
        ].join(", ");
    }

    const columns: Column<RepoPublicationDto>[] = [
        {
            id: "snapshot",
            rowHeader: true,
            header: t("colPublication"),
            width: "growCollapse",
            renderCell: (item) => (
                <div className={styles.pair}>
                    <Link
                        as="button"
                        onClick={() => setSelected(item)}
                    >
                        {item.format.toUpperCase()} #{item.publicationSequence}
                    </Link>
                    <span className={styles.muted}>{item.repoArch ?? t("allArchitectures")}</span>
                </div>
            ),
        },
        {
            id: "channel",
            header: t("channelLabel"),
            width: "growCollapse",
            renderCell: (item) => (
                <span className={styles.pair}>{names.get(item.channelId) ?? item.channelId}</span>
            ),
        },
        {
            id: "source",
            header: t("colSource"),
            width: "auto",
            renderCell: (item) => t(sources[item.source]),
        },
        {
            id: "state",
            header: t("colState"),
            width: "auto",
            renderCell: (item) => (
                <div className={styles.row}>
                    <Label variant={states[item.state][0]}>{t(states[item.state][1])}</Label>
                    {(item.state === "verified" || item.state === "awaiting_signature")
                        && expired(item) && (
                            <Label variant="danger">{t("publicationExpired")}</Label>
                        )}
                </div>
            ),
        },
        {
            id: "created",
            header: t("colCreatedAt"),
            renderCell: (item) => (
                <div className={styles.pair}>
                    <span>{formatDateTime(item.createdAt, locale)}</span>
                    {item.validUntil && (
                        <span className={styles.muted}>
                            {t("colValidUntil")} {formatDateTime(item.validUntil, locale)}
                        </span>
                    )}
                </div>
            ),
        },
    ];

    return (
        <section
            className="gh-section"
            aria-labelledby="repo-snapshots-heading"
        >
            <div className="gh-section-header">
                <h2
                    className="gh-section-title"
                    id="repo-snapshots-heading"
                >
                    {t("publicationsHeading")}
                </h2>
                <div className={styles.actions}>
                    <RefreshButton
                        loading={loading}
                        refresh={refresh}
                    />
                </div>
            </div>
            <div className={styles.row}>
                <ChannelFilter
                    allowAll
                    channels={channels}
                    selected={channelId}
                    onSelect={(id) => nav.update({ channel: id })}
                />
                <Select
                    aria-label={t("colState")}
                    value={state}
                    onChange={(e) => nav.update({ state: e.target.value })}
                >
                    <Select.Option value="">{t("allStates")}</Select.Option>
                    {Object.entries(states).map(([value, [, label]]) => (
                        <Select.Option
                            key={value}
                            value={value}
                        >
                            {t(label)}
                        </Select.Option>
                    ))}
                </Select>
            </div>
            {error && (
                <Banner
                    variant="critical"
                    title={error}
                />
            )}
            <AdminDataTable
                ariaLabel={t("publicationsHeading")}
                columns={columns}
                data={rows}
                emptyTitle={
                    loading
                        ? common("loading")
                        : error
                          ? t("loadFailed")
                          : t(state || channelId ? "filteredSnapshots" : "emptyPublications")
                }
                emptyDescription={
                    !loading && !error && !state && !channelId ? t("publicationsDesc") : undefined
                }
            />

            {selected && (
                <Dialog
                    title={t("snapshotDetails")}
                    width="xlarge"
                    onClose={() => setSelected(null)}
                >
                    <div className={styles.stack}>
                        <strong className={styles.pair}>{describe(selected)}</strong>
                        {(selected.errorMessage || selected.errorCode) && (
                            <Banner
                                variant="critical"
                                title={selected.errorMessage || selected.errorCode || undefined}
                            />
                        )}
                        <div className="gh-dialog-summary">
                            {[
                                [t("colPublication"), selected.id],
                                [t("colState"), t(states[selected.state][1])],
                                [t("packagesHeading"), selected.packageCount],
                                [t("colCreatedAt"), formatDateTime(selected.createdAt, locale)],
                                [t("colValidUntil"), formatDateTime(selected.validUntil, locale)],
                                ["SHA-256", selected.unsignedEntrySha256 ?? "—"],
                            ].map(([name, value]) => (
                                <div
                                    key={name}
                                    className="gh-dialog-kv"
                                >
                                    <span className="gh-dialog-kv-label">{name}</span>
                                    <span className="gh-dialog-kv-value">{value}</span>
                                </div>
                            ))}
                        </div>
                    </div>
                </Dialog>
            )}
        </section>
    );
}
