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
import React from "react";
import { useLocale, useTranslations } from "use-intl";

import { EmptyState } from "@/components/empty-state";
import { RoleBadge } from "@/components/role-badge";
import ConsoleLink from "@/components/router-link";
import { StatCard } from "@/components/stat-card";
import { CreateAnnouncementButton } from "@/features/announcements/create-announcement-button";
import { HealthLabel } from "@/features/lobby/health";
import { hasRequiredRole } from "@/features/organizations/roles";
import type { OrganizationDto } from "@/features/security/accounts";
import { AdminPage } from "@/layouts/admin-page";
import { formatDateTime } from "@/lib/format";

import type { Overview, ProjectDto } from "./queries";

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

export default function ProjectOverviewPage({
    project,
    role,
    overview,
}: {
    project: ProjectDto;
    role: OrganizationDto["role"];
    overview: Overview;
}) {
    const { id: projectId, organizationId: orgId } = project;
    const { lobby, channels, connected, directPlatforms, sparkleConfig, repoConfigs } = overview;
    const t = useTranslations("ProjectOverview");

    const locale = useLocale();
    const automation = useTranslations("Automation");
    const releaseFlow = useTranslations("ReleaseFlow");
    const projectBase = `/admin/organizations/${orgId}/projects/${projectId}`;
    const {
        releases,
        totalReleases,
        readyReleases,
        failedReleases,
        pendingReleases,
        verifiedArtifacts,
        totalArtifacts,
        announcements,
        totalAnnouncements,
        published,
        draftAnnouncements,
        activeKeys,
        mirrors,
    } = overview;

    const deployedChannels = channels.filter(({ head }) => head && !head.paused);
    const undeployedChannels = channels.filter(({ enabled }) => !enabled);
    const platforms = new Set(directPlatforms);
    const alerts = lobby.services.filter(
        (service) => service.status !== "operational" && service.status !== "unknown",
    ).length;
    const requiredMirrors = mirrors.filter((mirror) => mirror.required);
    const enabledMirrors = mirrors.filter((mirror) => mirror.enabled);
    const disabledRequiredMirrors = requiredMirrors.filter((mirror) => !mirror.enabled);
    const sparkleActiveCount = activeKeys.filter(
        (key) => key.usage === "sparkle_feed" || key.usage === "sparkle_archive",
    ).length;
    const repoActiveCount = activeKeys.filter(
        (key) =>
            key.usage === "apt_repo" || key.usage === "rpm_repo" || key.usage === "rpm_package",
    ).length;
    const hasActiveKey = (usage: string, scheme?: string) =>
        activeKeys.some((key) => key.usage === usage && (!scheme || key.scheme === scheme));

    const sparkleKeyReady =
        !sparkleConfig?.enabled
        || (hasActiveKey("sparkle_archive", "ed25519")
            && hasActiveKey("sparkle_feed", "ml-dsa-87")
            && hasActiveKey("sparkle_feed", "rsa-4096"));
    const aptConfig = repoConfigs.find((config) => config.format === "apt");
    const rpmConfig = repoConfigs.find((config) => config.format === "rpm");
    const aptKeyReady = !aptConfig?.enabled || hasActiveKey("apt_repo");
    const rpmRepoKeyReady = !rpmConfig?.enabled || hasActiveKey("rpm_repo");
    const rpmPackageKeyReady = !rpmConfig?.enabled || hasActiveKey("rpm_package");
    const signingKeysRequired = sparkleConfig?.enabled || aptConfig?.enabled || rpmConfig?.enabled;
    const signingKeysReady =
        sparkleKeyReady && aptKeyReady && rpmRepoKeyReady && rpmPackageKeyReady;

    const canPublish =
        hasRequiredRole(role, "maintainer")
        && connected
        && channels.some((channel) => channel.enabled && !channel.scheduled);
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
    if (failedReleases > 0) {
        attentionItems.push({
            status: "blocker",
            text: t("checkFailedReleases", { count: failedReleases }),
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
    if (draftAnnouncements > 0) {
        attentionItems.push({
            status: "pending",
            text: t("checkDraftAnnouncements", { count: draftAnnouncements }),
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
    const hasDistribution = Boolean(sparkleConfig) || repoConfigs.length > 0;

    return (
        <AdminPage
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
                                as={ConsoleLink}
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
                    && (!connected || !channels.some((channel) => channel.enabled)) && (
                        <section className="gh-box gh-box-row gh-list-row">
                            <div className="gh-row-content">
                                <strong>{t(connected ? "setupChannel" : "connectSource")}</strong>
                                <span className="gh-muted">
                                    {t(connected ? "setupHint" : "sourceHint")}
                                </span>
                            </div>
                            <LinkButton
                                as={ConsoleLink}
                                variant="primary"
                                href={`${projectBase}${
                                    connected ? "/channels" : "/settings/repository"
                                }`}
                            >
                                {t(connected ? "manageChannels" : "setupSource")}
                            </LinkButton>
                        </section>
                    )}
                <div className="stat-grid">
                    <StatCard
                        label={t("statReleases")}
                        value={totalReleases}
                        detail={t("statReleasesDetail", {
                            draft: pendingReleases,
                            ready: readyReleases,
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
                        value={directPlatforms.length}
                        detail={t("statTargetsDetail", {
                            platforms: platforms.size,
                        })}
                        href={`${projectBase}/targets`}
                        icon={GoalIcon}
                    />
                    <StatCard
                        label={t("statPublishedAnnouncements")}
                        value={published}
                        detail={t("statAnnouncementsDetail", {
                            count: draftAnnouncements,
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
                            as={ConsoleLink}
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
                                const update = channel.head;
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
                                                    as={ConsoleLink}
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
                                                            channel.enabled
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
                                                    as={ConsoleLink}
                                                    href={`${projectBase}/releases/${update.releaseId}`}
                                                >
                                                    {update.version}
                                                </Link>
                                            ) : null}
                                            <Label
                                                variant={
                                                    channel.busy || update?.paused
                                                        ? "attention"
                                                        : update
                                                          ? "success"
                                                          : "secondary"
                                                }
                                            >
                                                {channel.busy
                                                    ? t("stateProcessing")
                                                    : update?.paused
                                                      ? t("deploymentPaused")
                                                      : update
                                                        ? t("liveUpdate")
                                                        : channel.enabled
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
                                            <Link
                                                as={ConsoleLink}
                                                href={projectBase + item.href}
                                            >
                                                {item.text}
                                            </Link>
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
                                <CounterLabel>{totalReleases}</CounterLabel>
                            </span>
                            <Link
                                as={ConsoleLink}
                                href={`${projectBase}/releases`}
                                style={{ fontSize: 12 }}
                            >
                                {t("viewAll")}
                            </Link>
                        </div>
                        {totalReleases === 0 ? (
                            <EmptyState
                                variant="plain"
                                title={t("noReleases")}
                                description={t("noReleasesDesc")}
                            />
                        ) : (
                            <div className="gh-box-list">
                                {releases.map((release) => {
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
                                                        as={ConsoleLink}
                                                        href={
                                                            plan
                                                                ? `${projectBase}/releases/${release.id}`
                                                                : `${projectBase}/releases/new?draft=${release.id}`
                                                        }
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
                                                                release.createdAt,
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
                                <CounterLabel>{totalAnnouncements}</CounterLabel>
                            </span>
                            <Link
                                as={ConsoleLink}
                                href={`${projectBase}/announcements`}
                                style={{ fontSize: 12 }}
                            >
                                {t("viewAll")}
                            </Link>
                        </div>
                        {totalAnnouncements === 0 ? (
                            <EmptyState
                                variant="plain"
                                title={t("noAnnouncements")}
                            />
                        ) : (
                            <div className="gh-box-list">
                                {announcements.map((announcement) => {
                                    const title = announcement.title;
                                    return (
                                        <div
                                            key={announcement.id}
                                            className="gh-box-row gh-box-row-interactive"
                                        >
                                            <Link
                                                as={ConsoleLink}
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
                                        as={ConsoleLink}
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
                                        as={ConsoleLink}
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
                                        as={ConsoleLink}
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

                {hasDistribution && (
                    <DistributionPanel
                        overview={overview}
                        projectBase={projectBase}
                        sparkleConfig={sparkleConfig}
                        repoConfigs={repoConfigs}
                    />
                )}
            </div>
        </AdminPage>
    );
}

function DistributionPanel({
    overview,
    projectBase,
    sparkleConfig,
    repoConfigs,
}: {
    overview: Overview;
    projectBase: string;
    sparkleConfig: Overview["sparkleConfig"];
    repoConfigs: Overview["repoConfigs"];
}) {
    const t = useTranslations("ProjectOverview");
    const locale = useLocale();
    const { latestSparklePublication, publications, packages } = overview;
    const aptConfig = repoConfigs.find((c) => c.format === "apt");
    const rpmConfig = repoConfigs.find((c) => c.format === "rpm");
    const latestRepoPublication = (format: "apt" | "rpm") =>
        publications.find((p) => p.format === format);
    const repoPackageCount = (format: "apt" | "rpm") =>
        packages.find((p) => p.format === format)?.total ?? 0;
    const publicationStateLabels: Record<string, string> = {
        draft: t("stateDraft"),
        building: t("stateBuilding"),
        awaiting_signature: t("stateAwaitingSignature"),
        verified: t("stateVerified"),
        rejected: t("stateRejected"),
        superseded: t("stateSuperseded"),
    };

    return (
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
                                as={ConsoleLink}
                                href={`${projectBase}/sparkle`}
                                style={{ fontWeight: 600 }}
                            >
                                {t("distributionSparkle")}
                            </Link>
                            <div className="gh-meta-strip">
                                <code className="gh-code">{sparkleConfig.bundleIdentifier}</code>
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
                            <Label variant={sparkleConfig.enabled ? "success" : "secondary"}>
                                {sparkleConfig.enabled ? t("enabled") : t("disabled")}
                            </Label>
                            {latestSparklePublication ? (
                                <Label
                                    variant={distributionStateVariant(
                                        latestSparklePublication.state,
                                    )}
                                >
                                    {publicationStateLabels[latestSparklePublication.state]
                                        ?? latestSparklePublication.state}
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
                                    as={ConsoleLink}
                                    href={`${projectBase}/repositories/${format}`}
                                    style={{ fontWeight: 600 }}
                                >
                                    {format === "apt" ? t("distributionApt") : t("distributionRpm")}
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
                                        <span>{t("distributionNoRepoPublication")}</span>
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
                                <Label variant={config.enabled ? "success" : "secondary"}>
                                    {config.enabled ? t("enabled") : t("disabled")}
                                </Label>
                                {publication ? (
                                    <Label variant={distributionStateVariant(publication.state)}>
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
    );
}
