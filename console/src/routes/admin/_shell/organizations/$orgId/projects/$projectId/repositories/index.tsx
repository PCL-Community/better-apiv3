import { createFileRoute } from "@tanstack/react-router";

import { prepareRepositories, RepositoryScreen } from "@/features/repositories/repository-screen";

export const Route = createFileRoute(
    "/admin/_shell/organizations/$orgId/projects/$projectId/repositories/",
)({
    shouldReload: ({ cause }) => cause !== "stay",
    loader: ({ params, context }) =>
        prepareRepositories(params, context.organization.role, undefined, false),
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
            settings={false}
        />
    );
}
