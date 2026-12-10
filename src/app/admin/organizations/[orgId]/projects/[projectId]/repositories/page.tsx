import { ProjectPage } from "@/components/admin-page";
import { requireServerSession } from "@/infrastructure/auth/server";
import { ApiError } from "@/infrastructure/http/errors";
import { getOrganizationRole } from "@/modules/access/service";
import { getOrganization } from "@/modules/organizations/service";
import { getOrganizationProject, listProjectChannels } from "@/modules/projects/service";
import { listRepoConfigs, listRepoPackages } from "@/modules/repositories/service";
import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";

import { RepositoriesManager } from "./repositories-manager";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
    const t = await getTranslations("Repositories");
    return {
        title: t("metaTitle"),
    };
}

export default async function RepositoriesPage(
    {
        params,
    }: {
        params: Promise<{ orgId: string; projectId: string }>;
    },
) {
    const { orgId, projectId } = await params;
    const [session, t, tOrgs, tProjects] = await Promise.all([
        requireServerSession(),
        getTranslations("Repositories"),
        getTranslations("Orgs"),
        getTranslations("Projects"),
    ]);

    let organization;
    let role;
    let project;
    let channels;
    let configs;
    let packages;
    try {
        [organization, role, project, channels, configs, packages] = await Promise.all([
            getOrganization(session.user.id, orgId),
            getOrganizationRole(session.user.id, orgId),
            getOrganizationProject(session.user.id, orgId, projectId),
            listProjectChannels(session.user.id, orgId, projectId),
            listRepoConfigs(session.user.id, orgId, projectId),
            listRepoPackages(session.user.id, orgId, projectId),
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
            <RepositoriesManager
                organizationId={orgId}
                projectId={projectId}
                organizationSlug={organization.slug}
                projectSlug={project.slug}
                channels={channels}
                initialConfigs={configs}
                initialPackages={packages}
                canManage={role === "maintainer" || role === "owner"}
            />
        </ProjectPage>
    );
}
