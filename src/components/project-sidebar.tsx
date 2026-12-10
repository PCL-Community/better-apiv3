"use client";

import {
    BroadcastIcon,
    DatabaseIcon,
    GearIcon,
    GitBranchIcon,
    HomeIcon,
    KeyIcon,
    MegaphoneIcon,
    PackageIcon,
    ServerIcon,
    TagIcon,
    ThreeBarsIcon,
    ZapIcon,
} from "@primer/octicons-react";
import { Button, Dialog, NavList } from "@primer/react";
import { useTranslations } from "next-intl";
import { usePathname } from "next/navigation";
import { useState } from "react";

type ProjectNavKey =
    | "overview"
    | "targets"
    | "channels"
    | "releases"
    | "sparkle"
    | "repositories"
    | "mirrors"
    | "announcements"
    | "lobby"
    | "projectSettings"
    | "signingKeys";

type NavItem = {
    slug: string;
    key: ProjectNavKey;
    icon: React.ComponentType;
    nested: boolean;
};

const overviewItems: NavItem[] = [
    { slug: "", key: "overview", icon: HomeIcon, nested: false },
];

const deliveryItems: NavItem[] = [
    { slug: "targets", key: "targets", icon: TagIcon, nested: false },
    { slug: "channels", key: "channels", icon: GitBranchIcon, nested: true },
    { slug: "releases", key: "releases", icon: PackageIcon, nested: true },
    { slug: "sparkle", key: "sparkle", icon: ZapIcon, nested: false },
    { slug: "repositories", key: "repositories", icon: ServerIcon, nested: false },
    { slug: "mirrors", key: "mirrors", icon: DatabaseIcon, nested: false },
];

const operationsItems: NavItem[] = [
    { slug: "announcements", key: "announcements", icon: MegaphoneIcon, nested: true },
    { slug: "lobby", key: "lobby", icon: BroadcastIcon, nested: true },
];

const settingsItems: NavItem[] = [
    { slug: "settings", key: "projectSettings", icon: GearIcon, nested: false },
    { slug: "settings/signing-keys", key: "signingKeys", icon: KeyIcon, nested: true },
];

export function ProjectNavList(
    {
        organizationId,
        projectId,
        onNavigate,
    }: {
        organizationId: string;
        projectId: string;
        onNavigate?: () => void;
    },
) {
    const pathname = usePathname();
    const t = useTranslations("Nav");
    const base = `/admin/organizations/${organizationId}/projects/${projectId}`;

    function renderGroup(items: NavItem[]) {
        return items.map((item) => {
            const href = item.slug
                ? `${base}/${item.slug}`
                : base;
            const active =
                item.slug === ""
                    ? pathname === base
                    : item.nested
                        ? pathname === href || pathname.startsWith(`${href}/`)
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
        <NavList aria-label={t("projectNav")}>
            {renderGroup(overviewItems)}
            <NavList.Divider/>
            {renderGroup(deliveryItems)}
            <NavList.Divider/>
            {renderGroup(operationsItems)}
            <NavList.Divider/>
            {renderGroup(settingsItems)}
        </NavList>
    );
}

export function ProjectSidebar({
                                   organizationId,
                                   projectId,
                               }: {
    organizationId: string;
    projectId: string;
}) {
    return (
        <div className="project-sidebar-inner">
            <ProjectNavList organizationId={organizationId} projectId={projectId}/>
        </div>
    );
}

export function ProjectMobileNav(
    {
        organizationId,
        projectId,
    }: {
        organizationId: string;
        projectId: string;
    },
) {
    const t = useTranslations("Nav");
    const [open, setOpen] = useState(false);

    return (
        <>
            <div className="project-mobile-nav">
                <Button
                    variant="default"
                    size="small"
                    leadingVisual={ThreeBarsIcon}
                    onClick={() => setOpen(true)}
                >
                    {t("projectNav")}
                </Button>
            </div>
            {open
                ? (
                    <Dialog title={t("projectNav")} width="small" onClose={() => setOpen(false)}>
                        <ProjectNavList
                            organizationId={organizationId}
                            projectId={projectId}
                            onNavigate={() => setOpen(false)}
                        />
                    </Dialog>
                )
                : null}
        </>
    );
}
