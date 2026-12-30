import { getOrganization, getOrganizationRole, requireAccount } from "@/client/accounts";
import { getSparkleConfig, listRepoConfigs } from "@/client/distribution";
import { getTranslations } from "@/client/language";
import { listStorageMirrors } from "@/client/mirrors";
import { notFound } from "@/client/navigation";
import { getOrganizationProject, listProjectChannels, listProjectTargets } from "@/client/projects";

import {
    channelSettings,
    currentUpdates,
    getBuildProfile,
    hasChannelAutomation,
    releasePlans,
} from "@/client/releases";
import { ProjectPage } from "@/components/admin-page";
import { ApiClientError as ApiError } from "@/lib/api";

import type { Metadata } from "next";

import { publicationAccess, visiblePlans } from "../../automation/access";
import { ChannelView } from "./channel-view";

export async function generateMetadata(): Promise<Metadata> {
    const t = await getTranslations("Channels");
    return {
        title: t("detailMetaTitle"),
    };
}

export default async function ChannelPage({
    params,
    searchParams,
}: {
    searchParams: Promise<{ tab?: string }>;
    params: Promise<{
        orgId: string;
        projectId: string;
        channelId: string;
    }>;
}) {
    const { orgId, projectId, channelId } = await params;
    const [session, t, tOrgs, tProjects] = await Promise.all([
        requireAccount(),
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
            getOrganization(orgId),
            getOrganizationRole(orgId),
            getOrganizationProject(orgId, projectId),
            listProjectChannels(orgId, projectId),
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
    const requested = (await searchParams).tab;
    const tab =
        requested === "history" || (requested === "settings" && role !== "viewer")
            ? requested
            : "overview";
    const settings = tab === "settings" && !!access;
    const [
        rows,
        targets,
        plans,
        updates,
        deletionRequiresOwner,
        profile,
        repositories,
        sparkle,
        mirrors,
    ] = await Promise.all([
        settings ? channelSettings(projectId, channelId) : [],
        settings ? listProjectTargets(orgId, projectId) : [],
        tab === "history"
            ? releasePlans(projectId, { channelId })
            : releasePlans(projectId, { channelId, limit: 4 }),
        currentUpdates(projectId),
        tab === "settings"
            && role !== "owner"
            && (access
                ? access.channels.some((item) => item.id === channelId)
                : hasChannelAutomation(projectId, channelId)),
        settings && access.owner ? getBuildProfile(projectId) : null,
        settings && access.owner ? listRepoConfigs(projectId) : [],
        settings && access.owner ? getSparkleConfig(projectId) : null,
        settings && access.owner ? listStorageMirrors(projectId) : [],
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
                    apt: repositories.some((repo) => repo.format === "apt" && repo.enabled),
                    rpm: repositories.some((repo) => repo.format === "rpm" && repo.enabled),
                    sparkle: !!sparkle?.enabled,
                    mirrors: mirrors.some((mirror) => mirror.enabled),
                }}
                channel={channel}
                editable={role !== "viewer"}
                access={access}
                plans={visiblePlans(access, plans)}
                dashboard={row ?? null}
                targets={targets.filter((target) => target.delivery === "direct")}
                deletionRequiresOwner={deletionRequiresOwner}
                canDelete={!deletionRequiresOwner && channels.length > 1 && !plans.length}
                update={updates.find((item) => item.channelId === channel.id) ?? null}
            />
        </ProjectPage>
    );
}
