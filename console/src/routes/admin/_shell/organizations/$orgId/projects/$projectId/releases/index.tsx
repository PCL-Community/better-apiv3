import { createFileRoute } from "@tanstack/react-router";
import { useTranslations } from "use-intl";

import { searchFields } from "@/app/navigation";
import { hasRequiredRole } from "@/features/organizations/roles";
import { releaseFilters } from "@/features/releases/filters";
import { releaseList } from "@/features/releases/list";
import { ReleaseManager } from "@/features/releases/release-manager";
import { AdminPage } from "@/layouts/admin-page";

export const Route = createFileRoute(
    "/admin/_shell/organizations/$orgId/projects/$projectId/releases/",
)({
    validateSearch: (values: Record<string, unknown>) =>
        searchFields(values, "q", "state", "channel", "cursor"),
    loaderDeps: ({ search }) => releaseFilters(search),
    loader: async ({ context, params, deps, location }) => {
        if (context.currentPath() === location.pathname) {
            return;
        }
        await context.queryClient.query(releaseList(params, deps));
    },
    component: Screen,
});

function Screen() {
    const { organization } = Route.useRouteContext();
    const title = useTranslations("Releases")("title");
    return (
        <AdminPage title={title}>
            <title>{`${title} | better-apiv3`}</title>
            <ReleaseManager
                scope={Route.useParams()}
                filters={releaseFilters(Route.useSearch())}
                canManage={hasRequiredRole(organization.role, "maintainer")}
            />
        </AdminPage>
    );
}
