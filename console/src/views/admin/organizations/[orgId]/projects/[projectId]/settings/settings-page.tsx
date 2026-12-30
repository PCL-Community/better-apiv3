import { ProjectPage } from "@/components/admin-page";
import { ApiClientError as ApiError } from "@/lib/api";

import { getOrganizationRole, getOrganization } from "@/client/accounts";
import { getBuildProfile } from "@/client/releases";
import { projectTranslationUsage, getOrganizationProject } from "@/client/projects";
import { getTranslations } from "@/client/language";
import { notFound } from "@/client/navigation";

import { ProjectSettingsForm } from "./project-settings-form";
import { SourceSettings } from "./repository/source-settings";

export default async function ProjectSettingsPage({
    params,
    page,
}: {
    page: "general" | "locales" | "repository";
    params: Promise<{ orgId: string; projectId: string }>;
}) {
    const { orgId, projectId } = await params;
    const [t, tOrgs, tProjects] = await Promise.all([
        getTranslations("ProjectSettings"),
        getTranslations("Orgs"),
        getTranslations("Projects"),
    ]);

    let organization;
    let role;
    let project;
    try {
        [organization, role, project] = await Promise.all([
            getOrganization(orgId),
            getOrganizationRole(orgId),
            getOrganizationProject(orgId, projectId),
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

    const title = (await getTranslations("Nav"))(page);
    const projectPath = `/admin/organizations/${orgId}/projects/${projectId}`;
    const usage =
        page === "locales" && (role === "maintainer" || role === "owner")
            ? await projectTranslationUsage(projectId)
            : undefined;
    const profile =
        page === "repository" && (role === "maintainer" || role === "owner")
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
                { label: t("breadcrumb"), href: `${projectPath}/settings` },
                { label: title },
            ]}
            title={title}
        >
            <div className="gh-form-page">
                {page === "repository" ? (
                    <SourceSettings
                        projectId={project.id}
                        projectPath={projectPath}
                        initial={profile}
                        owner={role === "owner"}
                    />
                ) : (
                    <ProjectSettingsForm
                        key={project.id + page}
                        project={project}
                        locales={page === "locales"}
                        usage={usage}
                        canManage={
                            role !== "viewer"
                            && (page !== "locales" || role === "maintainer" || role === "owner")
                        }
                    />
                )}
            </div>
        </ProjectPage>
    );
}
