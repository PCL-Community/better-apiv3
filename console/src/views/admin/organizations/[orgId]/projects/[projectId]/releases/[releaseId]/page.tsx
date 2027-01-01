import { AdminPage } from "@/components/admin-page";
import type { ProjectInput } from "@/client/queries";

import {
    listDistributionJobs,
    publicationFiles,
    publicationHistory,
    releasePlans,
    listReleaseNotes,
} from "@/client/releases";
import { loadProject } from "@/client/projects";

import { getTranslations } from "@/client/language";
import { notFound } from "@/client/navigation";
import { publicationAccess, visiblePlans } from "../../automation/access";
import {
    AutomatedRelease,
    ReleaseActions,
    ReleaseMetadata,
    ReleaseTitle,
} from "../../automation/automated-release";

import { filterSuffix, releaseFilters } from "../new/release-filters";

export async function load(input: ProjectInput<"releaseId">) {
    const {
        account,
        queries: { read },
    } = input;
    const { orgId, projectId, project, organization, role } = await loadProject(input);
    const { releaseId } = input.params;
    const [access, plans] = await Promise.all([
        publicationAccess(read, account.user.id, project, role),
        releasePlans(read, projectId, { id: releaseId }),
    ]);
    const [plan] = visiblePlans(access, plans);
    if (!plan) {
        notFound();
    }

    const listQuery = filterSuffix(releaseFilters(input.searchParams));
    const [files, jobs, notes, history] = await Promise.all([
        publicationFiles(read, projectId, releaseId),
        listDistributionJobs(read, projectId, releaseId),
        listReleaseNotes(read, projectId, releaseId),
        access ? publicationHistory(read, projectId, releaseId) : [],
    ]);
    const publicBase = account.publicBase;

    return {
        title: getTranslations("Releases")("detailTitle"),
        orgId,
        projectId,
        organization,
        project,
        access,
        plan,
        listQuery,
        files,
        jobs,
        notes,
        history,
        publicBase,
    };
}

export default function ReleasePage({
    orgId,
    projectId,
    organization,
    project,
    access,
    plan,
    listQuery,
    files,
    jobs,
    notes,
    history,
    publicBase,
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
                {
                    label: t("title"),
                    href: `/admin/organizations/${orgId}/projects/${projectId}/releases${listQuery}`,
                },
                { label: plan.version },
            ]}
            title={<ReleaseTitle plan={plan} />}
            description={
                <ReleaseMetadata
                    plan={plan}
                    project={project}
                />
            }
            actions={
                plan.state !== "failed" && (
                    <ReleaseActions
                        plan={plan}
                        access={access}
                    />
                )
            }
        >
            <AutomatedRelease
                plan={plan}
                access={access}
                files={files}
                jobs={
                    access
                        ? jobs
                        : jobs.map((job) => ({ ...job, error: null, publicationId: null }))
                }
                history={history}
                notes={notes}
                baseUrl={publicBase || location.origin}
                defaultLocale={project.defaultLocale}
            />
        </AdminPage>
    );
}
