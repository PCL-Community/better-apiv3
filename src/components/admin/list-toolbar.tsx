import React from "react";

export function ListToolbar(
    {
        filters,
        action,
    }: {
        filters?: React.ReactNode;
        action?: React.ReactNode;
    },
) {
    return (
        <div className="admin-list-toolbar">
            <div className="filter-bar">{filters}</div>
            {action
                ? <div className="admin-list-toolbar-action">{action}</div>
                : null}
        </div>
    );
}
