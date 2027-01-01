import { createFileRoute } from "@tanstack/react-router";
import { useTranslations } from "use-intl";

import { Failure } from "@/app/route-error";
import { AccessRulesManager } from "@/features/organizations/access-rules-manager";
import { accessOptions } from "@/features/organizations/queries";
import { AdminPage } from "@/layouts/admin-page";

export const Route = createFileRoute("/admin/_shell/organizations/$orgId/access-rules")({
    errorComponent: Failure,
    loader: async ({ context, params }) => {
        await context.queryClient.infiniteQuery(accessOptions(params.orgId, { list: "rules" }));
    },
    component: Screen,
});

function Screen() {
    const { organization } = Route.useRouteContext();
    const { orgId } = Route.useParams();
    const t = useTranslations("AccessRules");
    const title = t("title");

    return (
        <>
            <title>{`${title} | better-apiv3`}</title>
            <AdminPage title={title}>
                <AccessRulesManager
                    organizationId={orgId}
                    canManage={organization.role === "owner"}
                />
            </AdminPage>
        </>
    );
}
