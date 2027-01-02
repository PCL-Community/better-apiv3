import { PlusIcon } from "@primer/octicons-react";
import { Button } from "@primer/react";
import { useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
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
    const t = useTranslations("Mirrors");
    const title = t("title");
    const { data: mirrors } = useSuspenseQuery(mirrorOptions(params));
    const canManage = hasRequiredRole(organization.role, "maintainer");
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
                            {t("addMirror")}
                        </Button>
                    ) : null
                }
            >
                <MirrorManager
                    key={params.projectId}
                    mirrors={mirrors}
                    canManage={canManage}
                    addOpen={addOpen}
                    setAddOpen={setAddOpen}
                />
            </AdminPage>
        </>
    );
}
