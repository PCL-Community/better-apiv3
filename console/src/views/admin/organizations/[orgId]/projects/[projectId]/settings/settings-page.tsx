import { AdminPage } from "@/components/admin-page";
import type { ProjectInput } from "@/client/queries";
import { loadProject } from "@/client/projects";
import { getBuildProfile } from "@/client/releases";
import { getTranslations } from "@/client/language";
import { ProjectSettingsForm } from "./project-settings-form";
import { SourceSettings } from "./repository/source-settings";

export async function loadSettings(
    input: ProjectInput,
    page: "general" | "locales" | "repository",
) {
    const { orgId, projectId, organization, role, project, usage } = await loadProject(input);
    const canManage = role === "maintainer" || role === "owner";
    const profile =
        page === "repository" && canManage
            ? await getBuildProfile(input.queries.read, projectId)
            : null;

    return {
        title: getTranslations("Nav")(page),
        orgId,
        projectId,
        organization,
        role,
        project,
        profile,
        page,
        usage: page === "locales" && canManage ? usage : undefined,
    };
}

export default function ProjectSettingsPage({
    orgId,
    projectId,
    organization,
    role,
    project,
    profile,
    page,
    usage,
    title,
}: Awaited<ReturnType<typeof loadSettings>>) {
    const t = getTranslations("ProjectSettings");
    const tOrgs = getTranslations("Orgs");
    const tProjects = getTranslations("Projects");
    const projectPath = `/admin/organizations/${orgId}/projects/${projectId}`;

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
        </AdminPage>
    );
}
