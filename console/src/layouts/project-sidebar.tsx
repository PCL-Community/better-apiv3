import {
    BroadcastIcon,
    DatabaseIcon,
    GearIcon,
    HomeIcon,
    LinkExternalIcon,
    MegaphoneIcon,
    PackageIcon,
    ServerIcon,
    ThreeBarsIcon,
    ZapIcon,
} from "@primer/octicons-react";
import { Button, Dialog, NavList } from "@primer/react";
import { useLocation } from "@tanstack/react-router";
import React, { useRef, useState } from "react";
import { useTranslations } from "use-intl";

import ConsoleLink from "@/components/router-link";

export function ProjectNavList({
    organizationId,
    projectId,
    onNavigate,
}: {
    organizationId: string;
    projectId: string;
    onNavigate?: () => void;
}) {
    const pathname = useLocation({ select: (location) => location.pathname });
    const t = useTranslations("Nav");
    const base = `/admin/organizations/${organizationId}/projects/${projectId}`;

    function item(slug: string, title: string, Icon?: React.ComponentType, nested = true) {
        const href = slug ? `${base}/${slug}` : base;
        const active = pathname === href || (nested && pathname.startsWith(`${href}/`));
        return (
            <NavList.Item
                as={ConsoleLink}
                href={href}
                aria-current={active ? "page" : undefined}
                onClick={onNavigate}
            >
                {Icon && (
                    <NavList.LeadingVisual>
                        <Icon />
                    </NavList.LeadingVisual>
                )}
                {Icon ? title : <span className="project-subnav-label">{title}</span>}
            </NavList.Item>
        );
    }

    return (
        <NavList aria-label={t("projectNav")}>
            {item("", t("overview"), HomeIcon, false)}
            {item("releases", t("versionManagement"), PackageIcon)}
            {item("announcements", t("announcements"), MegaphoneIcon)}
            {item("lobby", t("lobby"), BroadcastIcon)}
            <NavList.Group title={t("distribution")}>
                <NavList.Item defaultOpen={pathname.startsWith(`${base}/repositories`)}>
                    <NavList.LeadingVisual>
                        <ServerIcon />
                    </NavList.LeadingVisual>
                    {t("repositories")}
                    <NavList.SubNav>
                        {item("repositories/apt", "APT")}
                        {item("repositories/rpm", "RPM")}
                    </NavList.SubNav>
                </NavList.Item>
                {item("sparkle", t("sparkle"), ZapIcon)}
                {item("mirrors", t("mirrors"), DatabaseIcon)}
            </NavList.Group>
            <NavList.Group title={t("settings")}>
                <NavList.Item defaultOpen>
                    <NavList.LeadingVisual>
                        <GearIcon />
                    </NavList.LeadingVisual>
                    {t("projectSettings")}
                    <NavList.SubNav>
                        {item("settings", t("general"), undefined, false)}
                        {item("settings/locales", t("locales"))}
                        {item("settings/repository", t("repository"))}
                        {item("targets", t("buildTargets"))}
                        {item("channels", t("releaseChannels"))}
                        {item("settings/signing-keys", t("signingKeys"))}
                        <NavList.Item
                            as={ConsoleLink}
                            href={`/admin/organizations/${organizationId}/members`}
                            target="_blank"
                            rel="noopener noreferrer"
                            onClick={onNavigate}
                        >
                            <span className="project-subnav-label">{t("memberAccess")}</span>
                            <NavList.TrailingVisual>
                                <LinkExternalIcon size={12} />
                            </NavList.TrailingVisual>
                        </NavList.Item>
                    </NavList.SubNav>
                </NavList.Item>
            </NavList.Group>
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
            <ProjectNavList
                organizationId={organizationId}
                projectId={projectId}
            />
        </div>
    );
}

export function ProjectMobileNav({
    organizationId,
    projectId,
}: {
    organizationId: string;
    projectId: string;
}) {
    const t = useTranslations("Nav");
    const [open, setOpen] = useState(false);
    const navButton = useRef<HTMLButtonElement>(null);

    return (
        <>
            <div className="project-mobile-nav">
                <Button
                    ref={navButton}
                    variant="default"
                    size="small"
                    leadingVisual={ThreeBarsIcon}
                    onClick={() => setOpen(true)}
                >
                    {t("projectNav")}
                </Button>
            </div>
            {open ? (
                <Dialog
                    title={t("projectNav")}
                    width="small"
                    returnFocusRef={navButton}
                    onClose={() => setOpen(false)}
                >
                    <ProjectNavList
                        organizationId={organizationId}
                        projectId={projectId}
                        onNavigate={() => setOpen(false)}
                    />
                </Dialog>
            ) : null}
        </>
    );
}
