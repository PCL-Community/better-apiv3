import { Breadcrumbs } from "@primer/react";
import { useMatches } from "@tanstack/react-router";
import { useTranslations } from "use-intl";

import ConsoleLink from "@/components/router-link";
import { filterSuffix, releaseFilters } from "@/features/releases/filters";

export type BreadcrumbItem = {
    label: string;
    href?: string;
};

declare module "@tanstack/react-router" {
    interface StaticDataRouteOption {
        breadcrumb?:
            | "organization"
            | "project"
            | "newRelease"
            | "release"
            | "announcement"
            | "service"
            | "channel"
            | "settings"
            | "repositories"
            | "repository";
    }
}

export function useBreadcrumbs(): BreadcrumbItem[] {
    const t = useTranslations();
    const match = useMatches({ select: (matches) => matches.at(-1) });
    if (!match || !("organization" in match.context)) {
        return [];
    }

    const {
        context,
        staticData: { breadcrumb },
    } = match;
    const org = context.organization;
    const base = `/admin/organizations/${org.id}`;
    const items: BreadcrumbItem[] = [{ label: t("Orgs.title"), href: "/admin" }];
    if (breadcrumb === "organization") {
        return items;
    }

    items.push({ label: org.name, href: base });
    if (!("project" in context)) {
        return items;
    }

    const path = `${base}/projects/${context.project.id}`;
    items.push({ label: t("Projects.title"), href: `${base}/projects` });
    if (breadcrumb === "project") {
        return items;
    }

    items.push({ label: context.project.name, href: path });
    switch (breadcrumb) {
        case "channel":
            items.push({ label: t("Channels.title"), href: `${path}/channels` });
            break;
        case "service":
            items.push({ label: t("Lobby.title"), href: `${path}/lobby` });
            break;
        case "announcement":
            items.push({ label: t("Announcements.title"), href: `${path}/announcements` });
            break;
        case "release":
        case "newRelease": {
            const search = match.search;
            const filter =
                breadcrumb === "newRelease"
                    ? {
                          ...search,
                          channel: "filterChannel" in search ? search.filterChannel : undefined,
                      }
                    : search;
            items.push({
                label: t(breadcrumb === "newRelease" ? "Nav.releases" : "Releases.title"),
                href: `${path}/releases${filterSuffix(releaseFilters(filter))}`,
            });
            break;
        }
        case "settings":
            items.push({ label: t("ProjectSettings.breadcrumb"), href: `${path}/settings` });
            break;
        case "repositories":
        case "repository":
            items.push({ label: t("Repositories.title"), href: `${path}/repositories` });
            if (breadcrumb === "repository" && "format" in match.params) {
                const { format } = match.params;
                items.push({ label: format.toUpperCase(), href: `${path}/repositories/${format}` });
            }
    }

    return items;
}

export function PageBreadcrumbs({ items }: { items: BreadcrumbItem[] }) {
    return (
        <Breadcrumbs
            overflow="wrap"
            className="admin-breadcrumbs"
        >
            {items.map((item, index) => (
                <Breadcrumbs.Item
                    as={ConsoleLink}
                    key={`${item.label}-${index}`}
                    {...(item.href ? { href: item.href } : {})}
                >
                    {item.label}
                </Breadcrumbs.Item>
            ))}
        </Breadcrumbs>
    );
}
