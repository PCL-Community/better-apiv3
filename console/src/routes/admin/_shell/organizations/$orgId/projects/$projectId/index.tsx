import { useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { useTranslations } from "use-intl";

import ProjectOverviewPage from "@/features/projects/overview";
import { projectOverview } from "@/features/projects/queries";

export const Route = createFileRoute("/admin/_shell/organizations/$orgId/projects/$projectId/")({
    staticData: { breadcrumb: "project" },
    loader: async ({ context, params }) => {
        await context.queryClient.query(projectOverview(params));
    },
    component: Screen,
});

function Screen() {
    const { project, organization } = Route.useRouteContext();
    const { data } = useSuspenseQuery(projectOverview(Route.useParams()));
    return (
        <>
            <title>{`${useTranslations("ProjectOverview")("title")} | better-apiv3`}</title>
            <ProjectOverviewPage
                project={project}
                role={organization.role}
                overview={data}
            />
        </>
    );
}
