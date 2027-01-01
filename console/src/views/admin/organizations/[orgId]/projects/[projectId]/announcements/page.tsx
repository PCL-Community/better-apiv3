import { AdminPage } from "@/components/admin-page";
import { listProjectAnnouncements } from "@/client/announcements";
import { loadProject } from "@/client/projects";
import { getTranslations } from "@/client/language";
import type { ProjectInput } from "@/client/queries";
import { AnnouncementManager } from "./announcement-manager";

export async function load(input: ProjectInput) {
    const [{ orgId, projectId, organization, project }, announcements] = await Promise.all([
        loadProject(input),
        listProjectAnnouncements(input.queries.read, input.params.projectId),
    ]);

    return {
        title: getTranslations("Announcements")("title"),
        orgId,
        projectId,
        organization,
        project,
        announcements,
    };
}

export default function AnnouncementsPage({
    title,
    orgId,
    projectId,
    organization,
    project,
    announcements,
}: Awaited<ReturnType<typeof load>>) {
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
                { label: title },
            ]}
            title={title}
        >
            <AnnouncementManager
                organizationId={orgId}
                projectId={projectId}
                defaultLocale={project.defaultLocale}
                supportedLocaleCount={project.supportedLocales.length}
                announcements={announcements}
                canManage={organization.role !== "viewer"}
            />
        </AdminPage>
    );
}
