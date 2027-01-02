import { PlusIcon } from "@primer/octicons-react";
import { Button } from "@primer/react";
import { useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { useTranslations } from "use-intl";

import { Failure } from "@/app/route-error";
import { MembersManager } from "@/features/organizations/members-manager";
import { accessOptions } from "@/features/organizations/queries";
import { AdminPage } from "@/layouts/admin-page";

export const Route = createFileRoute("/admin/_shell/organizations/$orgId/members")({
    errorComponent: Failure,
    loader: async ({ context, params }) => {
        await context.queryClient.infiniteQuery(accessOptions(params.orgId, { list: "members" }));
    },
    component: Screen,
});

function Screen() {
    const { organization } = Route.useRouteContext();
    const { orgId } = Route.useParams();
    const t = useTranslations("Members");
    const title = t("title");
    const [addOpen, setAddOpen] = useState(false);
    const canManage = organization.role === "owner";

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
                            {t("addMember")}
                        </Button>
                    ) : null
                }
            >
                <MembersManager
                    key={orgId}
                    organizationId={orgId}
                    canManage={canManage}
                    addOpen={addOpen}
                    setAddOpen={setAddOpen}
                />
            </AdminPage>
        </>
    );
}
