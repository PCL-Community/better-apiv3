import { ProjectPage } from "@/components/admin-page";
import { requireServerSession } from "@/infrastructure/auth/server";
import { ApiError } from "@/infrastructure/http/errors";
import { getOrganizationRole } from "@/modules/access/service";
import { getOrganization } from "@/modules/organizations/service";
import {
    getOrganizationProject,
    listProjectChannels,
    listProjectTargets,
} from "@/modules/projects/service";
import { listProjectReleases, listVerifiedArtifacts } from "@/modules/releases/service";
import { getSparkleConfig } from "@/modules/sparkle/service";
import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";

import { SparkleManager } from "./sparkle-manager";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
    const t = await getTranslations("Sparkle");
    return {
        title: t("metaTitle"),
    };
}

export default async function SparklePage(
    {
        params,
    }: {
        params: Promise<{ orgId: string; projectId: string }>;
    },
) {
    const { orgId, projectId } = await params;
    const [session, t, tOrgs, tProjects] = await Promise.all([
        requireServerSession(),
        getTranslations("Sparkle"),
        getTranslations("Orgs"),
        getTranslations("Projects"),
    ]);

    let organization;
    let role;
    let project;
    let channels;
    let targets;
    let releases;
    let artifacts;
    let config;
    try {
        [organization, role, project, channels, targets, releases, artifacts, config] =
            await Promise.all([
                getOrganization(session.user.id, orgId),
                getOrganizationRole(session.user.id, orgId),
                getOrganizationProject(session.user.id, orgId, projectId),
                listProjectChannels(session.user.id, orgId, projectId),
                listProjectTargets(session.user.id, orgId, projectId),
                listProjectReleases(session.user.id, orgId, projectId),
                listVerifiedArtifacts(session.user.id, orgId, projectId),
                getSparkleConfig(session.user.id, orgId, projectId),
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
            <SparkleManager
                organizationId={orgId}
                projectId={projectId}
                projectName={project.name}
                organizationSlug={organization.slug}
                projectSlug={project.slug}
                channels={channels}
                targets={targets}
                releases={releases}
                artifacts={artifacts}
                initialConfig={config}
                canManage={role === "maintainer" || role === "owner"}
            />
        </ProjectPage>
    );
}
