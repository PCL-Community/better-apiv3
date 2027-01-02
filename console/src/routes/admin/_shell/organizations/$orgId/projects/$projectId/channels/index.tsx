import { PlusIcon } from "@primer/octicons-react";
import { Button } from "@primer/react";
import { useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslations } from "use-intl";

import { ChannelManager } from "@/features/channels/channel-manager";
import { projectChannels } from "@/features/projects/queries";
import { publicationAccess } from "@/features/releases/access";
import { currentUpdates, releaseOptions } from "@/features/releases/settings";
import { AdminPage } from "@/layouts/admin-page";

export const Route = createFileRoute(
    "/admin/_shell/organizations/$orgId/projects/$projectId/channels/",
)({
    loader: async ({ context: { queryClient }, params }) => {
        await Promise.all([
            queryClient.query(projectChannels(params)),
            queryClient.query(releaseOptions(params)),
        ]);
    },
    component: Screen,
});

function Screen() {
    const params = Route.useParams();
    const { project, organization, account } = Route.useRouteContext();
    const t = useTranslations("Channels");
    const { data: channels } = useSuspenseQuery(projectChannels(params));
    const { data: settings } = useSuspenseQuery(releaseOptions(params));
    const canManage = organization.role !== "viewer";
    const [createOpen, setCreateOpen] = useState(false);

    return (
        <>
            <title>{`${t("metaTitle")} | better-apiv3`}</title>
            <AdminPage
                title={t("title")}
                actions={
                    canManage ? (
                        <Button
                            variant="primary"
                            leadingVisual={PlusIcon}
                            onClick={() => setCreateOpen(true)}
                        >
                            {t("newChannel")}
                        </Button>
                    ) : null
                }
            >
                <ChannelManager
                    organizationId={params.orgId}
                    projectId={params.projectId}
                    channels={channels}
                    access={publicationAccess(
                        settings,
                        account.user.id,
                        project,
                        organization.role,
                    )}
                    updates={currentUpdates(settings)}
                    canManage={canManage}
                    createOpen={createOpen}
                    setCreateOpen={setCreateOpen}
                />
            </AdminPage>
        </>
    );
}
