import React from "react";

export function EmptyState(
    {
        title,
        description,
        icon: IconComponent,
        variant = "default",
        children,
    }: {
        title: string;
        description?: string;
        icon?: React.ComponentType<{ size?: number }>;
        variant?: "default" | "plain";
        children?: React.ReactNode;
    },
) {
    return (
        <div
            className={`empty-state empty-state-${variant}`}
            data-testid="empty-state"
        >
            {IconComponent
                ? (
                    <div className="empty-state-icon" aria-hidden="true">
                        <IconComponent size={24}/>
                    </div>
                )
                : null}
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
