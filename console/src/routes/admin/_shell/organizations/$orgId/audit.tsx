import { createFileRoute } from "@tanstack/react-router";
import { useTranslations } from "use-intl";

import { Failure } from "@/app/route-error";
import { auditTrail } from "@/features/organizations/audit";
import { AuditLogViewer } from "@/features/organizations/audit-log-viewer";
import { AdminPage } from "@/layouts/admin-page";

export const Route = createFileRoute("/admin/_shell/organizations/$orgId/audit")({
    errorComponent: Failure,
    loader: async ({ context, params }) => {
        await context.queryClient.infiniteQuery(auditTrail(params.orgId));
    },
    component: Screen,
});

function Screen() {
    const { orgId } = Route.useParams();
    const title = useTranslations("Audit")("title");
    return (
        <>
            <title>{`${title} | better-apiv3`}</title>
            <AdminPage title={title}>
                <AuditLogViewer
                    key={orgId}
                    organizationId={orgId}
                />
            </AdminPage>
        </>
    );
}
