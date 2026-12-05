"use client";

import {
    GearIcon,
    HistoryIcon,
    HomeIcon,
    PeopleIcon,
    ProjectIcon,
    ShieldLockIcon,
} from "@primer/octicons-react";
import { NavList } from "@primer/react";
import { usePathname } from "next/navigation";
import React from "react";

const primaryItems = [
    { slug: "", label: "概览", icon: HomeIcon },
    { slug: "projects", label: "项目", icon: ProjectIcon },
];

const governanceItems = [
    { slug: "members", label: "成员", icon: PeopleIcon },
    { slug: "access-rules", label: "登录规则", icon: ShieldLockIcon },
    { slug: "audit", label: "审计日志", icon: HistoryIcon },
    { slug: "settings", label: "组织设置", icon: GearIcon },
];

export function OrgNav(
    {
        organizationId,
        onNavigate,
    }: {
        organizationId: string;
        onNavigate?: () => void;
    },
) {
    const pathname = usePathname();
    const base = `/admin/organizations/${organizationId}`;

    function renderItems(items: typeof primaryItems) {
        return items.map((item) => {
            const href = item.slug
                ? `${base}/${item.slug}`
                : base;
            const active =
                item.slug === ""
                    ? pathname === base
                    : item.slug === "projects"
                        ? pathname === `${base}/projects`
                          || pathname.startsWith(`${base}/projects/`)
                        : pathname === href;
            const Icon = item.icon;
            return (
                <NavList.Item
                    key={item.slug}
                    href={href}
                    aria-current={active
                        ? "page"
                        : undefined}
                    onClick={onNavigate}
                >
                    <NavList.LeadingVisual>
                        <Icon/>
                    </NavList.LeadingVisual>
                    {item.label}
                </NavList.Item>
            );
        });
    }

    return (
        <NavList aria-label="组织导航">
            {renderItems(primaryItems)}
            <NavList.Divider/>
            {renderItems(governanceItems)}
        </NavList>
    );
}
