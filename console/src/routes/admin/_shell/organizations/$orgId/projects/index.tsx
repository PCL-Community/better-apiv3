import { createFileRoute } from "@tanstack/react-router";
import { useTranslations } from "use-intl";

import { Failure } from "@/app/route-error";
import { organizationProjects } from "@/features/organizations/queries";
import { ProjectCreateDialog } from "@/features/projects/project-create-dialog";
import { ProjectTable } from "@/features/projects/project-table";
import { AdminPage } from "@/layouts/admin-page";

export const Route = createFileRoute("/admin/_shell/organizations/$orgId/projects/")({
    errorComponent: Failure,
    loader: async ({ context, params }) => {
        await context.queryClient.infiniteQuery(organizationProjects(params.orgId));
    },
    component: Screen,
});

function Screen() {
    const { organization } = Route.useRouteContext();
    const { orgId } = Route.useParams();
    const t = useTranslations("Projects");
    const title = t("title");

    const canManage = organization.role !== "viewer";
    return (
        <>
            <title>{`${title} | better-apiv3`}</title>
            <AdminPage
                title={title}
                actions={
                    canManage ? (
                        <ProjectCreateDialog
                            key={orgId}
                            organizationId={orgId}
                            canManage={canManage}
                        />
                    ) : null
                }
            >
                <ProjectTable
                    key={orgId}
                    organizationId={orgId}
                />
            </AdminPage>
        </>
    );
}
