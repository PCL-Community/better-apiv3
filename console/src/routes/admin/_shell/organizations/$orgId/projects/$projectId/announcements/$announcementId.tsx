import { useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { useTranslations } from "use-intl";

import { searchFields } from "@/app/navigation";
import { AnnouncementEditor } from "@/features/announcements/announcement-editor";
import { announcement } from "@/features/announcements/queries";
import { projectChannels } from "@/features/projects/queries";
import { AdminPage } from "@/layouts/admin-page";

export const Route = createFileRoute(
    "/admin/_shell/organizations/$orgId/projects/$projectId/announcements/$announcementId",
)({
    validateSearch: (values: Record<string, unknown>) => searchFields(values, "locale"),
    staticData: { breadcrumb: "announcement" },
    loader: async ({ context: { queryClient }, params }) => {
        await Promise.all([
            queryClient.query(projectChannels(params)),
            queryClient.query(announcement(params, params.announcementId)),
        ]);
    },
    component: Screen,
});

function Screen() {
    const params = Route.useParams();
    const { orgId, projectId, announcementId } = params;
    const {
        organization: { role },
        project,
    } = Route.useRouteContext();
    const { locale } = Route.useSearch();
    const { data: channels } = useSuspenseQuery(projectChannels(params));
    const { data: item } = useSuspenseQuery(announcement(params, announcementId));
    const t = useTranslations("Announcements");
    return (
        <>
            <title>{`${t("editorTitle")} | better-apiv3`}</title>
            <AdminPage title={t("editorTitle")}>
                <AnnouncementEditor
                    key={`${announcementId}:${locale}`}
                    initialLocale={
                        locale && project.supportedLocales.includes(locale)
                            ? locale
                            : project.defaultLocale
                    }
                    organizationId={orgId}
                    projectId={projectId}
                    defaultLocale={project.defaultLocale}
                    supportedLocales={project.supportedLocales}
                    availableChannels={channels.map((channel) => channel.slug)}
                    initialAnnouncement={item}
                    canEdit={role !== "viewer"}
                    canPublish={role === "maintainer" || role === "owner"}
                    canArchive={role === "maintainer" || role === "owner"}
                    canDeleteDraft={role !== "viewer" && item.state === "draft"}
                />
            </AdminPage>
        </>
    );
}
