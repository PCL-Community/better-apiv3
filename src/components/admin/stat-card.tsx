import { Link, Text } from "@primer/react";
import React from "react";

function Content(
    {
        label,
        value,
        detail,
        icon: IconComponent,
    }: {
        label: string;
        value: string | number;
        detail?: string;
        icon?: React.ComponentType<{ size?: number }>;
    },
) {
    return (
        <>
            <div style={{
                display: "flex",
                alignItems: "center",
                gap: 8,
                color: "var(--fgColor-muted)",
            }}>
                {IconComponent
                    ? <IconComponent size={16}/>
                    : null}
                <Text size="small">{label}</Text>
            </div>
            <span className="stat-card-value">{value}</span>
            {detail
                ? (
                    <Text size="small" style={{ color: "var(--fgColor-muted)" }}>
                        {detail}
                    </Text>
                )
                : null}
        </>
    );
}

export function StatCard(
    {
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
    },
) {
    return href
        ? (
            <Link href={href} className="stat-card">
                <Content label={label} value={value} detail={detail} icon={icon}/>
            </Link>
        )
        : (
            <div className="stat-card">
                <Content label={label} value={value} detail={detail} icon={icon}/>
            </div>
        );
}
