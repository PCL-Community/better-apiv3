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
import { getProjectRelease, listVerifiedArtifacts } from "@/modules/releases/service";
import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";

import { ReleaseDetailView } from "../release-detail";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
    const t = await getTranslations("Releases");
    return {
        title: t("detailTitle"),
    };
}

export default async function ReleaseDetailPage(
    {
        params,
    }: {
        params: Promise<{
            orgId: string;
            projectId: string;
            releaseId: string
        }>;
    },
) {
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
    let release;
    let targets;
    let channels;
    let baseArtifacts;
    try {
        [organization, role, project, release, targets, channels, baseArtifacts] =
            await Promise.all([
                getOrganization(session.user.id, orgId),
                getOrganizationRole(session.user.id, orgId),
                getOrganizationProject(session.user.id, orgId, projectId),
                getProjectRelease(session.user.id, orgId, projectId, releaseId),
                listProjectTargets(session.user.id, orgId, projectId),
                listProjectChannels(session.user.id, orgId, projectId),
                listVerifiedArtifacts(session.user.id, orgId, projectId),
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
                {
                    label: t("title"),
                    href: `/admin/organizations/${orgId}/projects/${projectId}/releases`,
                },
                { label: release.version },
            ]}
            title={t("detailHeading", { version: release.version })}
        >
            <ReleaseDetailView
                organizationId={orgId}
                projectId={projectId}
                release={release}
                targets={targets}
                channels={channels}
                defaultLocale={project.defaultLocale}
                supportedLocales={project.supportedLocales}
                baseArtifacts={baseArtifacts}
                canManage={role !== "viewer"}
            />
        </ProjectPage>
    );
}
