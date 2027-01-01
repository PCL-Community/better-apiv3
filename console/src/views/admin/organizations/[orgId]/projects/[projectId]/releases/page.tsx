import { AdminPage } from "@/components/admin-page";
import type { ProjectInput } from "@/client/queries";

import { draftsFor, releasePlans } from "@/client/releases";
import { loadProject } from "@/client/projects";

import { getTranslations } from "@/client/language";
import { publicationAccess, visiblePlans } from "../automation/access";
import { ReleaseManager } from "./release-manager";

export async function load(input: ProjectInput) {
    const {
        account,
        queries: { read },
    } = input;
    const { orgId, projectId, project, organization, role } = await loadProject(input);
    const [access, plans] = await Promise.all([
        publicationAccess(read, account.user.id, project, role),
        releasePlans(read, projectId),
    ]);
    const drafts = access ? await draftsFor(read, projectId) : [];

    return {
        title: getTranslations("Releases")("title"),
        orgId,
        projectId,
        organization,
        project,
        access,
        plans,
        drafts,
    };
}

export default function ReleasesPage({
    orgId,
    projectId,
    organization,
    project,
    access,
    plans,
    drafts,
}: Awaited<ReturnType<typeof load>>) {
    const t = getTranslations("Releases");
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
            <ReleaseManager
                organizationId={orgId}
                projectId={projectId}
                drafts={drafts}
                access={access}
                plans={visiblePlans(access, plans)}
            />
        </AdminPage>
    );
}
