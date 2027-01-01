import { createFileRoute, Outlet } from "@tanstack/react-router";

import { Failure } from "@/app/route-error";
import { projectSummary } from "@/features/projects/queries";
import { ProjectFrame } from "@/layouts/project-frame";

export const Route = createFileRoute("/admin/_shell/organizations/$orgId/projects/$projectId")({
    errorComponent: Failure,
    beforeLoad: async ({ context, params }) => {
        const project = await context.queryClient.query(projectSummary(params));
        return { project };
    },
    component: Project,
});

function Project() {
    const { orgId, projectId } = Route.useParams();
    return (
        <ProjectFrame
            key={projectId}
            organizationId={orgId}
            projectId={projectId}
        >
            <Outlet />
        </ProjectFrame>
    );
}
