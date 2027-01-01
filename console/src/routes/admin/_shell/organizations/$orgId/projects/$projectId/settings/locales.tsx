import { createFileRoute } from "@tanstack/react-router";

import { ProjectSettingsPage } from "@/features/projects/settings";

export const Route = createFileRoute(
    "/admin/_shell/organizations/$orgId/projects/$projectId/settings/locales",
)({
    staticData: { breadcrumb: "settings" },
    component: Screen,
});

function Screen() {
    const { project, organization } = Route.useRouteContext();
    return (
        <ProjectSettingsPage
            project={project}
            role={organization.role}
            page="locales"
        />
    );
}
