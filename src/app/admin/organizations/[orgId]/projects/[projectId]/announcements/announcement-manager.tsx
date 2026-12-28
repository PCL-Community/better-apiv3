"use client";

import { AdminDataTable } from "@/components/admin/admin-data-table";
import { CreateAnnouncementButton } from "@/components/admin/create-announcement-button";
import { ListToolbar } from "@/components/admin/list-toolbar";
import { useListFilters } from "@/components/admin/use-list-filters";
import { formatDateTime } from "@/lib/format";
import type { AnnouncementDto } from "@/modules/announcements/schemas";
import { SearchIcon } from "@primer/octicons-react";
import { Label, Link, SegmentedControl, Text, TextInput } from "@primer/react";
import type { Column } from "@primer/react/experimental";
import { useLocale, useTranslations } from "next-intl";
import { useState } from "react";

export function AnnouncementManager({
    organizationId,
    projectId,
    defaultLocale,
    supportedLocaleCount,
    announcements,
    canManage,
}: {
    organizationId: string;
    projectId: string;
    defaultLocale: string;
    supportedLocaleCount: number;
    announcements: AnnouncementDto[];
    canManage: boolean;
}) {
    const t = useTranslations("Announcements");
    const locale = useLocale();
    const { params, changeFilters } = useListFilters();
    const state =
        (["draft", "published", "archived"] as const).find((value) => params.get("state") === value)
        ?? "all";
    const setState = (value: typeof state) =>
        changeFilters({
            state: value === "all" ? "" : value,
        });
    const [query, setQuery] = useState("");

    const stateLabels: Record<string, string> = {
        draft: t("stateDraft"),
        published: t("statePublished"),
        archived: t("stateArchived"),
    };

    const filtered = announcements.filter((announcement) => {
        if (state !== "all" && announcement.state !== state) {
            return false;
        }
        if (!query.trim()) {
            return true;
        }
        const title =
            announcement.translations.find((translation) => translation.locale === defaultLocale)
                ?.title ?? "";
        return title.toLowerCase().includes(query.trim().toLowerCase());
    });

    const columns: Column<AnnouncementDto>[] = [
        {
            id: "title",
            header: t("colTitle"),
            rowHeader: true,
            renderCell: (announcement) => {
                const title = announcement.translations.find(
                    (translation) => translation.locale === defaultLocale,
                )?.title;
                return (
                    <Link
                        href={`/admin/organizations/${organizationId}/projects/${projectId}/announcements/${announcement.id}`}
                    >
                        <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                            {title ?? t("missingDefaultContent")}
                            {!title ? (
                                <Label variant="attention">{t("missingDefaultBadge")}</Label>
                            ) : null}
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
                    {announcement.translations.length} / {supportedLocaleCount}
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
            <ListToolbar
                filters={
                    <>
                        <SegmentedControl aria-label={t("stateFilterAriaLabel")}>
                            <SegmentedControl.Button
                                selected={state === "all"}
                                onClick={() => setState("all")}
                            >
                                {t("stateAll")}
                            </SegmentedControl.Button>
                            <SegmentedControl.Button
                                selected={state === "draft"}
                                onClick={() => setState("draft")}
                            >
                                {t("stateDraft")}
                            </SegmentedControl.Button>
                            <SegmentedControl.Button
                                selected={state === "published"}
                                onClick={() => setState("published")}
                            >
                                {t("statePublished")}
                            </SegmentedControl.Button>
                            <SegmentedControl.Button
                                selected={state === "archived"}
                                onClick={() => setState("archived")}
                            >
                                {t("stateArchived")}
                            </SegmentedControl.Button>
                        </SegmentedControl>
                        <div style={{ flex: 1, minWidth: 220 }}>
                            <TextInput
                                block
                                leadingVisual={SearchIcon}
                                placeholder={t("searchPlaceholder")}
                                value={query}
                                onChange={(event) => setQuery(event.target.value)}
                            />
                        </div>
                    </>
                }
                action={
                    canManage ? (
                        <CreateAnnouncementButton
                            organizationId={organizationId}
                            projectId={projectId}
                        />
                    ) : null
                }
            />

            <AdminDataTable
                ariaLabel={t("listAriaLabel")}
                data={filtered}
                columns={columns}
                emptyTitle={announcements.length === 0 ? t("emptyTitle") : t("emptyFilteredTitle")}
                emptyDescription={
                    announcements.length === 0 ? t("emptyDesc") : t("emptyFilteredDesc")
                }
            />
        </div>
    );
}
