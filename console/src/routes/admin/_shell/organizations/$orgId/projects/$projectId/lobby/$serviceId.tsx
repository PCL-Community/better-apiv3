import { useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { useTranslations } from "use-intl";

import { notFound } from "@/app/navigation";
import { credentialOptions, lobbyOptions } from "@/features/lobby/queries";
import { ServiceDetail } from "@/features/lobby/service-detail";
import { hasRequiredRole } from "@/features/organizations/roles";
import { AdminPage } from "@/layouts/admin-page";

export const Route = createFileRoute(
    "/admin/_shell/organizations/$orgId/projects/$projectId/lobby/$serviceId",
)({
    staticData: { breadcrumb: "service" },

    loader: async ({ context, params }) => {
        const { services } = await context.queryClient.query(lobbyOptions(params));
        if (!services.some(({ id }) => id === params.serviceId)) {
            notFound();
        }
        if (hasRequiredRole(context.organization.role, "maintainer")) {
            await context.queryClient.query(credentialOptions(params, params.serviceId));
        }
    },
    component: Screen,
});

function Screen() {
    const scope = Route.useParams();
    const { organization, project } = Route.useRouteContext();
    const title = useTranslations("Lobby")("serviceMetaTitle");
    const {
        data: { health, services },
    } = useSuspenseQuery(lobbyOptions(scope));
    const manage = hasRequiredRole(organization.role, "maintainer");
    const { data: credentials = [] } = useQuery({
        ...credentialOptions(scope, scope.serviceId),
        enabled: manage,
    });
    const service = services.find(({ id }) => id === scope.serviceId) ?? notFound();
    const status = health.services.find(({ slug }) => slug === service.slug) ?? null;
    const heartbeatUrl = `${location.origin}/v3/${organization.slug}/${project.slug}/lobby/services/${service.slug}/heartbeat`;
    return (
        <>
            <title>{`${title} | better-apiv3`}</title>
            <AdminPage title={service.name}>
                <ServiceDetail
                    key={service.id}
                    service={service}
                    credentials={credentials}
                    status={status}
                    heartbeatUrl={heartbeatUrl}
                    canManage={organization.role !== "viewer"}
                    canManageCredentials={manage}
                />
            </AdminPage>
        </>
    );
}
