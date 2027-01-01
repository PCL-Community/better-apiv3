import { ChevronRightIcon } from "@primer/octicons-react";
import { Link, Text } from "@primer/react";
import React from "react";

import ConsoleLink from "./router-link";

function Content({
    label,
    value,
    detail,
    icon: IconComponent,
    clickable,
}: {
    label: string;
    value: string | number;
    detail?: string;
    icon?: React.ComponentType<{ size?: number }>;
    clickable?: boolean;
}) {
    return (
        <>
            <div className="stat-card-header">
                <span className="stat-card-label">
                    {IconComponent ? <IconComponent size={16} /> : null}
                    <Text size="small">{label}</Text>
                </span>
                {clickable ? <ChevronRightIcon size={14} /> : null}
            </div>
            <span className="stat-card-value">{value}</span>
            {detail ? (
                <Text
                    size="small"
                    style={{ color: "var(--fgColor-muted)" }}
                >
                    {detail}
                </Text>
            ) : null}
        </>
    );
}

export function StatCard({
    label,
    value,
    detail,
    href,
    icon,
}: {
    label: string;
    value: string | number;
    detail?: string;
    href?: string;
    icon?: React.ComponentType<{ size?: number }>;
}) {
    return href ? (
        <Link
            as={ConsoleLink}
            href={href}
            className="stat-card"
        >
            <Content
                label={label}
                value={value}
                detail={detail}
                icon={icon}
                clickable
            />
        </Link>
    ) : (
        <div className="stat-card">
            <Content
                label={label}
                value={value}
                detail={detail}
                icon={icon}
            />
        </div>
    );
}
