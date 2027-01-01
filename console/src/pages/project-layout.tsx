import { ErrorState, LoadingState, RoleBadge, usePageTitle } from "@/components/page";
import { ApiClientError } from "@/lib/api";
import { organizationQuery, projectSettingsQuery } from "@/lib/data";
import { useTranslations } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { useQuery } from "@tanstack/react-query";
import {
    ArrowLeftIcon,
    ChevronUpIcon,
    HardDriveIcon,
    HomeIcon,
    MegaphoneIcon,
    PackageIcon,
    RadioIcon,
    ServerIcon,
    SettingsIcon,
    SparklesIcon,
} from "lucide-react";
import { Link, NavLink, Outlet, useParams } from "react-router";
import { useState } from "react";
import { NotFoundPage } from "./not-found";

export function ProjectLayout() {
    const { orgId = "", projectId = "" } = useParams();
    const tNav = useTranslations("Nav");
    const tProjects = useTranslations("Projects");
    const tOverview = useTranslations("ProjectOverview");
    const { data: org } = useQuery(organizationQuery(orgId));
    const { data: project, error, isPending } = useQuery(projectSettingsQuery(projectId));
    usePageTitle(project?.name);
    const [repositoriesOpen, setRepositoriesOpen] = useState(true);
    const [settingsOpen, setSettingsOpen] = useState(true);

    if (isPending) {
        return <LoadingState />;
    }
    if (error) {
        if (error instanceof ApiClientError && error.status === 404) {
            return <NotFoundPage />;
        }
        return <ErrorState message={error.message} />;
    }
    if (project.organizationId !== orgId) {
        return <NotFoundPage />;
    }

    const base = `/admin/organizations/${orgId}/projects/${project.id}`;
    const locales = project.locales ?? [];
    const linkClass = ({ isActive }: { isActive: boolean }) =>
        cn(
            "flex items-center gap-2 rounded-md px-2.5 py-1.5 text-sm transition-colors",
            isActive
                ? "bg-muted font-medium text-foreground"
                : "text-muted-foreground hover:bg-muted/60 hover:text-foreground",
        );
    const subLinkClass = ({ isActive }: { isActive: boolean }) =>
        cn(
            "block rounded-md py-1.5 pr-2.5 pl-9 text-sm transition-colors",
            isActive
                ? "bg-muted font-medium text-foreground"
                : "text-muted-foreground hover:bg-muted/60 hover:text-foreground",
        );

    return (
        <div className="-mx-6 -my-6 flex min-h-[calc(100svh-3.5rem)]">
            <aside className="w-60 shrink-0 border-r p-3">
                <Link
                    to={`/admin/organizations/${orgId}/projects`}
                    className="flex items-center gap-2 rounded-md px-2.5 py-1.5 text-sm text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground"
                >
                    <ArrowLeftIcon className="size-4" />
                    {tProjects("backToList")}
                </Link>
                <div className="my-2 border-t" />
                <nav
                    aria-label={tNav("projectNav")}
                    className="flex flex-col"
                >
                    <div className="flex flex-col gap-0.5">
                        <NavLink
                            to={base}
                            end
                            className={linkClass}
                        >
                            <HomeIcon className="size-4 shrink-0" />
                            {tNav("overview")}
                        </NavLink>
                        <NavLink
                            to={`${base}/releases`}
                            className={linkClass}
                        >
                            <PackageIcon className="size-4 shrink-0" />
                            {tNav("versionManagement")}
                        </NavLink>
                        <NavLink
                            to={`${base}/announcements`}
                            className={linkClass}
                        >
                            <MegaphoneIcon className="size-4 shrink-0" />
                            {tNav("announcements")}
                        </NavLink>
                        <NavLink
                            to={`${base}/lobby`}
                            className={linkClass}
                        >
                            <RadioIcon className="size-4 shrink-0" />
                            {tNav("lobby")}
                        </NavLink>
                    </div>

                    <div className="mt-2 border-t pt-2">
                        <div className="px-2.5 pb-1 text-xs text-muted-foreground">
                            {tNav("distribution")}
                        </div>
                        <div className="flex flex-col gap-0.5">
                            <div className="flex items-center">
                                <NavLink
                                    to={`${base}/repositories`}
                                    end
                                    className={(state) => cn(linkClass(state), "flex-1")}
                                >
                                    <ServerIcon className="size-4 shrink-0" />
                                    {tNav("repositories")}
                                </NavLink>
                                <button
                                    type="button"
                                    aria-label={tNav("repositories")}
                                    aria-expanded={repositoriesOpen}
                                    onClick={() => setRepositoriesOpen((open) => !open)}
                                    className="rounded-md p-1.5 text-muted-foreground hover:bg-muted/60 hover:text-foreground"
                                >
                                    <ChevronUpIcon
                                        className={cn(
                                            "size-4 transition-transform",
                                            !repositoriesOpen && "rotate-180",
                                        )}
                                    />
                                </button>
                            </div>
                            {repositoriesOpen ? (
                                <div className="flex flex-col gap-0.5">
                                    <NavLink
                                        to={`${base}/repositories/apt`}
                                        className={subLinkClass}
                                    >
                                        APT
                                    </NavLink>
                                    <NavLink
                                        to={`${base}/repositories/rpm`}
                                        className={subLinkClass}
                                    >
                                        RPM
                                    </NavLink>
                                </div>
                            ) : null}
                            <NavLink
                                to={`${base}/sparkle`}
                                className={linkClass}
                            >
                                <SparklesIcon className="size-4 shrink-0" />
                                {tNav("sparkle")}
                            </NavLink>
                            <NavLink
                                to={`${base}/mirrors`}
                                className={linkClass}
                            >
                                <HardDriveIcon className="size-4 shrink-0" />
                                {tNav("mirrors")}
                            </NavLink>
                        </div>
                    </div>

                    <div className="mt-2 border-t pt-2">
                        <button
                            type="button"
                            aria-expanded={settingsOpen}
                            onClick={() => setSettingsOpen((open) => !open)}
                            className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-sm text-foreground transition-colors hover:bg-muted/60"
                        >
                            <SettingsIcon className="size-4 shrink-0" />
                            {tNav("projectSettings")}
                            <ChevronUpIcon
                                className={cn(
                                    "ml-auto size-4 text-muted-foreground transition-transform",
                                    !settingsOpen && "rotate-180",
                                )}
                            />
                        </button>
                        {settingsOpen ? (
                            <div className="flex flex-col gap-0.5">
                                <NavLink
                                    to={`${base}/settings`}
                                    end
                                    className={subLinkClass}
                                >
                                    {tNav("general")}
                                </NavLink>
                                <NavLink
                                    to={`${base}/settings/locales`}
                                    className={subLinkClass}
                                >
                                    {tNav("locales")}
                                </NavLink>
                                <NavLink
                                    to={`${base}/settings/repository`}
                                    className={subLinkClass}
                                >
                                    {tNav("repository")}
                                </NavLink>
                                <NavLink
                                    to={`${base}/targets`}
                                    className={subLinkClass}
                                >
                                    {tNav("buildTargets")}
                                </NavLink>
                                <NavLink
                                    to={`${base}/channels`}
                                    className={subLinkClass}
                                >
                                    {tNav("releaseChannels")}
                                </NavLink>
                                <NavLink
                                    to={`${base}/settings/signing-keys`}
                                    className={subLinkClass}
                                >
                                    {tNav("signingKeys")}
                                </NavLink>
                            </div>
                        ) : null}
                    </div>
                </nav>
            </aside>

            <div className="min-w-0 flex-1 px-6 py-5">
                <div className="border-b pb-4">
                    <h1 className="text-2xl font-semibold tracking-tight">{project.name}</h1>
                </div>
                <div className="flex flex-wrap items-center gap-3 py-3 text-sm text-muted-foreground">
                    <code className="rounded bg-muted px-1.5 py-0.5 text-xs text-foreground">
                        {project.slug}
                    </code>
                    {project.default_locale ? (
                        <span>
                            {tOverview("metaDefaultLocale")}: {project.default_locale}
                        </span>
                    ) : null}
                    {locales.length > 0 ? (
                        <span>{tOverview("metaLocales", { count: locales.length })}</span>
                    ) : null}
                    <span className="flex items-center gap-1.5">
                        {tOverview("metaRole")}
                        <RoleBadge role={org?.role} />
                    </span>
                </div>

                <div className="pt-1">
                    <Outlet />
                </div>
            </div>
        </div>
    );
}
