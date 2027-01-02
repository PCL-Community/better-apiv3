import { CheckIcon, ProjectIcon } from "@primer/octicons-react";
import { ActionList, ActionMenu, Spinner } from "@primer/react";
import { useInfiniteQuery } from "@tanstack/react-query";
import { useLocation } from "@tanstack/react-router";
import { useEffect } from "react";
import { useTranslations } from "use-intl";

import ConsoleLink from "@/components/router-link";
import { organizationProjects } from "@/features/organizations/queries";

export function ProjectSwitcher({
    organizationId,
    projectId,
    projectName,
}: {
    organizationId: string;
    projectId: string;
    projectName?: string;
}) {
    const t = useTranslations("Nav");
    const common = useTranslations("Common");
    const pathname = useLocation({ select: (location) => location.pathname });
    const searchStr = useLocation({ select: (location) => location.searchStr });
    const hash = useLocation({ select: (location) => location.hash });
    const result = useInfiniteQuery(organizationProjects(organizationId));
    const { fetchNextPage, hasNextPage, isFetchingNextPage } = result;

    useEffect(() => {
        if (hasNextPage && !isFetchingNextPage) {
            void fetchNextPage();
        }
    }, [fetchNextPage, hasNextPage, isFetchingNextPage]);

    const projects = result.data?.pages.flatMap((page) => page.items) ?? [];
    const current = `/projects/${projectId}`;

    function projectHref(nextProjectId: string) {
        const nextPath = pathname.replace(current, `/projects/${nextProjectId}`);
        return `${nextPath}${searchStr}${hash}`;
    }

    return (
        <ActionMenu>
            <ActionMenu.Button
                aria-label={t("switchProject")}
                title={t("switchProject")}
                className="admin-org-switcher admin-project-switcher"
                variant="invisible"
            >
                {projectName ?? ""}
            </ActionMenu.Button>
            <ActionMenu.Overlay align="start">
                <ActionList style={{ minWidth: 220, maxHeight: 360, overflowY: "auto" }}>
                    {result.isPending ? (
                        <ActionList.Item disabled>
                            <ActionList.LeadingVisual>
                                <Spinner size="small" />
                            </ActionList.LeadingVisual>
                            {common("loading")}
                        </ActionList.Item>
                    ) : projects.length === 0 ? (
                        <ActionList.Item disabled>{t("noAccessibleProjects")}</ActionList.Item>
                    ) : (
                        projects.map((project) => (
                            <ActionList.LinkItem
                                as={ConsoleLink}
                                key={project.id}
                                href={projectHref(project.id)}
                                active={project.id === projectId}
                            >
                                <ActionList.LeadingVisual>
                                    <ProjectIcon />
                                </ActionList.LeadingVisual>
                                {project.name}
                                {project.id === projectId ? (
                                    <ActionList.TrailingVisual>
                                        <CheckIcon size={12} />
                                    </ActionList.TrailingVisual>
                                ) : null}
                            </ActionList.LinkItem>
                        ))
                    )}
                </ActionList>
            </ActionMenu.Overlay>
        </ActionMenu>
    );
}
