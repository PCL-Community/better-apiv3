import { useTranslations } from "use-intl";

import type { OrganizationDto } from "@/features/security/accounts";
import { SourceSettings } from "@/features/source/source-settings";
import { AdminPage } from "@/layouts/admin-page";

import { ProjectSettingsForm } from "./project-settings-form";
import type { ProjectDto } from "./queries";

export function ProjectSettingsPage({
    role,
    project,
    page,
}: {
    role: OrganizationDto["role"];
    project: ProjectDto;
    page: "general" | "locales" | "repository";
}) {
    const { id: projectId, organizationId: orgId } = project;
    const title = useTranslations("Nav")(page);
    const projectPath = `/admin/organizations/${orgId}/projects/${projectId}`;

    return (
        <>
            <title>{`${title} | better-apiv3`}</title>
            <AdminPage title={title}>
                <div className="gh-form-page">
                    {page === "repository" ? (
                        <SourceSettings
                            role={role}
                            projectPath={projectPath}
                        />
                    ) : (
                        <ProjectSettingsForm
                            key={project.id + page}
                            project={project}
                            locales={page === "locales"}
                            canManage={
                                role !== "viewer"
                                && (page !== "locales" || role === "maintainer" || role === "owner")
                            }
                        />
                    )}
                </div>
            </AdminPage>
        </>
    );
}
