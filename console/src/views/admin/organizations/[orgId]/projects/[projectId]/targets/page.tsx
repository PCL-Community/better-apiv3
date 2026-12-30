import { ProjectPage } from "@/components/admin-page";
import { ApiClientError as ApiError } from "@/lib/api";

import { getOrganizationRole, getOrganization } from "@/client/accounts";
import { getBuildProfile } from "@/client/releases";
import { getOrganizationProject, listProjectTargets, targetChannels } from "@/client/projects";

import type { Metadata } from "next";
import { getTranslations } from "@/client/language";
import { notFound } from "@/client/navigation";

import { TargetManager } from "./target-manager";

export async function generateMetadata(): Promise<Metadata> {
    const t = await getTranslations("Targets");
    return {
        title: t("metaTitle"),
    };
}

export default async function TargetsPage({
    params,
}: {
    params: Promise<{ orgId: string; projectId: string }>;
}) {
    const { orgId, projectId } = await params;
    const [t, tOrgs, tProjects] = await Promise.all([
        getTranslations("Targets"),
        getTranslations("Orgs"),
        getTranslations("Projects"),
    ]);

    let organization;
    let role;
    let project;
    let targets;
    try {
        [organization, role, project, targets] = await Promise.all([
            getOrganization(orgId),
            getOrganizationRole(orgId),
            getOrganizationProject(orgId, projectId),
            listProjectTargets(orgId, projectId),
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

    const [profile, usage] = await Promise.all([
        getBuildProfile(projectId),
        targetChannels(projectId),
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
            <TargetManager
                organizationId={orgId}
                projectId={projectId}
                targets={targets.filter((target) => profile?.targetIds.includes(target.id))}
                usage={usage}
                canManage={role === "owner"}
            />
        </ProjectPage>
    );
}
