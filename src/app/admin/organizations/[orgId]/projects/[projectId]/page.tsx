import { ProjectPage } from "@/components/admin-page";
import { CreateAnnouncementButton } from "@/components/admin/create-announcement-button";
import { EmptyState } from "@/components/admin/empty-state";
import { StatCard } from "@/components/admin/stat-card";
import { RoleBadge } from "@/components/role-badge";
import { requireServerSession } from "@/infrastructure/auth/server";
import { ApiError } from "@/infrastructure/http/errors";
import { formatDateTime } from "@/lib/format";
import { hasRequiredRole } from "@/modules/access/roles";
import { getOrganizationRole } from "@/modules/access/service";
import { listProjectAnnouncements } from "@/modules/announcements/service";
import { draftsFor } from "@/modules/automation/drafts";
import { getBuildProfile } from "@/modules/automation/profile";
import { currentUpdates, publicationChannels, releasePlans } from "@/modules/automation/service";
import { getPublicLobbyStatus } from "@/modules/lobby/service";
import { listStorageMirrors } from "@/modules/mirrors/service";
import { getOrganization } from "@/modules/organizations/service";
import {
    getOrganizationProject,
    listProjectChannels,
    listProjectTargets,
} from "@/modules/projects/service";
import type {
    ProjectRepoConfigDto,
    RepoPackageDto,
    RepoPublicationDto,
} from "@/modules/repositories/schemas";
import {
    listRepoConfigs,
    listRepoPackages,
    listRepoPublications,
} from "@/modules/repositories/service";
import type { SigningKeyDto } from "@/modules/signing/schemas";
import { listSigningKeys } from "@/modules/signing/service";
import type { SparkleConfigDto, SparklePublicationDto } from "@/modules/sparkle/schemas";
import { getSparkleConfig, listSparklePublications } from "@/modules/sparkle/service";
import {
    CheckCircleIcon,
    DatabaseIcon,
    DotFillIcon,
    GitBranchIcon,
    GoalIcon,
    MegaphoneIcon,
    PackageIcon,
    ServerIcon,
    ShieldLockIcon,
    TagIcon,
    VersionsIcon,
    XCircleIcon,
} from "@primer/octicons-react";
import { CounterLabel, Label, Link, LinkButton, Text } from "@primer/react";
import type { Metadata } from "next";
import { getLocale, getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import React from "react";
import { HealthLabel } from "./lobby/health";
import { releaseDate, releaseHref, releaseRows } from "./releases/release-rows";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
    const t = await getTranslations("ProjectOverview");
    return {
        title: t("title"),
    };
}

function ChecklistItem({
    status,
    children,
}: {
    status: "done" | "blocker" | "pending";
    children: React.ReactNode;
}) {
    const dataOk = status === "done" ? "true" : status === "blocker" ? "false" : "pending";
    return (
        <span
            className="gh-checklist-item"
            data-ok={dataOk}
        >
            {status === "done" ? (
                <CheckCircleIcon size={15} />
            ) : status === "blocker" ? (
                <XCircleIcon size={15} />
            ) : (
                <DotFillIcon size={15} />
            )}
            <span>{children}</span>
        </span>
    );
}

function releaseStateVariant(state: string): "success" | "danger" | "attention" | "secondary" {
    if (state === "published") {
        return "success";
    }
    if (state === "failed") {
        return "danger";
    }
    if (!["draft", "cancelled", "archived"].includes(state)) {
        return "attention";
    }
    return "secondary";
}

function distributionStateVariant(state: string): "success" | "attention" | "danger" | "secondary" {
    if (state === "verified") {
        return "success";
    }
    if (state === "building" || state === "awaiting_signature") {
        return "attention";
    }
    if (state === "rejected") {
        return "danger";
    }
    return "secondary";
}

