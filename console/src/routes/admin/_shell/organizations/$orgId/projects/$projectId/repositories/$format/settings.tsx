import { createFileRoute } from "@tanstack/react-router";

import { searchFields } from "@/app/navigation";
import { prepareRepositories, RepositoryScreen } from "@/features/repositories/repository-screen";

export const Route = createFileRoute(
    "/admin/_shell/organizations/$orgId/projects/$projectId/repositories/$format/settings",
)({
    validateSearch: (values: Record<string, unknown>) =>
        searchFields(values, "tab", "channel", "q", "state", "cursor"),
    staticData: { breadcrumb: "repository" },
    shouldReload: ({ cause }) => cause !== "stay",
    loader: ({ params, context }) =>
        prepareRepositories(params, context.organization.role, params.format, true),
    component: Screen,
});

function Screen() {
    const { account, organization, project } = Route.useRouteContext();
    const format = Route.useLoaderData();
    return (
        <RepositoryScreen
            key={format ?? "all"}
            session={account}
            organization={organization}
            project={project}
            format={format}
            settings={true}
        />
    );
}
