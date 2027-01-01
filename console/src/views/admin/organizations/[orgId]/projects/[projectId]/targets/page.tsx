import { AdminPage } from "@/components/admin-page";
import { getBuildProfile } from "@/client/releases";
import { loadProject } from "@/client/projects";
import type { ProjectInput } from "@/client/queries";
import { getTranslations } from "@/client/language";
import { TargetManager } from "./target-manager";

export async function load(input: ProjectInput) {
    const [{ orgId, projectId, organization, role, project, targets, assignments }, profile] =
        await Promise.all([
            loadProject(input),
            getBuildProfile(input.queries.read, input.params.projectId),
        ]);
    return {
        title: getTranslations("Targets")("metaTitle"),
        orgId,
        projectId,
        organization,
        role,
        project,
        targets,
        usage: assignments,
        profile,
    };
}

export default function TargetsPage({
    orgId,
    projectId,
    organization,
    role,
    project,
    targets,
    usage,
    profile,
}: Awaited<ReturnType<typeof load>>) {
    const t = getTranslations("Targets");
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
                { label: t("title") },
            ]}
            title={t("title")}
        >
            <TargetManager
                organizationId={orgId}
                projectId={projectId}
                targets={targets.filter((target) => profile?.targetIds.includes(target.id))}
                usage={usage}
                canManage={role === "owner"}
            />
        </AdminPage>
    );
}
