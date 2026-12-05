"use client";

import { EmptyState } from "@/components/admin/empty-state";
import type { Column, UniqueRow } from "@primer/react/experimental";
import { DataTable, Table } from "@primer/react/experimental";
import { useTranslations } from "next-intl";
import { useId } from "react";

export function AdminDataTable<T extends UniqueRow>(
    {
        title,
        ariaLabel,
        actions,
        data,
        columns,
        getRowId,
        emptyTitle,
        emptyDescription,
    }: {
        title?: string;
        ariaLabel?: string;
        actions?: React.ReactNode;
        data: T[];
        columns: Column<T>[];
        getRowId?: (row: T) => string | number;
        emptyTitle: string;
        emptyDescription?: string;
    },
) {
    const t = useTranslations("Common");
    const titleId = useId();

    return (
        <Table.Container>
            {title
                ? (
                    <Table.Title as="h2" id={titleId}>
                        {title}
                    </Table.Title>
                )
                : null}
            {actions
                ? <Table.Actions>{actions}</Table.Actions>
                : null}
            {data.length === 0
                ? (
                    <div style={{ gridArea: "table", width: "100%" }}>
                        <EmptyState title={emptyTitle} {...(
                            emptyDescription
                                ? { description: emptyDescription }
                                : {}
                        )} />
                    </div>
                )
                : (
                    <>
                        <div className="admin-table-desktop"
                             style={{ gridArea: "table", width: "100%" }}>
                            <DataTable
                                {...(
                                    title
                                        ? { "aria-labelledby": titleId }
                                        : { "aria-label": ariaLabel ?? t("dataTable") }
                                )}
                                data={data}
                                columns={columns}
                                {...(
                                    getRowId
                                        ? { getRowId }
                                        : {}
                                )}
                            />
                        </div>
                        <div
                            className="admin-table-cards"
                            data-testid="admin-table-cards"
                            style={{ gridArea: "table", width: "100%" }}
                        >
                            {data.map((row, rowIndex) => {
                                const rowKey = getRowId
                                    ? getRowId(row)
                                    : rowIndex;
                                const titleColumn = columns.find((column) => column.rowHeader);
                                const actionColumns = columns.filter(
                                    (column) => !column.header && column.id !== titleColumn?.id,
                                );
                                const renderCell = (column: Column<T>) => column.renderCell?.(row)
                                                                          ?? null;
                                return (
                                    <div className="admin-table-card" key={rowKey}>
                                        {titleColumn
                                            ? (
                                                <div className="admin-table-card-title">{renderCell(
                                                    titleColumn)}</div>
                                            )
                                            : null}
                                        {columns
                                            .filter((column) => column.header && column.id
                                                                !== titleColumn?.id)
                                            .map((column, columnIndex) => (
                                                <div
                                                    className="admin-table-card-field"
                                                    key={column.id ?? `field-${columnIndex}`}
                                                >
                                                    <div className="admin-table-card-label">
                                                        {typeof column.header === "string"
                                                            ? column.header
                                                            : null}
                                                    </div>
                                                    <div
                                                        className="admin-table-card-value">{renderCell(
                                                        column)}</div>
                                                </div>
                                            ))}
                                        {actionColumns.length > 0
                                            ? (
                                                <div className="admin-table-card-actions">
                                                    {actionColumns.map((column, columnIndex) => (
                                                        <div key={column.id
                                                                  ?? `action-${columnIndex}`}>
                                                            {renderCell(column)}
                                                        </div>
                                                    ))}
                                                </div>
                                            )
                                            : null}
                                    </div>
                                );
                            })}
                        </div>
                    </>
                )}
        </Table.Container>
    );
}
