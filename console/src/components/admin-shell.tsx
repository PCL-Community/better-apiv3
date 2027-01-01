import { FlashProvider } from "@/components/admin/flash";
import { ConfirmAction } from "@/components/admin/confirm-action";
import { FishLogo } from "@/components/fish-logo";
import { LanguageSwitcher } from "@/components/language-switcher";
import { OrgNav } from "@/components/org-nav";
import { OrgSwitcher } from "@/components/org-switcher";
import { ThemeToggle } from "@/components/theme-toggle";
import { UserMenu } from "@/components/user-menu";
import type { OrgRole } from "@/modules/access/roles";
import { BookIcon, ThreeBarsIcon } from "@primer/octicons-react";
import { Dialog, IconButton, LinkButton } from "@primer/react";
import { useTranslations } from "use-intl";
import Link from "@/client/link";
import { PagePath, usePathname } from "@/client/navigation";
import React, { useContext, useRef, useState } from "react";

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
    const pathname = useContext(PagePath);
    const targetOrganization = usePathname().match(/^\/admin\/organizations\/([^/]+)/)?.[1];
    const t = useTranslations("Nav");
    const [mobileNavOpen, setMobileNavOpen] = useState(false);
    const mobileNavButton = useRef<HTMLButtonElement>(null);

    const organizationId = pathname.match(/^\/admin\/organizations\/([^/]+)/)?.[1];
    const projectScope = Boolean(pathname.match(/^\/admin\/organizations\/[^/]+\/projects\/[^/]+/));
    const currentOrganization = organizationId
        ? organizations.find((organization) => organization.id === organizationId)
        : undefined;
    const hasOrganizationSidebar = Boolean(currentOrganization && !projectScope);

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
                        inert={targetOrganization !== currentOrganization.id}
                        aria-label={t("orgNav")}
                    >
                        <div className="admin-sidebar-inner">
                            <OrgNav organizationId={currentOrganization.id} />
                        </div>
                    </aside>
                    <main className="admin-org-main">{children}</main>
                </div>
            ) : (
                <main className={projectScope ? "admin-project-content" : "admin-content"}>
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
