"use client";

import { EmptyState } from "@/components/admin/empty-state";
import { useMobileLayout } from "@/components/admin/use-mobile-layout";
import type { Column, UniqueRow } from "@primer/react/experimental";
import { DataTable, Table } from "@primer/react/experimental";
import { useTranslations } from "next-intl";
import { useId } from "react";

export function AdminDataTable<T extends UniqueRow>({
    title,
    ariaLabel,
    actions,
    data,
    columns,
    cardBreakpoint,
    getRowId,
    emptyTitle,
    emptyDescription,
}: {
    title?: string;
    ariaLabel?: string;
    actions?: React.ReactNode;
    data: T[];
    columns: Column<T>[];
    cardBreakpoint?: 768 | 1024 | 1360;
    getRowId?: (row: T) => string | number;
    emptyTitle: string;
    emptyDescription?: string;
}) {
    const t = useTranslations("Common");
    const titleId = useId();
    const cards = useMobileLayout(cardBreakpoint);
    const titleColumn = columns.find((column) => column.rowHeader);
    const fields = columns.filter((column) => column.header && column !== titleColumn);
    const actionColumns = columns.filter((column) => !column.header && column !== titleColumn);

    const bodyStyle = {
        gridArea: "table",
        width: "100%",
        marginBlockStart: title || actions ? "var(--base-size-8, 0.5rem)" : undefined,
    };

    return (
        <Table.Container>
            {title ? (
                <Table.Title
                    as="h2"
                    id={titleId}
                >
                    {title}
                </Table.Title>
            ) : null}
            {actions ? <Table.Actions>{actions}</Table.Actions> : null}
            {data.length === 0 ? (
                <div style={bodyStyle}>
                    <EmptyState
                        title={emptyTitle}
                        {...(emptyDescription ? { description: emptyDescription } : {})}
                    />
                </div>
            ) : cards ? (
                <div
                    className="admin-table-cards"
                    data-testid="admin-table-cards"
                    style={bodyStyle}
                >
                    {data.map((row) => {
                        const rowKey = getRowId ? getRowId(row) : row.id;
                        const renderCell = (column: Column<T>) => column.renderCell?.(row) ?? null;
                        return (
                            <div
                                className="admin-table-card"
                                key={rowKey}
                            >
                                {titleColumn ? (
                                    <div className="admin-table-card-title">
                                        {renderCell(titleColumn)}
                                    </div>
                                ) : null}
                                {fields.map((column, columnIndex) => (
                                    <div
                                        className="admin-table-card-field"
                                        key={column.id ?? `field-${columnIndex}`}
                                    >
                                        <div className="admin-table-card-label">
                                            {typeof column.header === "string"
                                                ? column.header
                                                : null}
                                        </div>
                                        <div className="admin-table-card-value">
                                            {renderCell(column)}
                                        </div>
                                    </div>
                                ))}
                                {actionColumns.length > 0 ? (
                                    <div className="admin-table-card-actions">
                                        {actionColumns.map((column, columnIndex) => (
                                            <div key={column.id ?? `action-${columnIndex}`}>
                                                {renderCell(column)}
                                            </div>
                                        ))}
                                    </div>
                                ) : null}
                            </div>
                        );
                    })}
                </div>
            ) : (
                <div
                    className="admin-table-desktop"
                    style={bodyStyle}
                >
                    <DataTable
                        {...(title
                            ? { "aria-labelledby": titleId }
                            : { "aria-label": ariaLabel ?? t("dataTable") })}
                        data={data}
                        columns={columns}
                        {...(getRowId ? { getRowId } : {})}
                    />
                </div>
            )}
        </Table.Container>
    );
}
