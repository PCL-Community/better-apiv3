"use client";

import { AdminDataTable } from "@/components/admin/admin-data-table";
import { ListToolbar } from "@/components/admin/list-toolbar";
import { apiFetch } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import type { AuditLogItemDto, AuditLogListDto } from "@/modules/audit/schemas";
import { SearchIcon } from "@primer/octicons-react";
import { Banner, Button, Label, Stack, Text, TextInput } from "@primer/react";
import type { Column } from "@primer/react/experimental";
import { useState } from "react";

function formatMetadataPreview(metadata: Record<string, unknown>): string {
    const keys = Object.keys(metadata);
    if (keys.length === 0) {
        return "—";
    }
    const serialized = JSON.stringify(metadata);
    return serialized.length > 96
        ? `${serialized.slice(0, 93)}…`
        : serialized;
}

export function AuditLogViewer({
                                   organizationId,
                                   initialData,
                               }: {
    organizationId: string;
    initialData: AuditLogListDto;
}) {
    const [items, setItems] = useState<AuditLogItemDto[]>(initialData.items);
    const [nextCursor, setNextCursor] = useState<string | null>(initialData.nextCursor);
    const [actionFilter, setActionFilter] = useState("");
    const [targetTypeFilter, setTargetTypeFilter] = useState("");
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
                options.action ?? actionFilter
            ).trim();
            const effectiveTargetType = (
                options.targetType ?? targetTypeFilter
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
            const data = await apiFetch<AuditLogListDto>(
                `/api/v3/organizations/${organizationId}/audit-logs?${params.toString()}`,
            );
            setItems((prev) => (
                options.append
                    ? [...prev, ...data.items]
                    : data.items
            ));
            setNextCursor(data.nextCursor);
        } catch (err) {
            setError(err instanceof Error
                ? err.message
                : "加载审计日志失败");
        } finally {
            setLoading(false);
        }
    }

    const hasFilters = Boolean(actionFilter.trim() || targetTypeFilter.trim());

    const columns: Array<Column<AuditLogItemDto>> = [
        {
            id: "createdAt",
            header: "时间",
            field: "createdAt",
            renderCell: (row) => (
                <Text size="small" style={{ color: "var(--fgColor-muted)", whiteSpace: "nowrap" }}>
                    {formatDateTime(row.createdAt)}
                </Text>
            ),
        },
        {
            id: "action",
            header: "操作",
            field: "action",
            rowHeader: true,
            renderCell: (row) => <Label variant="accent">{row.action}</Label>,
        },
        {
            id: "actorUserId",
            header: "操作者",
            field: "actorUserId",
            renderCell: (row) => (
                <Text size="small">
                    {row.actorName ?? row.actorEmail ?? row.actorUserId ?? "系统"}
                </Text>
            ),
        },
        {
            id: "targetType",
            header: "目标",
            field: "targetType",
            renderCell: (row) => {
                const targetText = [row.targetType, row.targetId].filter(Boolean).join(":");
                return targetText
                    ? <code className="gh-code">{targetText}</code>
                    : <Text size="small" style={{ color: "var(--fgColor-muted)" }}>—</Text>;
            },
        },
        {
            id: "metadata",
            header: "详情",
            field: "metadata",
            renderCell: (row) => {
                const full = Object.keys(row.metadata).length > 0
                    ? JSON.stringify(row.metadata)
                    : "";
                return full
                    ? (
                        <code
                            className="gh-code"
                            title={full}
                            style={{ color: "var(--fgColor-muted)" }}
                        >
                            {formatMetadataPreview(row.metadata)}
                        </code>
                    )
                    : <Text size="small" style={{ color: "var(--fgColor-muted)" }}>—</Text>;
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
        <Stack direction="vertical" gap="normal">
            {error && <Banner title="查询失败" description={error} variant="critical"/>}
            <ListToolbar
                filters={
                    <>
                        <TextInput
                            className="filter-bar-search"
                            leadingVisual={SearchIcon}
                            placeholder="按动作精确筛选（如 deployment.created）"
                            value={actionFilter}
                            onChange={(event) => setActionFilter(event.target.value)}
                            onKeyDown={handleKeyDown}
                            aria-label="按动作筛选"
                        />
                        <TextInput
                            placeholder="按目标类型筛选（如 deployment）"
                            value={targetTypeFilter}
                            onChange={(event) => setTargetTypeFilter(event.target.value)}
                            onKeyDown={handleKeyDown}
                            aria-label="按目标类型筛选"
                        />
                        {hasFilters
                            ? (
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
                                    清除筛选
                                </Button>
                            )
                            : null}
                    </>
                }
                action={
                    <Button
                        variant="default"
                        disabled={loading}
                        loading={loading}
                        onClick={() => void fetchLogs({ cursor: null, append: false })}
                    >
                        {loading
                            ? "查询中…"
                            : "筛选"}
                    </Button>
                }
            />

            <AdminDataTable
                ariaLabel="组织审计日志"
                data={items}
                columns={columns}
                getRowId={(row) => row.id}
                emptyTitle="暂无审计日志"
                emptyDescription="当前筛选条件下没有找到操作记录。"
            />

            {nextCursor && (
                <div>
                    <Button
                        variant="default"
                        disabled={loading}
                        loading={loading}
                        onClick={() => void fetchLogs({ cursor: nextCursor, append: true })}
                    >
                        {loading
                            ? "加载中…"
                            : "加载更多"}
                    </Button>
                </div>
            )}
        </Stack>
    );
}
