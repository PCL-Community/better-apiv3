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
import { useTranslations } from "next-intl";
import { usePathname } from "next/navigation";
import React from "react";

type OrgNavKey = "overview" | "projects" | "members" | "accessRules" | "audit" | "orgSettings";

const primaryItems: Array<{ slug: string; key: OrgNavKey; icon: React.ComponentType }> = [
    { slug: "", key: "overview", icon: HomeIcon },
    { slug: "projects", key: "projects", icon: ProjectIcon },
];

const governanceItems: Array<{ slug: string; key: OrgNavKey; icon: React.ComponentType }> = [
    { slug: "members", key: "members", icon: PeopleIcon },
    { slug: "access-rules", key: "accessRules", icon: ShieldLockIcon },
    { slug: "audit", key: "audit", icon: HistoryIcon },
    { slug: "settings", key: "orgSettings", icon: GearIcon },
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
    const t = useTranslations("Nav");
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
                    {t(item.key)}
                </NavList.Item>
            );
        });
    }

    return (
        <NavList aria-label={t("orgNav")}>
            {renderItems(primaryItems)}
            <NavList.Divider/>
            {renderItems(governanceItems)}
        </NavList>
    );
}
