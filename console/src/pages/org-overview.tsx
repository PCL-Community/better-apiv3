import { Badge } from "@/components/ui/badge";
import { RoleBadge } from "@/components/page";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/skeleton";
import { accessQuery, organizationQuery } from "@/lib/data";
import { useTranslations } from "@/lib/i18n";
import { useQuery } from "@tanstack/react-query";
import {
    ChevronRightIcon,
    FolderKanbanIcon,
    LayoutGridIcon,
    ShieldCheckIcon,
    UsersIcon,
} from "lucide-react";
import { Link, useParams } from "react-router";

export function OrgOverviewPage() {
    const { orgId = "" } = useParams();
    const t = useTranslations("Orgs");
    const tNav = useTranslations("Nav");
    const { data: org } = useQuery(organizationQuery(orgId));
    const { data: access } = useQuery(accessQuery(orgId));

    if (!org) {
        return <Skeleton className="h-32 w-full" />;
    }

    const stats = [
        {
            label: tNav("projects"),
            value: org.projects.length,
            to: `/admin/organizations/${org.id}/projects`,
            icon: LayoutGridIcon,
        },
        {
            label: tNav("members"),
            value: access?.members.length,
            to: `/admin/organizations/${org.id}/members`,
            icon: UsersIcon,
        },
        {
            label: tNav("accessRules"),
            value: access?.rules?.length,
            to: `/admin/organizations/${org.id}/access-rules`,
            icon: ShieldCheckIcon,
        },
    ];

    return (
        <div className="space-y-4">
            <div className="border-b pb-4">
                <h1 className="text-2xl font-semibold tracking-tight">{org.name}</h1>
            </div>
            <div className="flex flex-wrap items-center gap-3 text-sm text-muted-foreground">
                <code className="rounded bg-muted px-1.5 py-0.5 text-xs text-foreground">
                    {org.slug}
                </code>
                <span className="flex items-center gap-1.5">
                    {t("currentRole")}
                    <RoleBadge role={org.role} />
                </span>
                <span>{t("policyVersionValue", { version: org.policy_version })}</span>
            </div>
            <div className="grid gap-4 pt-1 sm:grid-cols-3">
                {stats.map((stat) => (
                    <Link
                        key={stat.label}
                        to={stat.to}
                        className="rounded-lg border p-4 transition-colors hover:bg-muted/40"
                    >
                        <div className="flex items-center justify-between text-sm text-muted-foreground">
                            <span className="flex items-center gap-2">
                                <stat.icon className="size-4" />
                                {stat.label}
                            </span>
                            <ChevronRightIcon className="size-4" />
                        </div>
                        <p className="mt-2 text-2xl font-semibold">{stat.value ?? "—"}</p>
                    </Link>
                ))}
            </div>

            <div className="rounded-lg border">
                <div className="flex items-center justify-between gap-2 border-b px-4 py-3">
                    <div className="flex items-center gap-2">
                        <FolderKanbanIcon className="size-4 text-muted-foreground" />
                        <span className="text-sm font-semibold">{t("recentProjects")}</span>
                        <Badge variant="secondary">{org.projects.length}</Badge>
                    </div>
                    <Link
                        to={`/admin/organizations/${org.id}/projects`}
                        className="text-sm text-link hover:underline"
                    >
                        {t("viewAll")}
                    </Link>
                </div>
                {org.projects.length === 0 ? (
                    <Empty className="border-0 p-6">
                        <EmptyHeader>
                            <EmptyTitle>{t("noProjectsTitle")}</EmptyTitle>
                            <EmptyDescription>{t("noProjectsDesc")}</EmptyDescription>
                        </EmptyHeader>
                    </Empty>
                ) : (
                    <ul className="divide-y">
                        {org.projects.slice(0, 8).map((project) => (
                            <li
                                key={project.id}
                                className="flex flex-wrap items-center justify-between gap-4 px-4 py-3"
                            >
                                <div className="min-w-0 space-y-1">
                                    <Link
                                        to={`/admin/organizations/${org.id}/projects/${project.id}`}
                                        className="font-medium text-link hover:underline"
                                    >
                                        {project.name}
                                    </Link>
                                    <div className="flex items-center gap-2 text-xs text-muted-foreground">
                                        <code className="rounded bg-muted px-1.5 py-0.5">
                                            {project.slug}
                                        </code>
                                        <span>
                                            {t("localeCount", {
                                                count: project.supportedLocales.length,
                                            })}
                                        </span>
                                    </div>
                                </div>
                            </li>
                        ))}
                    </ul>
                )}
            </div>
        </div>
    );
}
