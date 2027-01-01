import { AdminPage } from "@/components/admin-page";
import type { ProjectInput } from "@/client/queries";

import { getProjectAnnouncement } from "@/client/announcements";
import { loadProject } from "@/client/projects";

import { getTranslations } from "@/client/language";

import { AnnouncementEditor } from "./announcement-editor";

export async function load(input: ProjectInput<"announcementId">) {
    const {
        params: { projectId },
        queries: { read },
    } = input;
    const [{ orgId, organization, role, project, channels }, announcement] = await Promise.all([
        loadProject(input),
        getProjectAnnouncement(read, input.params.orgId, projectId, input.params.announcementId),
    ]);
    const { locale } = input.searchParams;
    const defaultTitle = announcement.translations.find(
        (item) => item.locale === project.defaultLocale,
    )?.title;

    return {
        title: getTranslations("Announcements")("editorTitle"),
        orgId,
        projectId,
        organization,
        role,
        project,
        channels,
        announcement,
        locale,
        defaultTitle,
    };
}

export default function AnnouncementPage({
    orgId,
    projectId,
    organization,
    role,
    project,
    channels,
    announcement,
    locale,
    defaultTitle,
}: Awaited<ReturnType<typeof load>>) {
    const t = getTranslations("Announcements");
    const tOrgs = getTranslations("Orgs");
    const tProjects = getTranslations("Projects");

    return (
        <AdminPage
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
        </AdminPage>
    );
}
