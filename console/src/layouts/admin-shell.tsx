import { BookIcon, ThreeBarsIcon } from "@primer/octicons-react";
import { Dialog, IconButton, LinkButton } from "@primer/react";
import { useMatchRoute, useMatches, useParams } from "@tanstack/react-router";
import React, { useRef, useState } from "react";
import { useTranslations } from "use-intl";

import { FishLogo } from "@/components/fish-logo";
import { FlashProvider } from "@/components/flash";
import { LanguageSwitcher } from "@/components/language-switcher";
import Link from "@/components/router-link";
import { ThemeToggle } from "@/components/theme-toggle";
import type { OrgRole } from "@/features/organizations/roles";
import { ConfirmAction } from "@/features/security/confirm-action";

import { OrgNav } from "./org-nav";
import { OrgSwitcher } from "./org-switcher";
import { ProjectSwitcher } from "./project-switcher";
import { UserMenu } from "./user-menu";

type OrganizationSummary = {
    id: string;
    slug: string;
    name: string;
    role: OrgRole;
};

export function AdminShell({
    user,
    organizations,
    children,
}: {
    user: { name: string; email: string; image?: string | null };
    organizations: OrganizationSummary[];
    children: React.ReactNode;
}) {
    const { orgId: organizationId, projectId } = useParams({ strict: false });
    const matchRoute = useMatchRoute();
    const pending = matchRoute({ to: "/admin/organizations/$orgId", fuzzy: true, pending: true });
    const t = useTranslations("Nav");
    const [mobileNavOpen, setMobileNavOpen] = useState(false);
    const mobileNavButton = useRef<HTMLButtonElement>(null);

    const currentOrganization = organizationId
        ? organizations.find((organization) => organization.id === organizationId)
        : undefined;
    const projectName = useMatches({
        select: (matches) => {
            const match = matches.findLast((item) => "project" in item.context);
            return match && "project" in match.context ? match.context.project.name : undefined;
        },
    });
    const hasOrganizationSidebar = Boolean(currentOrganization && !projectId);

    return (
        <FlashProvider>
            <ConfirmAction organization={currentOrganization?.name} />
            <header className="admin-topbar">
                <div className="admin-topbar-context">
                    <Link
                        href="/admin"
                        className="admin-topbar-brand"
                    >
                        <span
                            className="admin-topbar-brand-icon"
                            aria-hidden="true"
                        >
                            <FishLogo size={18} />
                        </span>
                        <span className="admin-brand-full">better-apiv3</span>
                        <span className="admin-brand-mobile">apiv3</span>
                    </Link>
                    <span
                        className="admin-topbar-separator"
                        aria-hidden="true"
                    >
                        /
                    </span>
                    <OrgSwitcher
                        organizations={organizations}
                        currentOrganizationId={currentOrganization?.id}
                    />
                    {projectId && currentOrganization ? (
                        <>
                            <span
                                className="admin-topbar-separator"
                                aria-hidden="true"
                            >
                                /
                            </span>
                            <ProjectSwitcher
                                organizationId={currentOrganization.id}
                                projectId={projectId}
                                projectName={projectName}
                            />
                        </>
                    ) : null}
                </div>
                <span className="admin-topbar-spacer" />
                <div className="admin-topbar-actions">
                    <div className="admin-topbar-docs">
                        <LinkButton
                            href="/admin/docs"
                            target="_blank"
                            rel="noreferrer"
                            variant="invisible"
                            size="small"
                            leadingVisual={BookIcon}
                        >
                            {t("apiDocs")}
                        </LinkButton>
                    </div>
                    <span
                        className="admin-topbar-divider"
                        aria-hidden="true"
                    />
                    <LanguageSwitcher compact />
                    <ThemeToggle />
                    {hasOrganizationSidebar ? (
                        <div className="admin-mobile-menu">
                            <IconButton
                                ref={mobileNavButton}
                                aria-label={t("navigation")}
                                title={t("navigation")}
                                icon={ThreeBarsIcon}
                                variant="invisible"
                                onClick={() => setMobileNavOpen(true)}
                            />
                        </div>
                    ) : null}
                    <UserMenu
                        key={currentOrganization?.id}
                        user={user}
                        organizationId={currentOrganization?.id}
                    />
                </div>
            </header>

            {hasOrganizationSidebar && currentOrganization ? (
                <div className="admin-org-shell">
                    <aside
                        className="admin-sidebar"
                        inert={pending && pending.orgId !== currentOrganization.id}
                        aria-label={t("orgNav")}
                    >
                        <div className="admin-sidebar-inner">
                            <OrgNav organizationId={currentOrganization.id} />
                        </div>
                    </aside>
                    <main className="admin-org-main">{children}</main>
                </div>
            ) : (
                <main className={projectId ? "admin-project-content" : "admin-content"}>
                    {children}
                </main>
            )}

            {mobileNavOpen && currentOrganization ? (
                <Dialog
                    title={t("orgNav")}
                    width="small"
                    returnFocusRef={mobileNavButton}
                    onClose={() => setMobileNavOpen(false)}
                >
                    <OrgNav
                        organizationId={currentOrganization.id}
                        onNavigate={() => setMobileNavOpen(false)}
                    />
                </Dialog>
            ) : null}
        </FlashProvider>
    );
}
