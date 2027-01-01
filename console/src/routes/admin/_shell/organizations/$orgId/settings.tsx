import { createFileRoute } from "@tanstack/react-router";
import { useTranslations } from "use-intl";

import { Failure } from "@/app/route-error";
import { OrganizationSettingsForm } from "@/features/organizations/organization-settings-form";
import { AdminPage } from "@/layouts/admin-page";

export const Route = createFileRoute("/admin/_shell/organizations/$orgId/settings")({
    errorComponent: Failure,
    component: Screen,
});

function Screen() {
    const { organization } = Route.useRouteContext();

    const t = useTranslations("OrgSettings");
    const title = t("title");

    return (
        <>
            <title>{`${title} | better-apiv3`}</title>
            <AdminPage title={title}>
                <OrganizationSettingsForm
                    organization={organization}
                    canManage={organization.role === "owner"}
                />
            </AdminPage>
        </>
    );
}
