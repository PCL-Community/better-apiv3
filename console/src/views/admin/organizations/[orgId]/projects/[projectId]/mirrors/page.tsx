import { AdminPage } from "@/components/admin-page";
import type { ProjectInput } from "@/client/queries";

import { listStorageMirrors } from "@/client/mirrors";
import { loadProject } from "@/client/projects";

import { getTranslations } from "@/client/language";

import { MirrorManager } from "./mirror-manager";

export async function load(input: ProjectInput) {
    const {
        params: { projectId },
        queries: { read },
    } = input;
    const [{ orgId, organization, role, project }, mirrors] = await Promise.all([
        loadProject(input),
        listStorageMirrors(read, projectId),
    ]);

    return {
        title: getTranslations("Mirrors")("title"),
        orgId,
        projectId,
        organization,
        role,
        project,
        mirrors,
    };
}

export default function MirrorsPage({
    orgId,
    projectId,
    organization,
    role,
    project,
    mirrors,
}: Awaited<ReturnType<typeof load>>) {
    const t = getTranslations("Mirrors");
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
            <MirrorManager
                projectId={projectId}
                mirrors={mirrors}
                canManage={role === "owner" || role === "maintainer"}
            />
        </AdminPage>
    );
}
