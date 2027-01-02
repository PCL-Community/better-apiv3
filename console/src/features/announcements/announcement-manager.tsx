import { Label, Link, Text } from "@primer/react";
import type { Column } from "@primer/react/experimental";
import type { UseQueryResult } from "@tanstack/react-query";
import { useLocale, useTranslations } from "use-intl";

import type { ResultOf } from "@/api/contract";
import { AdminDataTable } from "@/components/admin-data-table";
import { CursorPagination } from "@/components/cursor-pagination";
import { ListResults } from "@/components/list-results";
import { FilterBar } from "@/components/filter-bar";
import ConsoleLink from "@/components/router-link";
import { useListFilters } from "@/components/use-list-filters";
import { formatDateTime } from "@/lib/format";

import { CreateAnnouncementButton } from "./create-announcement-button";
import type { AnnouncementDto } from "./queries";

export function AnnouncementManager({
    organizationId,
    projectId,
    supportedLocaleCount,
    result,
    canManage,
}: {
    organizationId: string;
    projectId: string;
    supportedLocaleCount: number;
    result: UseQueryResult<ResultOf<"announcements">>;
    canManage: boolean;
}) {
    const t = useTranslations("Announcements");
    const locale = useLocale();
    const { params, changeFilters, changing } = useListFilters();
    const { data: announcements } = result;
    const state =
        (["draft", "published", "archived"] as const).find((value) => params.get("state") === value)
        ?? "all";
    const path = `/admin/organizations/${organizationId}/projects/${projectId}/announcements`;

    const stateLabels: Record<string, string> = {
        draft: t("stateDraft"),
        published: t("statePublished"),
        archived: t("stateArchived"),
    };

    const columns: Column<AnnouncementDto>[] = [
        {
            id: "title",
            header: t("colTitle"),
            rowHeader: true,
            renderCell: (announcement) => {
                const { title } = announcement;
                return (
                    <Link
                        as={ConsoleLink}
                        href={`${path}/${announcement.id}`}
                    >
                        <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                            {title ?? t("missingDefaultContent")}
                            {title ? null : (
                                <Label variant="attention">{t("missingDefaultBadge")}</Label>
                            )}
                        </span>
                    </Link>
                );
            },
        },
        {
            id: "state",
            header: t("colState"),
            renderCell: (announcement) => (
                <Label
                    variant={
                        announcement.state === "published"
                            ? "success"
                            : announcement.state === "archived"
                              ? "secondary"
                              : "attention"
                    }
                >
                    {stateLabels[announcement.state] ?? announcement.state}
                </Label>
            ),
        },
        {
            id: "coverage",
            header: t("colCoverage"),
            renderCell: (announcement) => (
                <Text size="small">
                    {announcement.coverage} / {supportedLocaleCount}
                </Text>
            ),
        },
        {
            id: "pinned",
            header: t("colPinned"),
            renderCell: (announcement) => (announcement.pinned ? t("yes") : t("no")),
        },
        {
            id: "updatedAt",
            header: t("colUpdatedAt"),
            renderCell: (announcement) => (
                <Text
                    size="small"
                    style={{ color: "var(--fgColor-muted)" }}
                >
                    {formatDateTime(announcement.updatedAt, locale)}
                </Text>
            ),
        },
    ];

    return (
        <div style={{ display: "grid", gap: 16 }}>
            <FilterBar
                resetKey={params.toString()}
                label={t("searchPlaceholder")}
                fields={[
                    { key: "search", label: t("searchPlaceholder"), maxLength: 256 },
                    {
                        key: "state",
                        label: t("colState"),
                        options: Object.entries(stateLabels).map(([value, label]) => ({
                            value,
                            label,
                        })),
                    },
                ]}
                textKey="search"
                values={{ search: params.get("search") ?? "", state: state === "all" ? "" : state }}
                onSearch={changeFilters}
                action={
                    canManage ? (
                        <CreateAnnouncementButton
                            organizationId={organizationId}
                            projectId={projectId}
                        />
                    ) : null
                }
            />

            <ListResults
                busy={changing || result.isPlaceholderData || result.isPending}
                error={result.error}
                retry={() => void result.refetch()}
            >
                {announcements && (
                    <>
                        <AdminDataTable
                            ariaLabel={t("listAriaLabel")}
                            data={announcements.items}
                            columns={columns}
                            emptyTitle={
                                announcements.hasAny ? t("emptyFilteredTitle") : t("emptyTitle")
                            }
                            emptyDescription={
                                announcements.hasAny ? t("emptyFilteredDesc") : t("emptyDesc")
                            }
                        />
                        <CursorPagination
                            pending={changing || result.isPlaceholderData}
                            page={announcements}
                            href={(cursor) => {
                                const next = new URLSearchParams(params);
                                next.set("cursor", cursor);
                                return `${path}?${next}`;
                            }}
                        />
                    </>
                )}
            </ListResults>
        </div>
    );
}
