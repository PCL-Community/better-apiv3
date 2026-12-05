"use client";

import {
    BroadcastIcon,
    DatabaseIcon,
    GearIcon,
    GitBranchIcon,
    HomeIcon,
    MegaphoneIcon,
    PackageIcon,
    TagIcon,
    ThreeBarsIcon,
} from "@primer/octicons-react";
import { Button, Dialog, NavList } from "@primer/react";
import { usePathname } from "next/navigation";
import { useState } from "react";

const items = [
    { slug: "", label: "概览", icon: HomeIcon, nested: false },
    { slug: "targets", label: "目标", icon: TagIcon, nested: false },
    { slug: "channels", label: "频道", icon: GitBranchIcon, nested: false },
    { slug: "releases", label: "版本", icon: PackageIcon, nested: true },
    { slug: "announcements", label: "公告", icon: MegaphoneIcon, nested: true },
    { slug: "lobby", label: "大厅", icon: BroadcastIcon, nested: true },
    { slug: "mirrors", label: "镜像", icon: DatabaseIcon, nested: false },
    { slug: "settings", label: "项目设置", icon: GearIcon, nested: false },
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
    const base = `/admin/organizations/${organizationId}/projects/${projectId}`;

    return (
        <NavList aria-label="项目导航">
            {items.map((item) => {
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
                        {item.label}
                    </NavList.Item>
                );
            })}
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
    const [open, setOpen] = useState(false);

    return (
        <>
            <div className="project-mobile-nav">
                <Button
                    variant="invisible"
                    leadingVisual={ThreeBarsIcon}
                    onClick={() => setOpen(true)}
                >
                    项目导航
                </Button>
            </div>
            {open
                ? (
                    <Dialog title="项目导航" width="small" onClose={() => setOpen(false)}>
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
