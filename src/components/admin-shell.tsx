"use client";

import { FlashProvider } from "@/components/admin/flash";
import { OrgNav } from "@/components/org-nav";
import { OrgSwitcher } from "@/components/org-switcher";
import { ThemeToggle } from "@/components/theme-toggle";
import { UserMenu } from "@/components/user-menu";
import type { OrgRole } from "@/modules/access/roles";
import { ThreeBarsIcon } from "@primer/octicons-react";
import { Dialog, IconButton } from "@primer/react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import React, { useState } from "react";

type OrganizationSummary = {
    id: string;
    slug: string;
    name: string;
    role: OrgRole;
};

export function AdminShell(
    {
        user,
        organizations,
        children,
    }: {
        user: { name: string; email: string; image?: string | null };
        organizations: OrganizationSummary[];
        children: React.ReactNode;
    },
) {
    const pathname = usePathname();
    const [mobileNavOpen, setMobileNavOpen] = useState(false);

    const organizationId = pathname.match(/^\/admin\/organizations\/([^/]+)/)?.[1];
    const projectScope = Boolean(
        pathname.match(/^\/admin\/organizations\/[^/]+\/projects\/[^/]+/),
    );
    const currentOrganization = organizationId
        ? organizations.find((organization) => organization.id === organizationId)
        : undefined;
    const hasOrganizationSidebar = Boolean(currentOrganization && !projectScope);

    return (
        <FlashProvider>
            <header className="admin-topbar">
                <div className="admin-topbar-context">
                    <Link href="/admin" className="admin-topbar-brand">
                        <span className="admin-brand-full">better-apiv3</span>
                        <span className="admin-brand-mobile">apiv3</span>
                    </Link>
                    <span className="admin-topbar-separator">/</span>
                    <OrgSwitcher
                        organizations={organizations}
                        currentOrganizationId={currentOrganization?.id}
                    />
                </div>
                <span className="admin-topbar-spacer"/>
                <ThemeToggle/>
                {hasOrganizationSidebar
                    ? (
                        <div className="admin-mobile-menu">
                            <IconButton
                                aria-label="导航"
                                title="导航"
                                icon={ThreeBarsIcon}
                                variant="invisible"
                                onClick={() => setMobileNavOpen(true)}
                            />
                        </div>
                    )
                    : null}
                <UserMenu user={user}/>
            </header>

            {hasOrganizationSidebar && currentOrganization
                ? (
                    <div className="admin-org-shell">
                        <aside className="admin-sidebar" aria-label="组织导航">
                            <div className="admin-sidebar-inner">
                                <OrgNav organizationId={currentOrganization.id}/>
                            </div>
                        </aside>
                        <main className="admin-org-main">{children}</main>
                    </div>
                )
                : (
                    <main className={projectScope
                        ? "admin-project-content"
                        : "admin-content"}>
                        {children}
                    </main>
                )}

            {mobileNavOpen && currentOrganization
                ? (
                    <Dialog title="组织导航" width="small" onClose={() => setMobileNavOpen(false)}>
                        <OrgNav
                            organizationId={currentOrganization.id}
                            onNavigate={() => setMobileNavOpen(false)}
                        />
                    </Dialog>
                )
                : null}
        </FlashProvider>
    );
}
