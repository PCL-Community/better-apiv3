import { ProjectPage } from "@/components/admin-page";
import { requireAccount, getOrganizationRole, getOrganization } from "@/client/accounts";
import { ApiClientError as ApiError } from "@/lib/api";

import { draftsFor, releasePlans } from "@/client/releases";
import { getOrganizationProject } from "@/client/projects";

import type { Metadata } from "next";
import { getTranslations } from "@/client/language";
import { notFound } from "@/client/navigation";
import { publicationAccess, visiblePlans } from "../automation/access";
import { ReleaseManager } from "./release-manager";

export async function generateMetadata(): Promise<Metadata> {
    const t = await getTranslations("Releases");
    return {
        title: t("title"),
    };
}

export default async function ReleasesPage({
    params,
}: {
    params: Promise<{
        orgId: string;
        projectId: string;
    }>;
}) {
    const { orgId, projectId } = await params;
    const [session, t, tOrgs, tProjects] = await Promise.all([
        requireAccount(),
        getTranslations("Releases"),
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

    const [access, plans] = await Promise.all([
        publicationAccess(session.user.id, project, role),
        releasePlans(projectId),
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
                { label: t("title") },
            ]}
            title={t("title")}
        >
            <ReleaseManager
                organizationId={orgId}
                projectId={projectId}
                drafts={access ? await draftsFor(projectId) : []}
                access={access}
                plans={visiblePlans(access, plans)}
            />
        </ProjectPage>
    );
}
