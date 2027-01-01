import type { ProjectInput } from "@/client/queries";
import { getSparkleConfig, listRepoConfigs } from "@/client/distribution";
import { getTranslations } from "@/client/language";
import { listStorageMirrors } from "@/client/mirrors";
import { notFound } from "@/client/navigation";
import { loadProject } from "@/client/projects";

import {
    channelSettings,
    currentUpdates,
    getBuildProfile,
    hasChannelAutomation,
    releasePlans,
} from "@/client/releases";
import { AdminPage } from "@/components/admin-page";

import { publicationAccess, visiblePlans } from "../../automation/access";
import { ChannelView } from "./channel-view";

export async function load(input: ProjectInput<"channelId">) {
    const {
        account,
        queries: { read },
    } = input;
    const {
        orgId,
        projectId,
        project,
        organization,
        role,
        channels,
        targets: projectTargets,
    } = await loadProject(input);
    const { channelId } = input.params;
    const channel = channels.find((item) => item.id === channelId);
    if (!channel) {
        notFound();
    }
    const access = await publicationAccess(read, account.user.id, project, role);
    const requested = input.searchParams.tab;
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
        settings ? channelSettings(read, projectId, channelId) : [],
        settings ? projectTargets : [],
        tab === "history"
            ? releasePlans(read, projectId, { channelId })
            : releasePlans(read, projectId, { channelId, limit: 4 }),
        currentUpdates(read, projectId),
        tab === "settings"
            && role !== "owner"
            && (access
                ? access.channels.some((item) => item.id === channelId)
                : hasChannelAutomation(read, projectId, channelId)),
        settings && access.owner ? getBuildProfile(read, projectId) : null,
        settings && access.owner ? listRepoConfigs(read, projectId) : [],
        settings && access.owner ? getSparkleConfig(read, projectId) : null,
        settings && access.owner ? listStorageMirrors(read, projectId) : [],
    ]);
    const row = rows[0];

    return {
        title: getTranslations("Channels")("detailMetaTitle"),
        orgId,
        projectId,
        organization,
        project,
        role,
        channels,
        access,
        channel,
        tab,
        profile,
        repositories,
        sparkle,
        mirrors,
        plans,
        row,
        targets,
        deletionRequiresOwner,
        updates,
    } as const;
}

export default function ChannelPage({
    orgId,
    projectId,
    organization,
    project,
    role,
    channels,
    access,
    channel,
    tab,
    profile,
    repositories,
    sparkle,
    mirrors,
    plans,
    row,
    targets,
    deletionRequiresOwner,
    updates,
}: Awaited<ReturnType<typeof load>>) {
    const t = getTranslations("Channels");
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
        </AdminPage>
    );
}
