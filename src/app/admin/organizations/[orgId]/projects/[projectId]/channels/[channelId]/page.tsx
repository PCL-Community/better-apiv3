import { ProjectPage } from "@/components/admin-page";
import { requireServerSession } from "@/infrastructure/auth/server";
import { ApiError } from "@/infrastructure/http/errors";
import { getOrganizationRole } from "@/modules/access/service";
import { getOrganization } from "@/modules/organizations/service";
import { getOrganizationProject, listProjectChannels } from "@/modules/projects/service";
import { listChannelDeployments } from "@/modules/publishing/service";
import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";

import { ChannelDeploymentsView } from "./channel-deployments-view";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
    const t = await getTranslations("Channels");
    return {
        title: t("detailMetaTitle"),
    };
}

export default async function ChannelDeploymentsPage(
    {
        params,
    }: {
        params: Promise<{
            orgId: string;
            projectId: string;
            channelId: string
        }>;
    },
) {
    const { orgId, projectId, channelId } = await params;
    const [session, t, tOrgs, tProjects] = await Promise.all([
        requireServerSession(),
        getTranslations("Channels"),
        getTranslations("Orgs"),
        getTranslations("Projects"),
    ]);
    let organization;
    let role;
    let project;
    let channels;
    let deployments;
    try {
        [organization, role, project, channels, deployments] = await Promise.all([
            getOrganization(session.user.id, orgId),
            getOrganizationRole(session.user.id, orgId),
            getOrganizationProject(session.user.id, orgId, projectId),
            listProjectChannels(session.user.id, orgId, projectId),
            listChannelDeployments(session.user.id, orgId, projectId, channelId),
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
    const channel = channels.find((item) => item.id === channelId);
    if (!channel) {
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
                    href: `/admin/organizations/${orgId}/projects/${projectId}/channels`,
                },
                { label: channel.name },
            ]}
            title={channel.name}
        >
            <ChannelDeploymentsView
                organizationId={orgId}
                projectId={projectId}
                channel={channel}
                deployments={deployments}
                canManage={role === "maintainer" || role === "owner"}
            />
        </ProjectPage>
    );
}