export default async function ProjectOverviewPage({
    params,
}: {
    params: Promise<{ orgId: string; projectId: string }>;
}) {
    const { orgId, projectId } = await params;
    const [session, t, tOrgs, tProjects, locale] = await Promise.all([
        requireServerSession(),
        getTranslations("ProjectOverview"),
        getTranslations("Orgs"),
        getTranslations("Projects"),
        getLocale(),
    ]);

    let organization;
    let role;
    let project;
    let targets;
    let channels;
    let announcements;
    let mirrors;
    let signingKeys: SigningKeyDto[] = [];
    let sparkleConfig: SparkleConfigDto | null = null;
    let repoConfigs: ProjectRepoConfigDto[] = [];
    try {
        [
            organization,
            role,
            project,
            targets,
            channels,
            announcements,
            mirrors,
            signingKeys,
            sparkleConfig,
            repoConfigs,
        ] = await Promise.all([
            getOrganization(session.user.id, orgId),
            getOrganizationRole(session.user.id, orgId),
            getOrganizationProject(session.user.id, orgId, projectId),
            listProjectTargets(session.user.id, orgId, projectId),
            listProjectChannels(session.user.id, orgId, projectId),
            listProjectAnnouncements(session.user.id, orgId, projectId),
            listStorageMirrors(session.user.id, orgId, projectId),
            listSigningKeys(session.user.id, orgId, projectId),
            getSparkleConfig(session.user.id, orgId, projectId),
            listRepoConfigs(session.user.id, orgId, projectId),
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

    let sparklePublications: SparklePublicationDto[] = [];
    let repoPackages: RepoPackageDto[] = [];
    let repoPublications: RepoPublicationDto[] = [];
    if (sparkleConfig) {
        sparklePublications = await listSparklePublications(session.user.id, orgId, projectId);
    }
    if (repoConfigs.length > 0) {
        [repoPackages, repoPublications] = await Promise.all([
            listRepoPackages(session.user.id, orgId, projectId),
            listRepoPublications(session.user.id, orgId, projectId),
        ]);
    }

    const projectBase = `/admin/organizations/${orgId}/projects/${projectId}`;
    const [
        plans,
        draftReleases,
        current,
        configured,
        profile,
        automation,
        releaseFlow,
        { status: lobby },
    ] = await Promise.all([
        releasePlans(projectId),
        hasRequiredRole(role, "maintainer") ? draftsFor(projectId) : [],
        currentUpdates(projectId),
        publicationChannels(projectId),
        getBuildProfile(projectId),
        getTranslations("Automation"),
        getTranslations("ReleaseFlow"),
        getPublicLobbyStatus(organization.slug, project.slug),
    ]);
    const releases = releaseRows(plans, draftReleases);
    const byChannel = new Map(configured.map((channel) => [channel.id, channel]));
    const published = announcements.filter((announcement) => announcement.state === "published");
    const draftAnnouncements = announcements.filter(
        (announcement) => announcement.state === "draft",
    );
    const readyReleases = plans.filter((plan) => plan.state === "published");
    const latest = new Map<string, (typeof plans)[number]>();
    for (const plan of plans) {
        if (!latest.has(plan.channelId)) {
            latest.set(plan.channelId, plan);
        }
    }
    const failedReleases = [...latest.values()].filter((plan) => plan.state === "failed");
    const pendingReleases = draftReleases.length;
    const verifiedArtifacts = readyReleases.reduce((total, plan) => total + plan.fileCount, 0);
    const totalArtifacts = plans.reduce((total, plan) => total + plan.fileCount, 0);
    const updates = new Map(current.map((item) => [item.channelId, item]));
    const deployedChannels = channels.filter(
        (c) => updates.has(c.id) && !updates.get(c.id)?.paused,
    );
    const undeployedChannels = channels.filter((c) => !byChannel.get(c.id)?.enabled);
    const directTargets = targets.filter((target) => profile?.targetIds.includes(target.id));
    const platforms = new Set(directTargets.map((target) => target.platform));
    const alerts = lobby.services.filter(
        (service) => service.status !== "operational" && service.status !== "unknown",
    ).length;
    const requiredMirrors = mirrors.filter((mirror) => mirror.required);
    const enabledMirrors = mirrors.filter((mirror) => mirror.enabled);
    const disabledRequiredMirrors = requiredMirrors.filter((mirror) => !mirror.enabled);
    const activeKeys = signingKeys.filter((key) => key.state === "active");
    const sparkleActiveCount = activeKeys.filter((key) => key.usage === "sparkle_feed").length;
    const repoActiveCount = activeKeys.filter(
        (key) =>
            key.usage === "apt_repo" || key.usage === "rpm_repo" || key.usage === "rpm_package",
    ).length;
    const hasActiveKey = (usage: string, scheme?: string) =>
        activeKeys.some((key) => key.usage === usage && (!scheme || key.scheme === scheme));
    const sparkleKeyReady =
        !sparkleConfig?.enabled
        || (hasActiveKey("sparkle_feed", "ml-dsa-87") && hasActiveKey("sparkle_feed", "rsa-4096"));
    const aptConfig = repoConfigs.find((config) => config.format === "apt");
    const rpmConfig = repoConfigs.find((config) => config.format === "rpm");
    const aptKeyReady = !aptConfig?.enabled || hasActiveKey("apt_repo");
    const rpmRepoKeyReady = !rpmConfig?.enabled || hasActiveKey("rpm_repo");
    const rpmPackageKeyReady =
        !(rpmConfig?.enabled && rpmConfig.rpmRequirePackageSig) || hasActiveKey("rpm_package");
    const signingKeysRequired = sparkleConfig?.enabled || aptConfig?.enabled || rpmConfig?.enabled;
    const signingKeysReady =
        sparkleKeyReady && aptKeyReady && rpmRepoKeyReady && rpmPackageKeyReady;

    const canPublish =
        hasRequiredRole(role, "maintainer")
        && profile
        && configured.some((channel) => channel.enabled && !channel.scheduled);
    const keySettings = "/settings/signing-keys?usage=";
    const attentionItems: Array<{
        status: "blocker" | "pending";
        text: string;
        href: string;
    }> = [];
    if (!sparkleKeyReady) {
        attentionItems.push({
            status: "blocker",
            text: t("checkSparkleKeys"),
            href: `${keySettings}sparkle_feed`,
        });
    }
    if (!aptKeyReady) {
        attentionItems.push({
            status: "blocker",
            text: t("checkAptKeys"),
            href: `${keySettings}apt_repo`,
        });
    }
    if (!rpmRepoKeyReady) {
        attentionItems.push({
            status: "blocker",
            text: t("checkRpmKeys"),
            href: `${keySettings}rpm_repo`,
        });
    }
    if (!rpmPackageKeyReady) {
        attentionItems.push({
            status: "blocker",
            text: t("checkRpmPackageKey"),
            href: `${keySettings}rpm_package`,
        });
    }
    if (failedReleases.length > 0) {
        attentionItems.push({
            status: "blocker",
            text: t("checkFailedReleases", { count: failedReleases.length }),
            href: "/releases?state=failed",
        });
    }
    if (disabledRequiredMirrors.length > 0) {
        attentionItems.push({
            status: "blocker",
            text: t("checkRequiredMirrors", { count: disabledRequiredMirrors.length }),
            href: "/mirrors",
        });
    }
    if (undeployedChannels.length > 0) {
        attentionItems.push({
            status: "pending",
            text: t("checkUndeployedChannels", { count: undeployedChannels.length }),
            href: "/channels",
        });
    }
    if (pendingReleases > 0) {
        attentionItems.push({
            status: "pending",
            text: t("checkDraftReleases", { count: pendingReleases }),
            href: "/releases?state=draft",
        });
    }
    if (draftAnnouncements.length > 0) {
        attentionItems.push({
            status: "pending",
            text: t("checkDraftAnnouncements", { count: draftAnnouncements.length }),
            href: "/announcements?state=draft",
        });
    }

    const stateLabels: Record<string, string> = {
        cancelled: automation("cancelled"),
        queued: automation("queued"),
        dispatching: automation("dispatching"),
        building: automation("building"),
        signing: automation("signing"),
        releasing: automation("releasing"),
        draft: t("stateDraft"),
        processing: t("stateProcessing"),
        ready: t("stateReady"),
        failed: t("stateFailed"),
        published: t("statePublished"),
        archived: t("stateArchived"),
    };
    const publicationStateLabels: Record<string, string> = {
        draft: t("stateDraft"),
        building: t("stateBuilding"),
        awaiting_signature: t("stateAwaitingSignature"),
        verified: t("stateVerified"),
        rejected: t("stateRejected"),
        superseded: t("stateSuperseded"),
    };
    const latestSparklePublication =
        sparklePublications.find((publication) => publication.state === "verified")
        ?? sparklePublications[0]
        ?? null;
    const latestRepoPublication = (format: "apt" | "rpm") =>
        repoPublications.find(
            (publication) => publication.format === format && publication.state === "verified",
        )
        ?? repoPublications.find((publication) => publication.format === format)
        ?? null;
    const repoPackageCount = (format: "apt" | "rpm") =>
        repoPackages.filter((pkg) => pkg.format === format && pkg.state === "verified").length;
    const hasDistribution = Boolean(sparkleConfig) || repoConfigs.length > 0;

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
                role !== "viewer" && (
                    <div className="project-overview-actions">
                        <CreateAnnouncementButton
                            organizationId={orgId}
                            projectId={projectId}
                            variant="default"
                        />
                        {canPublish && (
                            <LinkButton
                                variant="primary"
                                href={`${projectBase}/releases/new`}
                            >
                                {releaseFlow("new")}
                            </LinkButton>
                        )}
                    </div>
                )
            }
        >
            <div style={{ display: "grid", gap: 16 }}>
                <div className="gh-meta-strip">
                    <code className="gh-code">{project.slug}</code>
                    <span>
                        {t("metaDefaultLocale")}: {project.defaultLocale}
                    </span>
                    <span>{t("metaLocales", { count: project.supportedLocales.length })}</span>
                    <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                        <span>{t("metaRole")}</span>
                        <RoleBadge role={role} />
                    </span>
                </div>

                {role === "owner"
                    && (!profile || !configured.some((channel) => channel.enabled)) && (
                        <section className="gh-box gh-box-row gh-list-row">
                            <div className="gh-row-content">
                                <strong>{t(profile ? "setupChannel" : "connectSource")}</strong>
                                <span className="gh-muted">
                                    {t(profile ? "setupHint" : "sourceHint")}
                                </span>
                            </div>
                            <LinkButton
                                variant="primary"
                                href={`${projectBase}${
                                    profile ? "/channels" : "/settings/repository"
                                }`}
                            >
                                {t(profile ? "manageChannels" : "setupSource")}
                            </LinkButton>
                        </section>
                    )}
                <div className="stat-grid">
                    <StatCard
                        label={t("statReleases")}
                        value={releases.length}
                        detail={t("statReleasesDetail", {
                            draft: draftReleases.length,
                            ready: readyReleases.length,
                        })}
                        href={`${projectBase}/releases`}
                        icon={VersionsIcon}
                    />
                    <StatCard
                        label={t("statVerifiedArtifacts")}
                        value={verifiedArtifacts}
                        detail={t("statArtifactsDetail", { count: totalArtifacts })}
                        href={`${projectBase}/releases`}
                        icon={PackageIcon}
                    />
                    <StatCard
                        label={t("statChannels")}
                        value={channels.length}
                        detail={t("statChannelsDetail", { count: deployedChannels.length })}
                        href={`${projectBase}/channels`}
                        icon={GitBranchIcon}
                    />
                    <StatCard
                        label={t("statTargets")}
                        value={directTargets.length}
                        detail={t("statTargetsDetail", {
                            platforms: platforms.size,
                        })}
                        href={`${projectBase}/targets`}
                        icon={GoalIcon}
                    />
                    <StatCard
                        label={t("statPublishedAnnouncements")}
                        value={published.length}
                        detail={t("statAnnouncementsDetail", {
                            count: draftAnnouncements.length,
                        })}
                        href={`${projectBase}/announcements`}
                        icon={MegaphoneIcon}
                    />
                </div>

                <section className="gh-box">
                    <div className="gh-box-header">
                        <span className="gh-box-title">
                            <GitBranchIcon size={16} />
                            <span>{t("currentDeliveryHeading")}</span>
                            <CounterLabel>{channels.length}</CounterLabel>
                        </span>
                        <Link
                            href={`${projectBase}/channels`}
                            style={{ fontSize: 12 }}
                        >
                            {t("manageChannels")}
                        </Link>
                    </div>
                    {channels.length === 0 ? (
                        <EmptyState
                            variant="plain"
                            title={t("noChannels")}
                        />
                    ) : (
                        <div className="gh-box-list">
                            {channels.map((channel) => {
                                const update = updates.get(channel.id);
                                const config = byChannel.get(channel.id);
                                return (
                                    <div
                                        key={channel.id}
                                        className="gh-box-row"
                                    >
                                        <div
                                            style={{
                                                display: "grid",
                                                gap: 4,
                                                minWidth: 0,
                                            }}
                                        >
                                            <span
                                                style={{
                                                    alignItems: "center",
                                                    display: "inline-flex",
                                                    flexWrap: "wrap",
                                                    gap: 8,
                                                }}
                                            >
                                                <Link
                                                    href={`${projectBase}/channels/${channel.id}`}
                                                    style={{ fontWeight: 600 }}
                                                >
                                                    {channel.name}
                                                </Link>
                                                <code className="gh-code">{channel.slug}</code>
                                            </span>
                                            <div className="gh-meta-strip">
                                                {update ? (
                                                    <>
                                                        <span>{t("directUpdate")}</span>
                                                        {update.publishedAt && (
                                                            <span>
                                                                {formatDateTime(
                                                                    update.publishedAt,
                                                                    locale,
                                                                )}
                                                            </span>
                                                        )}
                                                    </>
                                                ) : (
                                                    <span>
                                                        {t(
                                                            config?.enabled
                                                                ? "noReleases"
                                                                : "channelDisabled",
                                                        )}
                                                    </span>
                                                )}
                                            </div>
                                        </div>
                                        <span
                                            style={{
                                                alignItems: "center",
                                                display: "inline-flex",
                                                flexWrap: "wrap",
                                                gap: 8,
                                            }}
                                        >
                                            {update ? (
                                                <Link
                                                    href={`${projectBase}/releases/${update.releaseId}`}
                                                >
                                                    {update.version}
                                                </Link>
                                            ) : null}
                                            <Label
                                                variant={
                                                    config?.busy || update?.paused
                                                        ? "attention"
                                                        : update
                                                          ? "success"
                                                          : "secondary"
                                                }
                                            >
                                                {config?.busy
                                                    ? t("stateProcessing")
                                                    : update?.paused
                                                      ? t("deploymentPaused")
                                                      : update
                                                        ? t("liveUpdate")
                                                        : config?.enabled
                                                          ? t("enabled")
                                                          : t("disabled")}
                                            </Label>
                                        </span>
                                    </div>
                                );
                            })}
                        </div>
                    )}
                </section>

                <div className="overview-split">
                    <section className="gh-box">
                        <div className="gh-box-header">
                            <span className="gh-box-title">
                                <ShieldLockIcon size={16} />
                                <span>{t("needsAttentionHeading")}</span>
                                <CounterLabel>{attentionItems.length}</CounterLabel>
                            </span>
                        </div>
                        <div className="gh-box-body">
                            <div className="gh-checklist">
                                {attentionItems.length === 0 ? (
                                    <>
                                        <ChecklistItem status="done">
                                            {t("checkAllClear")}
                                        </ChecklistItem>
                                        <Text
                                            size="small"
                                            style={{ color: "var(--fgColor-muted)" }}
                                        >
                                            {t("checkAllClearDesc")}
                                        </Text>
                                    </>
                                ) : (
                                    attentionItems.map((item) => (
                                        <ChecklistItem
                                            key={item.text}
                                            status={item.status}
                                        >
                                            <Link href={projectBase + item.href}>{item.text}</Link>
                                        </ChecklistItem>
                                    ))
                                )}
                            </div>
                        </div>
                    </section>

                    <section className="gh-box">
                        <div className="gh-box-header">
                            <span className="gh-box-title">
                                <TagIcon size={16} />
                                <span>{t("recentReleasesHeading")}</span>
                                <CounterLabel>{releases.length}</CounterLabel>
                            </span>
                            <Link
                                href={`${projectBase}/releases`}
                                style={{ fontSize: 12 }}
                            >
                                {t("viewAll")}
                            </Link>
                        </div>
                        {releases.length === 0 ? (
                            <EmptyState
                                variant="plain"
                                title={t("noReleases")}
                                description={t("noReleasesDesc")}
                            />
                        ) : (
                            <div className="gh-box-list">
                                {releases.slice(0, 4).map((release) => {
                                    const plan = "state" in release ? release : null;
                                    const state = plan?.state ?? "draft";
                                    return (
                                        <div
                                            key={release.id}
                                            className="gh-box-row"
                                        >
                                            <div
                                                style={{
                                                    display: "grid",
                                                    gap: 4,
                                                    minWidth: 0,
                                                }}
                                            >
                                                <span
                                                    style={{
                                                        alignItems: "center",
                                                        display: "inline-flex",
                                                        flexWrap: "wrap",
                                                        gap: 8,
                                                    }}
                                                >
                                                    <Link
                                                        href={releaseHref(
                                                            `${projectBase}/releases`,
                                                            release,
                                                        )}
                                                        style={{
                                                            fontWeight: 600,
                                                            overflowWrap: "anywhere",
                                                        }}
                                                    >
                                                        {release.version || releaseFlow("untitled")}
                                                    </Link>
                                                    {!!plan?.versionCode && (
                                                        <code className="gh-code">
                                                            #{plan.versionCode}
                                                        </code>
                                                    )}
                                                </span>
                                                <div className="gh-meta-strip">
                                                    <span>{release.channelName}</span>
                                                    {plan && (
                                                        <span>
                                                            {t("artifactCount", {
                                                                count: plan.fileCount,
                                                            })}
                                                        </span>
                                                    )}
                                                    <span>
                                                        {t("releaseCreatedAt", {
                                                            time: formatDateTime(
                                                                releaseDate(release),
                                                                locale,
                                                            ),
                                                        })}
                                                    </span>
                                                </div>
                                            </div>
                                            <Label variant={releaseStateVariant(state)}>
                                                {stateLabels[state] ?? state}
                                            </Label>
                                        </div>
                                    );
                                })}
                            </div>
                        )}
                    </section>
                </div>

                <div className="overview-split">
                    <section className="gh-box">
                        <div className="gh-box-header">
                            <span className="gh-box-title">
                                <MegaphoneIcon size={16} />
                                <span>{t("recentAnnouncements")}</span>
                                <CounterLabel>{announcements.length}</CounterLabel>
                            </span>
                            <Link
                                href={`${projectBase}/announcements`}
                                style={{ fontSize: 12 }}
                            >
                                {t("viewAll")}
                            </Link>
                        </div>
                        {announcements.length === 0 ? (
                            <EmptyState
                                variant="plain"
                                title={t("noAnnouncements")}
                            />
                        ) : (
                            <div className="gh-box-list">
                                {announcements.slice(0, 4).map((announcement) => {
                                    const title = announcement.translations.find(
                                        (translation) =>
                                            translation.locale === project.defaultLocale,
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
                                            <span
                                                style={{
                                                    display: "inline-flex",
                                                    gap: 4,
                                                    flexShrink: 0,
                                                }}
                                            >
                                                {title ? null : (
                                                    <Label variant="attention">
                                                        {t("missingDefaultBadge")}
                                                    </Label>
                                                )}
                                                <Label
                                                    variant={
                                                        announcement.state === "published"
                                                            ? "success"
                                                            : announcement.state === "archived"
                                                              ? "secondary"
                                                              : "attention"
                                                    }
                                                >
                                                    {stateLabels[announcement.state]
                                                        ?? announcement.state}
                                                </Label>
                                            </span>
                                        </div>
                                    );
                                })}
                            </div>
                        )}
                    </section>

                    <section className="gh-box">
                        <div className="gh-box-header">
                            <span className="gh-box-title">
                                <DatabaseIcon size={16} />
                                <span>{t("runStatusHeading")}</span>
                            </span>
                        </div>
                        <div className="gh-box-list">
                            <div className="gh-box-row">
                                <div style={{ display: "grid", gap: 4, minWidth: 0 }}>
                                    <Link
                                        href={`${projectBase}/settings/signing-keys`}
                                        style={{ fontWeight: 600 }}
                                    >
                                        {t("signingKeysLabel")}
                                    </Link>
                                    <div className="gh-meta-strip">
                                        <span>
                                            {t("signingKeysCount", {
                                                count: activeKeys.length,
                                            })}
                                        </span>
                                        <span>
                                            {t("signingKeysBreakdown", {
                                                sparkle: sparkleActiveCount,
                                                repo: repoActiveCount,
                                            })}
                                        </span>
                                    </div>
                                </div>
                                <Label
                                    variant={
                                        signingKeysRequired
                                            ? signingKeysReady
                                                ? "success"
                                                : "danger"
                                            : "secondary"
                                    }
                                >
                                    {signingKeysRequired
                                        ? signingKeysReady
                                            ? t("signingKeysReady")
                                            : t("signingKeysMissing")
                                        : t("signingKeysUnused")}
                                </Label>
                            </div>
                            <div className="gh-box-row">
                                <div style={{ display: "grid", gap: 4, minWidth: 0 }}>
                                    <Link
                                        href={`${projectBase}/mirrors`}
                                        style={{ fontWeight: 600 }}
                                    >
                                        {t("mirrorsLabel")}
                                    </Link>
                                    <div className="gh-meta-strip">
                                        <span>
                                            {t("mirrorsRequired", {
                                                count: requiredMirrors.length,
                                            })}
                                        </span>
                                    </div>
                                </div>
                                <Label
                                    variant={
                                        disabledRequiredMirrors.length > 0 ? "danger" : "secondary"
                                    }
                                >
                                    {t("mirrorsEnabled", {
                                        enabled: enabledMirrors.length,
                                        total: mirrors.length,
                                    })}
                                </Label>
                            </div>
                            <div className="gh-box-row">
                                <div style={{ display: "grid", gap: 4, minWidth: 0 }}>
                                    <Link
                                        href={`${projectBase}/lobby`}
                                        style={{ fontWeight: 600 }}
                                    >
                                        {t("lobbyLabel")}
                                    </Link>
                                    <div className="gh-meta-strip">
                                        <span>
                                            {t("lobbyCount", { count: lobby.services.length })}
                                        </span>
                                        <span>{t("lobbyAlerts", { count: alerts })}</span>
                                        {lobby.observedAt && (
                                            <span>
                                                {t("lobbyObserved", {
                                                    time: formatDateTime(lobby.observedAt, locale),
                                                })}
                                            </span>
                                        )}
                                    </div>
                                </div>
                                <HealthLabel status={lobby.status} />
                            </div>
                        </div>
                    </section>
                </div>

                {hasDistribution ? (
                    <section className="gh-box">
                        <div className="gh-box-header">
                            <span className="gh-box-title">
                                <ServerIcon size={16} />
                                <span>{t("distributionHeading")}</span>
                            </span>
                        </div>
                        <div className="gh-box-list">
                            {sparkleConfig ? (
                                <div className="gh-box-row">
                                    <div
                                        style={{
                                            display: "grid",
                                            gap: 4,
                                            minWidth: 0,
                                        }}
                                    >
                                        <Link
                                            href={`${projectBase}/sparkle`}
                                            style={{ fontWeight: 600 }}
                                        >
                                            {t("distributionSparkle")}
                                        </Link>
                                        <div className="gh-meta-strip">
                                            <code className="gh-code">
                                                {sparkleConfig.bundleIdentifier}
                                            </code>
                                            {latestSparklePublication ? (
                                                <span>
                                                    {t("distributionExpires", {
                                                        time: formatDateTime(
                                                            latestSparklePublication.expiresAt,
                                                            locale,
                                                        ),
                                                    })}
                                                </span>
                                            ) : (
                                                <span>{t("distributionNoSparklePublication")}</span>
                                            )}
                                        </div>
                                    </div>
                                    <span
                                        style={{
                                            alignItems: "center",
                                            display: "inline-flex",
                                            flexWrap: "wrap",
                                            gap: 6,
                                        }}
                                    >
                                        <Label
                                            variant={
                                                sparkleConfig.enabled ? "success" : "secondary"
                                            }
                                        >
                                            {sparkleConfig.enabled ? t("enabled") : t("disabled")}
                                        </Label>
                                        {latestSparklePublication ? (
                                            <Label
                                                variant={distributionStateVariant(
                                                    latestSparklePublication.state,
                                                )}
                                            >
                                                {publicationStateLabels[
                                                    latestSparklePublication.state
                                                ] ?? latestSparklePublication.state}
                                            </Label>
                                        ) : null}
                                    </span>
                                </div>
                            ) : null}
                            {(["apt", "rpm"] as const).map((format) => {
                                const config = format === "apt" ? aptConfig : rpmConfig;
                                if (!config) {
                                    return null;
                                }
                                const publication = latestRepoPublication(format);
                                return (
                                    <div
                                        className="gh-box-row"
                                        key={format}
                                    >
                                        <div
                                            style={{
                                                display: "grid",
                                                gap: 4,
                                                minWidth: 0,
                                            }}
                                        >
                                            <Link
                                                href={`${projectBase}/repositories/${format}`}
                                                style={{ fontWeight: 600 }}
                                            >
                                                {format === "apt"
                                                    ? t("distributionApt")
                                                    : t("distributionRpm")}
                                            </Link>
                                            <div className="gh-meta-strip">
                                                <span>
                                                    {t("distributionPackageCount", {
                                                        count: repoPackageCount(format),
                                                    })}
                                                </span>
                                                {publication?.validUntil ? (
                                                    <span>
                                                        {t("distributionExpires", {
                                                            time: formatDateTime(
                                                                publication.validUntil,
                                                                locale,
                                                            ),
                                                        })}
                                                    </span>
                                                ) : publication ? null : (
                                                    <span>
                                                        {t("distributionNoRepoPublication")}
                                                    </span>
                                                )}
                                            </div>
                                        </div>
                                        <span
                                            style={{
                                                alignItems: "center",
                                                display: "inline-flex",
                                                flexWrap: "wrap",
                                                gap: 6,
                                            }}
                                        >
                                            <Label
                                                variant={config.enabled ? "success" : "secondary"}
                                            >
                                                {config.enabled ? t("enabled") : t("disabled")}
                                            </Label>
                                            {publication ? (
                                                <Label
                                                    variant={distributionStateVariant(
                                                        publication.state,
                                                    )}
                                                >
                                                    {publicationStateLabels[publication.state]
                                                        ?? publication.state}
                                                </Label>
                                            ) : null}
                                        </span>
                                    </div>
                                );
                            })}
                        </div>
                    </section>
                ) : null}
            </div>
        </ProjectPage>
    );
}
