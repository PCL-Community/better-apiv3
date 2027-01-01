import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { useTranslations } from "use-intl";

import { searchFields } from "@/app/navigation";
import { AnnouncementManager } from "@/features/announcements/announcement-manager";
import { announcementFilters, announcements } from "@/features/announcements/queries";
import { AdminPage } from "@/layouts/admin-page";

export const Route = createFileRoute(
    "/admin/_shell/organizations/$orgId/projects/$projectId/announcements/",
)({
    validateSearch: (values: Record<string, unknown>) =>
        searchFields(values, "search", "state", "cursor"),
    loaderDeps: ({ search }) => announcementFilters(search),
    loader: async ({ context, params, deps, location }) => {
        if (context.currentPath() === location.pathname) {
            return;
        }
        await context.queryClient.query(announcements(params, deps));
    },
    component: Screen,
});

function Screen() {
    const { project, organization } = Route.useRouteContext();
    const params = Route.useParams();
    const result = useQuery({
        ...announcements(params, announcementFilters(Route.useSearch())),
        placeholderData: keepPreviousData,
        refetchOnMount: true,
    });
    const title = useTranslations("Announcements")("title");

    return (
        <>
            <title>{`${title} | better-apiv3`}</title>
            <AdminPage title={title}>
                <AnnouncementManager
                    organizationId={params.orgId}
                    projectId={params.projectId}
                    supportedLocaleCount={project.supportedLocales.length}
                    result={result}
                    canManage={organization.role !== "viewer"}
                />
            </AdminPage>
        </>
    );
}
