import { ProjectPage } from "@/components/admin-page";
import { requireServerSession } from "@/infrastructure/auth/server";
import { getDb } from "@/infrastructure/db";
import { ApiError } from "@/infrastructure/http/errors";
import { getOrganizationRole } from "@/modules/access/service";
import { getBuildProfile } from "@/modules/automation/profile";
import { getOrganization } from "@/modules/organizations/service";
import { projectTranslationUsage } from "@/modules/projects/queries";
import { getOrganizationProject } from "@/modules/projects/service";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";

import { ProjectSettingsForm } from "./project-settings-form";
import { SourceSettings } from "./repository/source-settings";

export default async function ProjectSettingsPage(
    {
        params, page,
    }: {
        page: "general" | "locales" | "repository";
        params: Promise<{ orgId: string; projectId: string }>;
    },
) {
    const { orgId, projectId } = await params;
    const [session, t, tOrgs, tProjects] = await Promise.all([
        requireServerSession(),
        getTranslations("ProjectSettings"),
        getTranslations("Orgs"),
        getTranslations("Projects"),
    ]);

    let organization;
    let role;
    let project;
    try {
        [organization, role, project] = await Promise.all([
            getOrganization(session.user.id, orgId),
            getOrganizationRole(session.user.id, orgId),
            getOrganizationProject(session.user.id, orgId, projectId),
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

    const title = (
        await getTranslations("Nav")
    )(page);
    const projectPath = "/admin/organizations/" + orgId + "/projects/" + projectId;
    const usage = page === "locales" && (
        role === "maintainer" || role === "owner"
    )
        ? await projectTranslationUsage(getDb(), projectId)
        : undefined;
    const profile = page === "repository" && (
        role === "maintainer" || role === "owner"
    )
        ? await getBuildProfile(projectId)
        : null;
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
                { label: t("breadcrumb"), href: projectPath + "/settings" },
                { label: title },
            ]}
            title={title}
        >
            <div className="gh-form-page">
                {page === "repository"
                    ? (
                        <SourceSettings projectPath={projectPath} initial={profile}
                                        owner={role === "owner"}/>
                    )
                    : (
                        <ProjectSettingsForm key={project.id + page} project={project}
                                             locales={page === "locales"} usage={usage}
                                             canManage={role !== "viewer" && (
                                                 page !== "locales" || role === "maintainer" || role
                                                 === "owner"
                                             )}/>
                    )}
            </div>
        </ProjectPage>
    );
}
