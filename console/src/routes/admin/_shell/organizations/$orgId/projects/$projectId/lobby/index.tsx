import { PlusIcon } from "@primer/octicons-react";
import { Button } from "@primer/react";
import { useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslations } from "use-intl";

import { LobbyManager } from "@/features/lobby/lobby-manager";
import { lobbyOptions } from "@/features/lobby/queries";
import { hasRequiredRole } from "@/features/organizations/roles";
import { AdminPage } from "@/layouts/admin-page";

export const Route = createFileRoute(
    "/admin/_shell/organizations/$orgId/projects/$projectId/lobby/",
)({
    loader: async ({ context, params }) => {
        await context.queryClient.query(lobbyOptions(params));
    },
    component: Screen,
});

function Screen() {
    const scope = Route.useParams();
    const { organization } = Route.useRouteContext();
    const t = useTranslations("Lobby");
    const title = t("title");
    const {
        data: { health, services },
    } = useSuspenseQuery(lobbyOptions(scope));
    const manage = hasRequiredRole(organization.role, "maintainer");
    const canManage = organization.role !== "viewer";
    const [addOpen, setAddOpen] = useState(false);

    return (
        <>
            <title>{`${title} | better-apiv3`}</title>
            <AdminPage
                title={title}
                actions={
                    canManage ? (
                        <Button
                            variant="primary"
                            leadingVisual={PlusIcon}
                            onClick={() => setAddOpen(true)}
                        >
                            {t("addService")}
                        </Button>
                    ) : null
                }
            >
                <LobbyManager
                    key={scope.projectId}
                    organizationId={scope.orgId}
                    projectId={scope.projectId}
                    services={services}
                    health={health}
                    canManage={canManage}
                    canManageCredentials={manage}
                    addOpen={addOpen}
                    setAddOpen={setAddOpen}
                />
            </AdminPage>
        </>
    );
}
