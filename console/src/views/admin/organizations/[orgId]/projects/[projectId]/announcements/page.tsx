import { ProjectPage } from "@/components/admin-page";
import { ApiClientError as ApiError } from "@/lib/api";

import { getOrganizationRole, getOrganization } from "@/client/accounts";
import { listProjectAnnouncements } from "@/client/announcements";
import { getOrganizationProject } from "@/client/projects";

import type { Metadata } from "next";
import { getTranslations } from "@/client/language";
import { notFound } from "@/client/navigation";

import { AnnouncementManager } from "./announcement-manager";

export async function generateMetadata(): Promise<Metadata> {
    const t = await getTranslations("Announcements");
    return {
        title: t("title"),
    };
}

export default async function AnnouncementsPage({
    params,
}: {
    params: Promise<{ orgId: string; projectId: string }>;
}) {
    const { orgId, projectId } = await params;
    const [t, tOrgs, tProjects] = await Promise.all([
        getTranslations("Announcements"),
        getTranslations("Orgs"),
        getTranslations("Projects"),
    ]);

    let organization;
    let role;
    let project;
    let announcements;
    try {
        [organization, role, project, announcements] = await Promise.all([
            getOrganization(orgId),
            getOrganizationRole(orgId),
            getOrganizationProject(orgId, projectId),
            listProjectAnnouncements(projectId),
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
                { label: t("title") },
            ]}
            title={t("title")}
        >
            <AnnouncementManager
                organizationId={orgId}
                projectId={projectId}
                defaultLocale={project.defaultLocale}
                supportedLocaleCount={project.supportedLocales.length}
                announcements={announcements}
                canManage={role !== "viewer"}
            />
        </ProjectPage>
    );
}
