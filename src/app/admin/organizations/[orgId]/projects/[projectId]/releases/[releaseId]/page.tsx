import { ProjectPage } from "@/components/admin-page";
import { requireServerSession } from "@/infrastructure/auth/server";
import { ApiError } from "@/infrastructure/http/errors";
import { getPublicBaseUrl } from "@/infrastructure/storage/s3";
import { getOrganizationRole } from "@/modules/access/service";
import { listDistributionJobs } from "@/modules/automation/distribution";
import { publicationFiles, publicationHistory, releasePlans } from "@/modules/automation/service";
import { getOrganization } from "@/modules/organizations/service";
import { getOrganizationProject } from "@/modules/projects/service";
import { listReleaseNotes } from "@/modules/publishing/service";
import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { publicationAccess, visiblePlans } from "../../automation/access";
import {
    AutomatedRelease,
    ReleaseActions,
    ReleaseMetadata,
    ReleaseTitle,
} from "../../automation/automated-release";

import { filterSuffix, releaseFilters, type ReleaseQuery } from "../new/release-filters";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
    const t = await getTranslations("Releases");
    return {
        title: t("detailTitle"),
    };
}

export default async function ReleaseDetailPage({
    params,
    searchParams,
}: {
    searchParams: Promise<ReleaseQuery>;
    params: Promise<{
        orgId: string;
        projectId: string;
        releaseId: string;
    }>;
}) {
    const { orgId, projectId, releaseId } = await params;
    const [session, t, tOrgs, tProjects] = await Promise.all([
        requireServerSession(),
        getTranslations("Releases"),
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

    const [access, plans] = await Promise.all([
        publicationAccess(session.user.id, project, role),
        releasePlans(projectId, { id: releaseId }),
    ]);
    const [plan] = visiblePlans(access, plans);
    const listQuery = filterSuffix(releaseFilters(await searchParams));
    if (!plan) {
        notFound();
    }
    const [files, jobs, notes, history] = await Promise.all([
        publicationFiles(projectId, releaseId),
        listDistributionJobs(releaseId),
        listReleaseNotes(session.user.id, orgId, projectId, releaseId),
        access ? publicationHistory(projectId, releaseId) : [],
    ]);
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
                {
                    label: t("title"),
                    href:
                        `/admin/organizations/${orgId}/projects/${projectId}/releases` + listQuery,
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
                baseUrl={getPublicBaseUrl()}
                defaultLocale={project.defaultLocale}
            />
        </ProjectPage>
    );
}
