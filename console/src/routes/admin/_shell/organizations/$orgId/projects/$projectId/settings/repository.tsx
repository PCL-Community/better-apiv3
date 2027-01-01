import { createFileRoute } from "@tanstack/react-router";

import { hasRequiredRole } from "@/features/organizations/roles";
import { ProjectSettingsPage } from "@/features/projects/settings";
import { releaseOptions } from "@/features/releases/settings";

export const Route = createFileRoute(
    "/admin/_shell/organizations/$orgId/projects/$projectId/settings/repository",
)({
    staticData: { breadcrumb: "settings" },

    loader: async ({ context, params }) => {
        if (hasRequiredRole(context.organization.role, "maintainer")) {
            await context.queryClient.query(releaseOptions(params));
        }
    },
    component: Screen,
});

function Screen() {
    const { project, organization } = Route.useRouteContext();
    return (
        <ProjectSettingsPage
            project={project}
            role={organization.role}
            page="repository"
        />
    );
}
