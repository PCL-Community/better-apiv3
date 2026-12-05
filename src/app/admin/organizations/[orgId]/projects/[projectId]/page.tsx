import { ProjectPage } from "@/components/admin-page";
import { CreateAnnouncementButton } from "@/components/admin/create-announcement-button";
import { EmptyState } from "@/components/admin/empty-state";
import { StatCard } from "@/components/admin/stat-card";
import { requireServerSession } from "@/infrastructure/auth/server";
import { ApiError } from "@/infrastructure/http/errors";
import { getOrganizationRole } from "@/modules/access/service";
import { listProjectAnnouncements } from "@/modules/announcements/service";
import { listLobbyServices } from "@/modules/lobby/service";
import { listStorageMirrors } from "@/modules/mirrors/service";
import { getOrganization } from "@/modules/organizations/service";
import {
    getOrganizationProject,
    listProjectChannels,
    listProjectTargets,
} from "@/modules/projects/service";
import {
    BroadcastIcon,
    DatabaseIcon,
    GitBranchIcon,
    MegaphoneIcon,
    TagIcon,
} from "@primer/octicons-react";
import { CounterLabel, Label, Link } from "@primer/react";
import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
    const t = await getTranslations("ProjectOverview");
    return {
        title: t("title"),
    };
}

export default async function ProjectOverviewPage(
    {
        params,
    }: {
        params: Promise<{ orgId: string; projectId: string }>;
    },
) {
    const { orgId, projectId } = await params;
    const [session, t, tOrgs, tProjects] = await Promise.all([
        requireServerSession(),
        getTranslations("ProjectOverview"),
        getTranslations("Orgs"),
        getTranslations("Projects"),
    ]);

    let organization;
    let role;
    let project;
    let targets;
    let channels;
    let announcements;
    let services;
    let mirrors;
    try {
        [organization, role, project, targets, channels, announcements, services, mirrors] =
            await Promise.all([
                getOrganization(session.user.id, orgId),
                getOrganizationRole(session.user.id, orgId),
                getOrganizationProject(session.user.id, orgId, projectId),
                listProjectTargets(session.user.id, orgId, projectId),
                listProjectChannels(session.user.id, orgId, projectId),
                listProjectAnnouncements(session.user.id, orgId, projectId),
                listLobbyServices(session.user.id, orgId, projectId),
                listStorageMirrors(session.user.id, orgId, projectId),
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

    const STATE_LABELS: Record<string, string> = {
        draft: t("stateDraft"),
        published: t("statePublished"),
        archived: t("stateArchived"),
    };

    const published = announcements.filter((announcement) => announcement.state === "published");
    const projectBase = `/admin/organizations/${orgId}/projects/${projectId}`;

    return (
        <ProjectPage
            organizationId={orgId}
            projectId={projectId}
            breadcrumbs={[
                { label: tOrgs("title"), href: "/admin" },
                { label: organization.name, href: `/admin/organizations/${orgId}` },
                { label: tProjects("title"), href: `/admin/organizations/${orgId}/projects` },
                { label: project.name },
            ]}
            title={project.name}
            actions={
                <>
                    {role !== "viewer"
                        ? (
                            <CreateAnnouncementButton organizationId={orgId} projectId={projectId}/>
                        )
                        : null}
                </>
            }
        >
            <div style={{ display: "grid", gap: 16 }}>
                <div className="stat-grid">
                    <StatCard
                        label={t("statTargets")}
                        value={targets.length}
                        href={`${projectBase}/targets`}
                        icon={TagIcon}
                    />
                    <StatCard
                        label={t("statChannels")}
                        value={channels.length}
                        href={`${projectBase}/channels`}
                        icon={GitBranchIcon}
                    />
                    <StatCard
                        label={t("statPublishedAnnouncements")}
                        value={published.length}
                        href={`${projectBase}/announcements`}
                        icon={MegaphoneIcon}
                    />
                    <StatCard
                        label={t("statLobbyServices")}
                        value={services.length}
                        href={`${projectBase}/lobby`}
                        icon={BroadcastIcon}
                    />
                    <StatCard
                        label={t("statMirrors")}
                        value={mirrors.length}
                        href={`${projectBase}/mirrors`}
                        icon={DatabaseIcon}
                    />
                </div>

                <div className="overview-split">
                    <section className="gh-box">
                        <div className="gh-box-header">
                            <span className="gh-box-title">
                                <GitBranchIcon size={16}/>
                                <span>{t("channelsHeading")}</span>
                                <CounterLabel>{channels.length}</CounterLabel>
                            </span>
                            <Link href={`${projectBase}/channels`} style={{ fontSize: 12 }}>
                                {t("manageChannels")}
                            </Link>
                        </div>
                        {channels.length === 0
                            ? (
                                <EmptyState variant="plain" title={t("noChannels")}/>
                            )
                            : (
                                <div className="gh-box-list">
                                    {channels.map((channel) => (
                                        <div
                                            key={channel.id}
                                            className="gh-box-row gh-box-row-interactive"
                                        >
                                            <span style={{
                                                display: "inline-flex",
                                                alignItems: "center",
                                                gap: 8,
                                                minWidth: 0,
                                            }}>
                                                <Link
                                                    href={`${projectBase}/channels/${channel.id}`}
                                                    style={{ fontWeight: 600 }}
                                                >
                                                    {channel.name}
                                                </Link>
                                                <code className="gh-code">{channel.slug}</code>
                                            </span>
                                            <Label variant={channel.currentDeploymentId
                                                ? "success"
                                                : "secondary"}>
                                                {channel.currentDeploymentId
                                                    ? t("deployed")
                                                    : t("notDeployed")}
                                            </Label>
                                        </div>
                                    ))}
                                </div>
                            )}
                    </section>

                    <section className="gh-box">
                        <div className="gh-box-header">
                            <span className="gh-box-title">
                                <MegaphoneIcon size={16}/>
                                <span>{t("recentAnnouncements")}</span>
                                <CounterLabel>{announcements.length}</CounterLabel>
                            </span>
                            <Link href={`${projectBase}/announcements`} style={{ fontSize: 12 }}>
                                {t("viewAll")}
                            </Link>
                        </div>
                        {announcements.length === 0
                            ? (
                                <EmptyState variant="plain" title={t("noAnnouncements")}/>
                            )
                            : (
                                <div className="gh-box-list">
                                    {announcements.slice(0, 4).map((announcement) => {
                                        const title = announcement.translations.find(
                                            (translation) => translation.locale
                                                             === project.defaultLocale,
                                        )?.title;
                                        return (
                                            <div
                                                key={announcement.id}
                                                className="gh-box-row gh-box-row-interactive"
                                            >
                                                <Link
                                                    href={`${projectBase}/announcements/${announcement.id}`}
                                                    style={{ fontWeight: 500, minWidth: 0 }}
                                                >
                                                    {title ?? t("missingDefaultContent")}
                                                </Link>
                                                <span style={{
                                                    display: "inline-flex",
                                                    gap: 4,
                                                    flexShrink: 0,
                                                }}>
                                                    {!title
                                                        ? <Label
                                                            variant="attention">{t(
                                                            "missingDefaultBadge")}</Label>
                                                        : null}
                                                    <Label
                                                        variant={
                                                            announcement.state === "published"
                                                                ? "success"
                                                                : announcement.state === "archived"
                                                                    ? "secondary"
                                                                    : "attention"
                                                        }
                                                    >
                                                        {STATE_LABELS[announcement.state]
                                                         ?? announcement.state}
                                                    </Label>
                                                </span>
                                            </div>
                                        );
                                    })}
                                </div>
                            )}
                    </section>
                </div>
            </div>
        </ProjectPage>
    );
}
