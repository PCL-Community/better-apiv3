import React from "react";

export function EmptyState(
    {
        title,
        description,
        variant = "default",
        children,
    }: {
        title: string;
        description?: string;
        variant?: "default" | "plain";
        children?: React.ReactNode;
    },
) {
    return (
        <div
            className={`empty-state empty-state-${variant}`}
            data-testid="empty-state"
        >
            <div className="empty-state-title">{title}</div>
            {description
                ? <div className="empty-state-description">{description}</div>
                : null}
            {children
                ? <div className="empty-state-action">{children}</div>
                : null}
        </div>
    );
}
