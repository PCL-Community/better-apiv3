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
    MegaphoneIcon,
    ProjectIcon,
    TagIcon,
} from "@primer/octicons-react";
import { Label, Link, Text } from "@primer/react";
import type { Metadata } from "next";
import { notFound } from "next/navigation";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
    title: "项目概览",
};

export default async function ProjectOverviewPage(
    {
        params,
    }: {
        params: Promise<{ orgId: string; projectId: string }>;
    },
) {
    const { orgId, projectId } = await params;
    const session = await requireServerSession();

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
        draft: "草稿",
        published: "已发布",
        archived: "已归档",
    };

    const published = announcements.filter((announcement) => announcement.state === "published");
    const projectBase = `/admin/organizations/${orgId}/projects/${projectId}`;

    return (
        <ProjectPage
            organizationId={orgId}
            projectId={projectId}
            breadcrumbs={[
                { label: "组织", href: "/admin" },
                { label: organization.name, href: `/admin/organizations/${orgId}` },
                { label: "项目", href: `/admin/organizations/${orgId}/projects` },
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
                        label="目标"
                        value={targets.length}
                        href={`${projectBase}/targets`}
                        icon={TagIcon}
                    />
                    <StatCard
                        label="频道"
                        value={channels.length}
                        href={`${projectBase}/channels`}
                        icon={ProjectIcon}
                    />
                    <StatCard
                        label="已发布公告"
                        value={published.length}
                        href={`${projectBase}/announcements`}
                        icon={MegaphoneIcon}
                    />
                    <StatCard
                        label="大厅服务"
                        value={services.length}
                        href={`${projectBase}/lobby`}
                        icon={BroadcastIcon}
                    />
                    <StatCard
                        label="镜像"
                        value={mirrors.length}
                        href={`${projectBase}/mirrors`}
                        icon={DatabaseIcon}
                    />
                </div>

                <div className="overview-split">
                    <section
                        style={{
                            padding: 16,
                            border: "1px solid var(--borderColor-default)",
                            borderRadius: "var(--borderRadius-medium)",
                            display: "grid",
                            gap: 10,
                        }}
                    >
                        <Text weight="semibold">频道</Text>
                        {channels.length === 0
                            ? (
                                <EmptyState variant="plain" title="还没有频道"/>
                            )
                            : (
                                channels.map((channel) => (
                                    <div key={channel.id} style={{
                                        display: "flex",
                                        justifyContent: "space-between",
                                    }}>
                  <span>
                    <Text weight="semibold">{channel.name}</Text>{" "}
                      <Text size="small" style={{ color: "var(--fgColor-muted)" }}>
                      {channel.slug}
                    </Text>
                  </span>
                                        <Label variant={channel.currentDeploymentId
                                            ? "success"
                                            : "secondary"}>
                                            {channel.currentDeploymentId
                                                ? "已部署"
                                                : "未部署"}
                                        </Label>
                                    </div>
                                ))
                            )}
                    </section>

                    <section
                        style={{
                            padding: 16,
                            border: "1px solid var(--borderColor-default)",
                            borderRadius: "var(--borderRadius-medium)",
                            display: "grid",
                            gap: 10,
                        }}
                    >
                        <Text weight="semibold">最近公告</Text>
                        {announcements.length === 0
                            ? (
                                <EmptyState variant="plain" title="还没有公告"/>
                            )
                            : (
                                announcements.slice(0, 4).map((announcement) => {
                                    const title = announcement.translations.find(
                                        (translation) => translation.locale
                                                         === project.defaultLocale,
                                    )?.title;
                                    return (
                                        <div
                                            key={announcement.id}
                                            style={{
                                                display: "flex",
                                                justifyContent: "space-between",
                                                gap: 8,
                                            }}
                                        >
                                            <Link
                                                href={`${projectBase}/announcements/${announcement.id}`}>
                                                {title ?? "缺少默认语言内容"}
                                            </Link>
                                            <span style={{ display: "inline-flex", gap: 4 }}>
                      {!title
                          ? <Label variant="attention">缺少默认语言</Label>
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
                        {STATE_LABELS[announcement.state] ?? announcement.state}
                      </Label>
                    </span>
                                        </div>
                                    );
                                })
                            )}
                    </section>
                </div>
            </div>
        </ProjectPage>
    );
}
