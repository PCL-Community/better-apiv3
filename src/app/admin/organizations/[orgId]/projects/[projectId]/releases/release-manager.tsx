"use client";

import { AdminDataTable } from "@/components/admin/admin-data-table";
import { ListToolbar } from "@/components/admin/list-toolbar";
import { formatDateTime } from "@/lib/format";
import { PlusIcon, SearchIcon } from "@primer/octicons-react";
import { Label, Link, LinkButton, Select, TextInput } from "@primer/react";
import type { Column } from "@primer/react/experimental";
import { useLocale, useTranslations } from "next-intl";
import { useSearchParams } from "next/navigation";
import { useState } from "react";
import type { PublicationAccess } from "../automation/access";
import { PlanStatus } from "../automation/plan-actions";
import { type Plan, useRefreshPlans } from "../automation/use-publication";
import { filterSuffix, releaseFilters, searchLimit, states } from "./new/release-filters";
import { type Draft, releaseDate, releaseHref, releaseRows, type Row } from "./release-rows";
import styles from "./releases.module.css";

export function ReleaseManager({
                                   organizationId,
                                   projectId,
                                   access,
                                   plans,
                                   drafts,
                               }: {
    organizationId: string;
    projectId: string;
    access: PublicationAccess;
    plans: Plan[];
    drafts: Draft[];
}) {
    const t = useTranslations("ReleaseFlow");
    const r = useTranslations("Releases");
    const a = useTranslations("Automation");
    const locale = useLocale();
    const path = "/admin/organizations/" + organizationId + "/projects/" + projectId + "/releases";
    const params = useSearchParams();
    const [filters, setFilters] = useState(() => releaseFilters(Object.fromEntries(params)));
    const releases = releaseRows(plans, drafts);
    const channels = new Map(releases.map((row) => [row.channelId, row.channelName]));
    for (const c of access?.channels ?? []) {
        channels.set(c.id, c.name);
    }
    const change = (delta: Partial<typeof filters>) => {
        const next = { ...filters, ...delta };
        setFilters(next);
        window.history.replaceState(null, "", path + filterSuffix(next));
    };
    const status = {
        all: r("stateAll"),
        draft: t("draft"),
        published: a("published"),
        cancelled: a("cancelled"),
        failed: a("failed"),
        processing: r("stateProcessing"),
    };
    const search = filters.q.toLowerCase().trim();
    const rows = releases.filter((row) => {
        if (filters.channel && filters.channel !== row.channelId) {
            return false;
        }
        const state =
            "state" in row
                ? ["cancelled", "failed", "published"].includes(row.state)
                    ? row.state
                    : "processing"
                : "draft";
        if (filters.state !== "all" && filters.state !== state) {
            return false;
        }
        return (
            !search ||
            row.version.toLowerCase().includes(search) ||
            (
                "state" in row && row.commit.includes(search)
            )
        );
    });
    const active = plans.some((p) => !["cancelled", "failed", "published"].includes(p.state));
    useRefreshPlans(active, !!access?.channels.some((c) => c.enabled && c.scheduled), false);
    const columns: Column<Row>[] = [
        {
            id: "version",
            header: t("version"),
            rowHeader: true,
            renderCell: (row) => (
                <div>
                    <Link href={releaseHref(path, row, filters)}>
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
                "state" in row
                    ? (
                        <div className={styles.summary}>
                            <PlanStatus plan={row}/>
                            {row.current && (
                                <Label variant={row.paused
                                    ? "attention"
                                    : "success"}>
                                    {row.paused
                                        ? t("paused")
                                        : r("live")}
                                </Label>
                            )}
                        </div>
                    )
                    : (
                        <Label>{t("draft")}</Label>
                    ),
        },
        {
            id: "files",
            header: t("files"),
            renderCell: (row) => (
                "state" in row
                    ? t("artifactCount", { count: row.fileCount })
                    : "—"
            ),
        },
        {
            id: "date",
            header: t("created"),
            renderCell: (row) => <span className="gh-muted">{formatDateTime(
                releaseDate(row),
                locale,
            )} UTC</span>,
        },
    ];
    return (
        <div className={`gh-page-sections ${styles.list}`}>
            <ListToolbar
                filters={
                    <>
                        <TextInput
                            leadingVisual={SearchIcon}
                            aria-label={t("search")}
                            placeholder={t("search")}
                            value={filters.q}
                            maxLength={searchLimit}
                            onChange={(e) => change({ q: e.target.value })}
                        />
                        <Select
                            aria-label={t("channel")}
                            value={filters.channel}
                            onChange={(e) => change({ channel: e.target.value })}
                        >
                            <Select.Option value="">{t("all")}</Select.Option>
                            {[...channels].map(([id, label]) => (
                                <Select.Option key={id} value={id}>
                                    {label}
                                </Select.Option>
                            ))}
                        </Select>
                        <Select
                            aria-label={t("state")}
                            value={filters.state}
                            onChange={(e) =>
                                change({ state: releaseFilters({ state: e.target.value }).state })
                            }
                        >
                            {states.map((s) => (
                                <Select.Option key={s} value={s}>
                                    {status[s]}
                                </Select.Option>
                            ))}
                        </Select>
                    </>
                }
                action={
                    access && (
                               <LinkButton
                                   leadingVisual={PlusIcon}
                                   variant="primary"
                                   href={path + "/new" + filterSuffix(filters, "new")}
                               >
                                   {t("new")}
                               </LinkButton>
                           )
                }
            />
            <AdminDataTable
                data={rows}
                columns={columns}
                ariaLabel={r("title")}
                emptyTitle={releases.length
                    ? t("emptyFiltered")
                    : t("empty")}
                emptyDescription={releases.length
                    ? undefined
                    : t("emptyDesc")}
            />
        </div>
    );
}
