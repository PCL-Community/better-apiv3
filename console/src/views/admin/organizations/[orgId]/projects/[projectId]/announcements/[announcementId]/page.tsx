import { ProjectPage } from "@/components/admin-page";
import { ApiClientError as ApiError } from "@/lib/api";

import { getOrganizationRole, getOrganization } from "@/client/accounts";
import { getProjectAnnouncement } from "@/client/announcements";
import { getOrganizationProject, listProjectChannels } from "@/client/projects";

import type { Metadata } from "next";
import { getTranslations } from "@/client/language";
import { notFound } from "@/client/navigation";

import { AnnouncementEditor } from "./announcement-editor";

export async function generateMetadata(): Promise<Metadata> {
    const t = await getTranslations("Announcements");
    return {
        title: t("editorTitle"),
    };
}

export default async function AnnouncementPage({
    params,
    searchParams,
}: {
    params: Promise<{ orgId: string; projectId: string; announcementId: string }>;
    searchParams: Promise<{ locale?: string }>;
}) {
    const [{ orgId, projectId, announcementId }, t, tOrgs, tProjects] = await Promise.all([
        params,
        getTranslations("Announcements"),
        getTranslations("Orgs"),
        getTranslations("Projects"),
    ]);

    let organization;
    let role;
    let project;
    let announcement;
    let channels;
    try {
        [organization, role, project, announcement, channels] = await Promise.all([
            getOrganization(orgId),
            getOrganizationRole(orgId),
            getOrganizationProject(orgId, projectId),
            getProjectAnnouncement(orgId, projectId, announcementId),
            listProjectChannels(orgId, projectId),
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

    const { locale } = await searchParams;
    const defaultTitle = announcement.translations.find(
        (translation) => translation.locale === project.defaultLocale,
    )?.title;

    return (
        <ProjectPage
            organizationId={orgId}
            projectId={projectId}
            breadcrumbs={[
                { label: tOrgs("title"), href: "/admin" },
                { label: organization.name, href: `/admin/organizations/${orgId}` },
                { label: tProjects("title"), href: `/admin/organizations/${orgId}/projects` },
                {
                    label: project.name,
                    href: `/admin/organizations/${orgId}/projects/${projectId}`,
                },
                {
                    label: t("title"),
                    href: `/admin/organizations/${orgId}/projects/${projectId}/announcements`,
                },
                { label: defaultTitle ?? t("untitled") },
            ]}
            title={t("editorTitle")}
        >
            <AnnouncementEditor
                key={locale}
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
                initialAnnouncement={announcement}
                canEdit={role !== "viewer"}
                canPublish={role === "maintainer" || role === "owner"}
                canArchive={role === "maintainer" || role === "owner"}
                canDeleteDraft={role !== "viewer" && announcement.state === "draft"}
            />
        </ProjectPage>
    );
}
