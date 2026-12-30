import { ProjectPage } from "@/components/admin-page";
import { ApiClientError as ApiError } from "@/lib/api";

import { getOrganizationRole, getOrganization } from "@/client/accounts";
import { listStorageMirrors } from "@/client/mirrors";
import { getOrganizationProject } from "@/client/projects";

import type { Metadata } from "next";
import { getTranslations } from "@/client/language";
import { notFound } from "@/client/navigation";

import { MirrorManager } from "./mirror-manager";

export async function generateMetadata(): Promise<Metadata> {
    const t = await getTranslations("Mirrors");
    return {
        title: t("title"),
    };
}

export default async function MirrorsPage({
    params,
}: {
    params: Promise<{ orgId: string; projectId: string }>;
}) {
    const { orgId, projectId } = await params;
    const [t, tOrgs, tProjects] = await Promise.all([
        getTranslations("Mirrors"),
        getTranslations("Orgs"),
        getTranslations("Projects"),
    ]);

    let organization;
    let role;
    let project;
    let mirrors;
    try {
        [organization, role, project, mirrors] = await Promise.all([
            getOrganization(orgId),
            getOrganizationRole(orgId),
            getOrganizationProject(orgId, projectId),
            listStorageMirrors(projectId),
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
            <MirrorManager
                projectId={projectId}
                mirrors={mirrors}
                canManage={role === "owner" || role === "maintainer"}
            />
        </ProjectPage>
    );
}
