import { SearchIcon } from "@primer/octicons-react";
import { Banner, Button, Label, Stack, Text, TextInput } from "@primer/react";
import type { Column } from "@primer/react/experimental";
import { keepPreviousData, useInfiniteQuery } from "@tanstack/react-query";
import React, { useState } from "react";
import { useLocale, useTranslations } from "use-intl";

import type { ResultOf } from "@/api/contract";
import { queryClient } from "@/app/query-client";
import { AdminDataTable } from "@/components/admin-data-table";
import { ListToolbar } from "@/components/list-toolbar";
import { localizeApiError } from "@/i18n/errors";
import { formatDateTime } from "@/lib/format";

import { auditTrail } from "./audit";

type AuditLogItem = Omit<ResultOf<"auditLog">["items"][number], "id"> & { id: string };

export function AuditLogViewer({ organizationId }: { organizationId: string }) {
    const t = useTranslations("Audit");
    const tCommon = useTranslations("Common");
    const tApiErrors = useTranslations("ApiErrors");
    const locale = useLocale();
    const [actionFilter, setActionFilter] = useState("");
    const [targetTypeFilter, setTargetTypeFilter] = useState("");
    const [applied, setApplied] = useState({ action: "", targetType: "" });

    const logs = useInfiniteQuery({
        ...auditTrail(organizationId, applied),
        refetchOnMount: false,
        placeholderData: keepPreviousData,
    });
    const items =
        logs.data?.pages.flatMap((page) =>
            page.items.map((item) => ({ ...item, id: String(item.id) })),
        ) ?? [];
    const loading = logs.isFetching;
    const error = logs.error ? localizeApiError(logs.error, tApiErrors, t("loadFailed")) : null;

    function apply(action = actionFilter.trim(), targetType = targetTypeFilter.trim()) {
        if (loading) {
            return;
        }
        const filters = { action, targetType };
        const { queryKey } = auditTrail(organizationId, filters);
        if (action === applied.action && targetType === applied.targetType) {
            queryClient.setQueryData(
                queryKey,
                (prev) =>
                    prev && {
                        pages: prev.pages.slice(0, 1),
                        pageParams: prev.pageParams.slice(0, 1),
                    },
            );
            void logs.refetch();
        } else {
            queryClient.removeQueries({ queryKey, type: "inactive" });
            setApplied(filters);
        }
    }
    const hasFilters = Boolean(
        actionFilter.trim() || targetTypeFilter.trim() || applied.action || applied.targetType,
    );

    const columns: Array<Column<AuditLogItem>> = [
        {
            id: "createdAt",
            header: t("colTime"),
            field: "created_at",
            renderCell: (row) => (
                <Text
                    size="small"
                    style={{ color: "var(--fgColor-muted)", whiteSpace: "nowrap" }}
                >
                    {formatDateTime(row.created_at, locale)}
                </Text>
            ),
        },
        {
            id: "action",
            header: t("colAction"),
            field: "action",
            rowHeader: true,
            renderCell: (row) => <Label variant="accent">{row.action}</Label>,
        },
        {
            id: "actorUserId",
            header: t("colActor"),
            field: "actor_id",
            renderCell: (row) => (
                <Text size="small">{row.actor_name ?? row.actor_id ?? t("systemActor")}</Text>
            ),
        },
        {
            id: "targetType",
            header: t("colTarget"),
            field: "target_type",
            renderCell: (row) => {
                const targetText = [row.target_type, row.target_id].filter(Boolean).join(":");
                return targetText ? (
                    <code className="gh-code audit-value">{targetText}</code>
                ) : (
                    <Text
                        size="small"
                        style={{ color: "var(--fgColor-muted)" }}
                    >
                        —
                    </Text>
                );
            },
        },
        {
            id: "metadata",
            header: t("colMetadata"),
            field: "details",
            renderCell: (row) => {
                const full = Object.keys(row.details).length > 0 ? JSON.stringify(row.details) : "";
                if (!full) {
                    return (
                        <Text
                            size="small"
                            style={{ color: "var(--fgColor-muted)" }}
                        >
                            —
                        </Text>
                    );
                }
                return full.length > 96 ? (
                    <details className="audit-metadata">
                        <summary style={{ cursor: "pointer", color: "var(--fgColor-accent)" }}>
                            {t("showMetadata")}
                        </summary>
                        <pre
                            style={{
                                whiteSpace: "pre-wrap",
                                overflowWrap: "anywhere",
                                marginBlock: 8,
                            }}
                        >
                            {JSON.stringify(row.details, null, 2)}
                        </pre>
                    </details>
                ) : (
                    <code className="gh-code audit-value">{full}</code>
                );
            },
        },
    ];

    function handleKeyDown(event: React.KeyboardEvent<HTMLInputElement>) {
        if (event.key === "Enter" && !event.nativeEvent.isComposing) {
            event.preventDefault();
            apply();
        }
    }

    return (
        <Stack
            direction="vertical"
            gap="normal"
        >
            {error && (
                <Banner
                    title={t("queryFailedTitle")}
                    description={error}
                    variant="critical"
                />
            )}
            <ListToolbar
                filters={
                    <>
                        <TextInput
                            className="filter-bar-search"
                            leadingVisual={SearchIcon}
                            placeholder={t("actionFilterPlaceholder")}
                            value={actionFilter}
                            onChange={(event) => setActionFilter(event.target.value)}
                            onKeyDown={handleKeyDown}
                            aria-label={t("actionFilterAriaLabel")}
                        />
                        <TextInput
                            placeholder={t("targetTypeFilterPlaceholder")}
                            value={targetTypeFilter}
                            onChange={(event) => setTargetTypeFilter(event.target.value)}
                            onKeyDown={handleKeyDown}
                            aria-label={t("targetTypeFilterAriaLabel")}
                        />
                        {hasFilters ? (
                            <Button
                                variant="invisible"
                                disabled={loading}
                                onClick={() => {
                                    setActionFilter("");
                                    setTargetTypeFilter("");
                                    apply("", "");
                                }}
                            >
                                {t("clearFilters")}
                            </Button>
                        ) : null}
                    </>
                }
                action={
                    <Button
                        variant="default"
                        disabled={loading}
                        loading={loading}
                        onClick={() => apply()}
                    >
                        {loading ? t("filtering") : t("filter")}
                    </Button>
                }
            />

            <AdminDataTable
                cardBreakpoint={1024}
                ariaLabel={t("listAriaLabel")}
                data={items}
                columns={columns}
                getRowId={(row) => row.id}
                emptyTitle={t("emptyTitle")}
                emptyDescription={t("emptyDesc")}
            />

            {logs.hasNextPage && (
                <div>
                    <Button
                        variant="default"
                        disabled={loading}
                        loading={loading}
                        onClick={() => void logs.fetchNextPage({ cancelRefetch: false })}
                    >
                        {loading ? tCommon("loading") : t("loadMore")}
                    </Button>
                </div>
            )}
        </Stack>
    );
}
