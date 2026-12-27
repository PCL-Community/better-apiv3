import { ProjectPage } from "@/components/admin-page";
import { requireServerSession } from "@/infrastructure/auth/server";
import { ApiError } from "@/infrastructure/http/errors";
import { getOrganizationRole } from "@/modules/access/service";
import { getBuildProfile } from "@/modules/automation/profile";
import {
    channelSettings,
    currentUpdates,
    hasChannelAutomation,
    releasePlans,
} from "@/modules/automation/service";
import { listStorageMirrors } from "@/modules/mirrors/service";
import { getOrganization } from "@/modules/organizations/service";
import {
    getOrganizationProject,
    listProjectChannels,
    listProjectTargets,
} from "@/modules/projects/service";
import { listRepoConfigs } from "@/modules/repositories/service";
import { getSparkleConfig } from "@/modules/sparkle/service";
import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";

import { publicationAccess, visiblePlans } from "../../automation/access";
import { ChannelView } from "./channel-view";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
    const t = await getTranslations("Channels");
    return {
        title: t("detailMetaTitle"),
    };
}

export default async function ChannelPage(
    {
        params, searchParams,
    }: {
        searchParams: Promise<{ tab?: string }>;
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
    try {
        [organization, role, project, channels] = await Promise.all([
            getOrganization(session.user.id, orgId),
            getOrganizationRole(session.user.id, orgId),
            getOrganizationProject(session.user.id, orgId, projectId),
            listProjectChannels(session.user.id, orgId, projectId),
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
    const access = await publicationAccess(session.user.id, project, role);
    const requested = (
        await searchParams
    ).tab;
    const tab = requested === "history" || (
        requested === "settings" && role !== "viewer"
    )
        ? requested
        : "overview";
    const settings = tab === "settings" && !!access;
    const [rows, targets, plans, updates, deletionRequiresOwner, profile, repositories, sparkle, mirrors] = await Promise.all(
        [
            settings
                ? channelSettings(projectId, channelId)
                : [],
            settings
                ? listProjectTargets(session.user.id, orgId, projectId)
                : [],
            tab === "history"
                ? releasePlans(projectId, { channelId })
                : releasePlans(projectId, { channelId }).limit(4),
            currentUpdates(projectId),
            tab === "settings" && role !== "owner" && (
                !!access
                    ? access.channels.some(item => item.id === channelId)
                    : hasChannelAutomation(channelId)
            ),
            settings && access.owner
                ? getBuildProfile(projectId)
                : null,
            settings && access.owner
                ? listRepoConfigs(session.user.id, orgId, projectId)
                : [],
            settings && access.owner
                ? getSparkleConfig(session.user.id, orgId, projectId)
                : null,
            settings && access.owner
                ? listStorageMirrors(session.user.id, orgId, projectId)
                : [],
        ]);
    const row = rows[0];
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
            <ChannelView
                projectPath={`/admin/organizations/${orgId}/projects/${projectId}`}
                tab={tab}
                profile={profile}
                available={{
                    apt: repositories.some(repo => repo.format === "apt" && repo.enabled),
                    rpm: repositories.some(repo => repo.format === "rpm" && repo.enabled),
                    sparkle: !!sparkle?.enabled,
                    mirrors: mirrors.some(mirror => mirror.enabled),
                }}
                channel={channel}
                editable={role !== "viewer"}
                access={access}
                plans={visiblePlans(access, plans)}
                dashboard={row ?? null}
                targets={targets.filter(target => target.delivery === "direct")}
                deletionRequiresOwner={deletionRequiresOwner}
                canDelete={!deletionRequiresOwner && channels.length > 1 && !plans.length}
                update={updates.find(item => item.channelId === channel.id) ?? null}
            />
        </ProjectPage>
    );
}
