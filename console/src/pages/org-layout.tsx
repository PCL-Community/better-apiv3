import { ErrorState, LoadingState, usePageTitle } from "@/components/page";
import { ApiClientError } from "@/lib/api";
import { organizationQuery } from "@/lib/data";
import { useTranslations } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { useQuery } from "@tanstack/react-query";
import {
    HistoryIcon,
    HomeIcon,
    LayoutGridIcon,
    SettingsIcon,
    ShieldCheckIcon,
    UsersIcon,
} from "lucide-react";
import { NavLink, Outlet, useParams } from "react-router";
import { NotFoundPage } from "./not-found";

const NAV_GROUPS = [
    [
        { to: "", label: "overview", icon: HomeIcon, end: true },
        { to: "projects", label: "projects", icon: LayoutGridIcon },
    ],
    [
        { to: "members", label: "members", icon: UsersIcon },
        { to: "access-rules", label: "accessRules", icon: ShieldCheckIcon },
        { to: "audit", label: "audit", icon: HistoryIcon },
        { to: "settings", label: "orgSettings", icon: SettingsIcon },
    ],
] as const;

export function OrgLayout() {
    const { orgId = "" } = useParams();
    const tOrgs = useTranslations("Orgs");
    const tNav = useTranslations("Nav");
    const { data: org, error, isPending } = useQuery(organizationQuery(orgId));
    usePageTitle(org?.name ?? tOrgs("overviewTitle"));

    if (isPending) {
        return <LoadingState />;
    }
    if (error) {
        if (error instanceof ApiClientError && error.status === 404) {
            return <NotFoundPage />;
        }
        return <ErrorState message={error.message} />;
    }

    const base = `/admin/organizations/${org.id}`;

    return (
        <div className="flex flex-col gap-6 md:min-h-[calc(100svh-104px)] md:flex-row">
            <aside className="md:w-48 md:shrink-0 md:border-r md:pr-4">
                <nav
                    aria-label={tNav("orgNav")}
                    className="flex gap-1 overflow-x-auto pb-1 md:flex-col md:gap-0.5 md:overflow-visible"
                >
                    {NAV_GROUPS.map((group, index) => (
                        <div
                            key={index}
                            className={cn(
                                "flex gap-1 md:flex-col md:gap-0.5",
                                index > 0 && "md:mt-2 md:border-t md:pt-2",
                            )}
                        >
                            {group.map((item) => (
                                <NavLink
                                    key={item.label}
                                    to={item.to ? `${base}/${item.to}` : base}
                                    end={"end" in item ? item.end : false}
                                    className={({ isActive }) =>
                                        cn(
                                            "flex items-center gap-2 rounded-md px-2.5 py-2 text-sm whitespace-nowrap transition-colors",
                                            isActive
                                                ? "bg-muted font-medium text-foreground"
                                                : "text-muted-foreground hover:bg-muted/60 hover:text-foreground",
                                        )
                                    }
                                >
                                    <item.icon className="size-4 shrink-0" />
                                    {tNav(item.label)}
                                </NavLink>
                            ))}
                        </div>
                    ))}
                </nav>
            </aside>

            <div className="min-w-0 flex-1">
                <Outlet />
            </div>
        </div>
    );
}
