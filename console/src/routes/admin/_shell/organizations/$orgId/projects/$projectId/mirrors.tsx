import { useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { useTranslations } from "use-intl";

import { MirrorManager } from "@/features/mirrors/mirror-manager";
import { mirrorOptions } from "@/features/mirrors/queries";
import { hasRequiredRole } from "@/features/organizations/roles";
import { AdminPage } from "@/layouts/admin-page";

export const Route = createFileRoute(
    "/admin/_shell/organizations/$orgId/projects/$projectId/mirrors",
)({
    loader: async ({ context, params }) => {
        await context.queryClient.query(mirrorOptions(params));
    },
    component: Screen,
});

function Screen() {
    const params = Route.useParams();
    const { organization } = Route.useRouteContext();
    const title = useTranslations("Mirrors")("title");
    const { data: mirrors } = useSuspenseQuery(mirrorOptions(params));
    return (
        <>
            <title>{`${title} | better-apiv3`}</title>
            <AdminPage title={title}>
                <MirrorManager
                    key={params.projectId}
                    mirrors={mirrors}
                    canManage={hasRequiredRole(organization.role, "maintainer")}
                />
            </AdminPage>
        </>
    );
}
