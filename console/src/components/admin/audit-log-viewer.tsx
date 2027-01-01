import { AdminDataTable } from "@/components/admin/admin-data-table";
import { ListToolbar } from "@/components/admin/list-toolbar";
import { localizeApiError } from "@/i18n/errors";
import { usePageQueries } from "@/client/queries";
import { listOrganizationAuditLogs } from "@/client/accounts";
import { formatDateTime } from "@/lib/format";
import type { AuditLogItemDto, AuditLogListDto } from "@/client/types";
import { SearchIcon } from "@primer/octicons-react";
import { Banner, Button, Label, Stack, Text, TextInput } from "@primer/react";
import type { Column } from "@primer/react/experimental";
import { useLocale, useTranslations } from "use-intl";
import { useState } from "react";

export function AuditLogViewer({
    organizationId,
    initialData,
}: {
    organizationId: string;
    initialData: AuditLogListDto;
}) {
    const t = useTranslations("Audit");
    const tCommon = useTranslations("Common");
    const tApiErrors = useTranslations("ApiErrors");
    const locale = useLocale();
    const { fresh } = usePageQueries();
    const [items, setItems] = useState<AuditLogItemDto[]>(initialData.items);
    const [nextCursor, setNextCursor] = useState<string | null>(initialData.nextCursor);
    const [actionFilter, setActionFilter] = useState("");
    const [targetTypeFilter, setTargetTypeFilter] = useState("");
    const [applied, setApplied] = useState({ action: "", targetType: "" });
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState<string | null>(null);

    async function fetchLogs(options: {
        cursor?: string | null;
        append?: boolean;
        action?: string;
        targetType?: string;
    }) {
        if (loading) {
            return;
        }
        setLoading(true);
        setError(null);
        try {
            const params = new URLSearchParams({ limit: "50" });
            const effectiveAction = (
                options.append ? applied.action : (options.action ?? actionFilter)
            ).trim();
            const effectiveTargetType = (
                options.append ? applied.targetType : (options.targetType ?? targetTypeFilter)
            ).trim();
            if (effectiveAction) {
                params.set("action", effectiveAction);
            }
            if (effectiveTargetType) {
                params.set("targetType", effectiveTargetType);
            }
            if (options.cursor) {
                params.set("cursor", options.cursor);
            }

            const data = await listOrganizationAuditLogs(fresh, organizationId, params);
            setItems((prev) => (options.append ? [...prev, ...data.items] : data.items));
            setApplied({ action: effectiveAction, targetType: effectiveTargetType });
            setNextCursor(data.nextCursor);
        } catch (err) {
            setError(localizeApiError(err, tApiErrors, t("loadFailed")));
        } finally {
            setLoading(false);
        }
    }

    const hasFilters = Boolean(
        actionFilter.trim() || targetTypeFilter.trim() || applied.action || applied.targetType,
    );

    const columns: Array<Column<AuditLogItemDto>> = [
        {
            id: "createdAt",
            header: t("colTime"),
            field: "createdAt",
            renderCell: (row) => (
                <Text
                    size="small"
                    style={{ color: "var(--fgColor-muted)", whiteSpace: "nowrap" }}
                >
                    {formatDateTime(row.createdAt, locale)}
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
            field: "actorUserId",
            renderCell: (row) => (
                <Text size="small">
                    {row.actorName ?? row.actorEmail ?? row.actorUserId ?? t("systemActor")}
                </Text>
            ),
        },
        {
            id: "targetType",
            header: t("colTarget"),
            field: "targetType",
            renderCell: (row) => {
                const targetText = [row.targetType, row.targetId].filter(Boolean).join(":");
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
            field: "metadata",
            renderCell: (row) => {
                const full =
                    Object.keys(row.metadata).length > 0 ? JSON.stringify(row.metadata) : "";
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
                            {JSON.stringify(row.metadata, null, 2)}
                        </pre>
                    </details>
                ) : (
                    <code className="gh-code audit-value">{full}</code>
                );
            },
        },
    ];

    function handleKeyDown(event: React.KeyboardEvent<HTMLInputElement>) {
        if (event.key === "Enter") {
            event.preventDefault();
            void fetchLogs({ cursor: null, append: false });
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
                                    void fetchLogs({
                                        cursor: null,
                                        append: false,
                                        action: "",
                                        targetType: "",
                                    });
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
                        onClick={() => void fetchLogs({ cursor: null, append: false })}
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

            {nextCursor && (
                <div>
                    <Button
                        variant="default"
                        disabled={loading}
                        loading={loading}
                        onClick={() => void fetchLogs({ cursor: nextCursor, append: true })}
                    >
                        {loading ? tCommon("loading") : t("loadMore")}
                    </Button>
                </div>
            )}
        </Stack>
    );
}
