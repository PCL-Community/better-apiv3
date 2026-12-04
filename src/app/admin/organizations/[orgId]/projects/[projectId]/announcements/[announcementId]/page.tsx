import { ProjectPage } from "@/components/admin-page";
import { requireServerSession } from "@/infrastructure/auth/server";
import { ApiError } from "@/infrastructure/http/errors";
import { getOrganizationRole } from "@/modules/access/service";
import { getProjectAnnouncement } from "@/modules/announcements/service";
import { getOrganization } from "@/modules/organizations/service";
import { getOrganizationProject, listProjectChannels } from "@/modules/projects/service";
import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { AnnouncementEditor } from "./announcement-editor";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
    title: "公告编辑器",
};

export default async function AnnouncementPage(
    {
        params,
        searchParams,
    }: {
        params: Promise<{ orgId: string; projectId: string; announcementId: string }>;
        searchParams: Promise<{ created?: string }>;
    },
) {
    const [{ orgId, projectId, announcementId }, query] = await Promise.all([
        params,
        searchParams,
    ]);
    const session = await requireServerSession();

    let organization;
    let role;
    let project;
    let announcement;
    let channels;
    try {
        [organization, role, project, announcement, channels] = await Promise.all([
            getOrganization(session.user.id, orgId),
            getOrganizationRole(session.user.id, orgId),
            getOrganizationProject(session.user.id, orgId, projectId),
            getProjectAnnouncement(session.user.id, orgId, projectId, announcementId),
            listProjectChannels(session.user.id, orgId, projectId),
        ]);
    } catch (error) {
        if (error instanceof ApiError && error.status === 404) {
            notFound();
        }
        throw error;
    }

    if (!role) {
        notFound();
    }

    const defaultTitle = announcement.translations.find(
        (translation) => translation.locale === project.defaultLocale,
    )?.title;

    return (
        <ProjectPage
            organizationId={orgId}
            projectId={projectId}
            breadcrumbs={[
                { label: "组织", href: "/admin" },
                { label: organization.name, href: `/admin/organizations/${orgId}` },
                { label: "项目", href: `/admin/organizations/${orgId}/projects` },
                {
                    label: project.name,
                    href: `/admin/organizations/${orgId}/projects/${projectId}`,
                },
                {
                    label: "公告",
                    href: `/admin/organizations/${orgId}/projects/${projectId}/announcements`,
                },
                { label: defaultTitle ?? "未命名公告" },
            ]}
            title="公告编辑器"
        >
            <AnnouncementEditor
                organizationId={orgId}
                projectId={projectId}
                defaultLocale={project.defaultLocale}
                supportedLocales={project.supportedLocales}
                availableChannels={channels.map((channel) => channel.slug)}
                initialAnnouncement={announcement}
                createdNew={query.created === "1"}
                canEdit={role !== "viewer"}
                canPublish={role === "maintainer" || role === "owner"}
                canArchive={role === "maintainer" || role === "owner"}
                canDeleteDraft={role !== "viewer" && announcement.state === "draft"}
            />
        </ProjectPage>
    );
}
