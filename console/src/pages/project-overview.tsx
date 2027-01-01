import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import {
    lobbyQuery,
    projectOverviewQuery,
    projectSettingsQuery,
    releaseSettingsQuery,
} from "@/lib/data";
import { formatDateTime } from "@/lib/format";
import { useLocale, useTranslations } from "@/lib/i18n";
import { useQuery } from "@tanstack/react-query";
import {
    ChevronRightIcon,
    CircleAlertIcon,
    CircleCheckIcon,
    HardDriveIcon,
    KeyRoundIcon,
    MegaphoneIcon,
    PackageIcon,
    RadioIcon,
    TagIcon,
    TargetIcon,
} from "lucide-react";
import type { ReactNode } from "react";
import { Link, useParams } from "react-router";

function Panel({
    title,
    icon,
    count,
    action,
    children,
}: {
    title: string;
    icon: ReactNode;
    count?: number | string;
    action?: ReactNode;
    children: ReactNode;
}) {
    return (
        <div className="rounded-lg border">
            <div className="flex items-center justify-between gap-2 border-b px-4 py-3">
                <div className="flex items-center gap-2">
                    <span className="text-muted-foreground">{icon}</span>
                    <span className="text-sm font-semibold">{title}</span>
                    {count !== undefined ? <Badge variant="secondary">{count}</Badge> : null}
                </div>
                {action}
            </div>
            <div>{children}</div>
        </div>
    );
}

export function ProjectOverviewPage() {
    const { orgId = "", projectId = "" } = useParams();
    const t = useTranslations("ProjectOverview");
    const tLobby = useTranslations("Lobby");
    const locale = useLocale();
    const { data } = useQuery(projectOverviewQuery(projectId));
    const { data: settings } = useQuery(projectSettingsQuery(projectId));
    const { data: releaseSettings } = useQuery(releaseSettingsQuery(projectId));
    const { data: lobby } = useQuery(lobbyQuery(projectId));

    if (!data) {
        return <Skeleton className="h-40 w-full" />;
    }

    const base = `/admin/organizations/${orgId}/projects/${projectId}`;
    const channels =
        releaseSettings?.channels
        ?? (settings?.channels ?? []).map((channel) => ({
            ...channel,
            policy: null,
        }));
    const heads = releaseSettings?.heads ?? [];
    const targets = settings?.targets ?? [];
    const platforms = new Set(targets.map((target) => target.platform));
    const disabledChannels = channels.filter((channel) => !channel.policy?.enabled).length;
    const activeKeys = data.activeKeys ?? [];
    const sparkleKeys = activeKeys.filter((key) => key.usage.startsWith("sparkle")).length;
    const repoKeys = activeKeys.length - sparkleKeys;
    const enabledMirrors = data.mirrors.filter((mirror) => mirror.enabled).length;
    const requiredMirrors = data.mirrors.filter((mirror) => mirror.required).length;
    const disabledRequiredMirrors = data.mirrors.filter(
        (mirror) => mirror.required && !mirror.enabled,
    ).length;
    const lobbyServices = lobby?.health?.services ?? [];
    const lobbyAlerts = lobbyServices.filter(
        (service) => service.status !== "operational" && service.status !== "unknown",
    ).length;
    const lobbyStatus = lobby?.health?.status ?? "unknown";
    const lobbyStatusKey =
        lobbyStatus === "operational"
            ? "statusOperational"
            : lobbyStatus === "degraded"
              ? "statusDegraded"
              : lobbyStatus === "maintenance"
                ? "statusMaintenance"
                : lobbyStatus === "unavailable"
                  ? "statusUnavailable"
                  : "statusUnknown";

    const stateLabel = (state: string) => {
        const key = `state${state.charAt(0).toUpperCase()}${state.slice(1)}`;
        const label = t(key);
        return label === key ? state : label;
    };

    const stats = [
        {
            label: t("statReleases"),
            value: data.totalReleases,
            detail: t("statReleasesDetail", {
                draft: data.pendingReleases,
                ready: data.readyReleases,
            }),
            to: `${base}/releases`,
            icon: PackageIcon,
        },
        {
            label: t("statVerifiedArtifacts"),
            value: data.verifiedArtifacts,
            detail: t("statArtifactsDetail", { count: data.totalArtifacts }),
            to: `${base}/releases`,
            icon: CircleCheckIcon,
        },
        {
            label: t("statChannels"),
            value: channels.length,
            detail: t("statChannelsDetail", { count: heads.length }),
            to: `${base}/channels`,
            icon: TagIcon,
        },
        {
            label: t("statTargets"),
            value: targets.length,
            detail: t("statTargetsDetail", { platforms: platforms.size }),
            to: `${base}/targets`,
            icon: TargetIcon,
        },
        {
            label: t("statPublishedAnnouncements"),
            value: data.published,
            detail: t("statAnnouncementsDetail", { count: data.draftAnnouncements }),
            to: `${base}/announcements`,
            icon: MegaphoneIcon,
        },
    ];

    const alerts: Array<{ text: string; to: string }> = [];
    if (data.failedReleases > 0) {
        alerts.push({
            text: t("checkFailedReleases", { count: data.failedReleases }),
            to: `${base}/releases?state=failed`,
        });
    }
    if (disabledRequiredMirrors > 0) {
        alerts.push({
            text: t("checkRequiredMirrors", { count: disabledRequiredMirrors }),
            to: `${base}/mirrors`,
        });
    }
    if (disabledChannels > 0) {
        alerts.push({
            text: t("checkUndeployedChannels", { count: disabledChannels }),
            to: `${base}/channels`,
        });
    }
    if (data.pendingReleases > 0) {
        alerts.push({
            text: t("checkDraftReleases", { count: data.pendingReleases }),
            to: `${base}/releases?state=draft`,
        });
    }
    if (data.draftAnnouncements > 0) {
        alerts.push({
            text: t("checkDraftAnnouncements", { count: data.draftAnnouncements }),
            to: `${base}/announcements?state=draft`,
        });
    }

    return (
        <div className="space-y-4">
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
                {stats.map((stat) => (
                    <Link
                        key={stat.label}
                        to={stat.to}
                        className="rounded-lg border p-3 transition-colors hover:bg-muted/40"
                    >
                        <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                            <span className="flex items-center gap-1.5">
                                <stat.icon className="size-3.5" />
                                {stat.label}
                            </span>
                            <ChevronRightIcon className="size-3.5" />
                        </div>
                        <p className="mt-1.5 text-xl font-semibold">{stat.value}</p>
                        <p className="mt-1 text-xs text-muted-foreground">{stat.detail}</p>
                    </Link>
                ))}
            </div>

            {releaseSettings !== undefined && !releaseSettings.source ? (
                <div className="flex flex-wrap items-center justify-between gap-4 rounded-lg border px-4 py-4">
                    <div className="space-y-1">
                        <h2 className="text-base font-semibold">{t("connectSource")}</h2>
                        <p className="text-sm text-muted-foreground">{t("sourceHint")}</p>
                    </div>
                    <Button
                        nativeButton={false}
                        render={<Link to={`${base}/settings/repository`} />}
                    >
                        {t("setupSource")}
                    </Button>
                </div>
            ) : null}

            <Panel
                title={t("currentDeliveryHeading")}
                icon={<TagIcon className="size-4" />}
                count={channels.length}
                action={
                    <Link
                        to={`${base}/channels`}
                        className="text-sm text-link hover:underline"
                    >
                        {t("manageChannels")}
                    </Link>
                }
            >
                {channels.length === 0 ? (
                    <p className="px-4 py-4 text-sm text-muted-foreground">{t("noChannels")}</p>
                ) : (
                    <ul className="divide-y">
                        {channels.map((channel) => {
                            const enabled = !!channel.policy?.enabled;
                            return (
                                <li
                                    key={channel.id}
                                    className="flex items-center justify-between gap-4 px-4 py-3"
                                >
                                    <div className="min-w-0 space-y-1">
                                        <div className="flex items-center gap-2">
                                            <Link
                                                to={`${base}/channels/${channel.id}`}
                                                className="font-medium text-link hover:underline"
                                            >
                                                {channel.name}
                                            </Link>
                                            <code className="rounded bg-muted px-1.5 py-0.5 text-xs">
                                                {channel.slug}
                                            </code>
                                        </div>
                                        <p className="text-xs text-muted-foreground">
                                            {enabled ? t("deployed") : t("channelDisabled")}
                                        </p>
                                    </div>
                                    <Badge variant={enabled ? "outline" : "secondary"}>
                                        {enabled ? t("enabled") : t("disabled")}
                                    </Badge>
                                </li>
                            );
                        })}
                    </ul>
                )}
            </Panel>

            <div className="grid gap-4 lg:grid-cols-2">
                <Panel
                    title={t("needsAttentionHeading")}
                    icon={<CircleAlertIcon className="size-4" />}
                    count={alerts.length}
                >
                    {alerts.length === 0 ? (
                        <div className="px-4 py-4 text-sm">
                            <p className="font-medium">{t("checkAllClear")}</p>
                            <p className="mt-1 text-xs text-muted-foreground">
                                {t("checkAllClearDesc")}
                            </p>
                        </div>
                    ) : (
                        <ul className="space-y-2 px-4 py-3 text-sm">
                            {alerts.map((alert) => (
                                <li
                                    key={alert.text}
                                    className="flex items-center gap-2"
                                >
                                    <span className="size-1.5 shrink-0 rounded-full bg-muted-foreground" />
                                    <Link
                                        to={alert.to}
                                        className="text-link hover:underline"
                                    >
                                        {alert.text}
                                    </Link>
                                </li>
                            ))}
                        </ul>
                    )}
                </Panel>

                <Panel
                    title={t("recentReleasesHeading")}
                    icon={<PackageIcon className="size-4" />}
                    count={data.releases.length}
                    action={
                        <Link
                            to={`${base}/releases`}
                            className="text-sm text-link hover:underline"
                        >
                            {t("viewAll")}
                        </Link>
                    }
                >
                    {data.releases.length === 0 ? (
                        <div className="px-4 py-4 text-sm">
                            <p className="font-medium">{t("noReleases")}</p>
                            <p className="mt-1 text-xs text-muted-foreground">
                                {t("noReleasesDesc")}
                            </p>
                        </div>
                    ) : (
                        <ul className="divide-y">
                            {data.releases.slice(0, 5).map((release) => (
                                <li
                                    key={release.id}
                                    className="flex items-center justify-between gap-3 px-4 py-2.5 text-sm"
                                >
                                    <div className="min-w-0">
                                        <Link
                                            to={`${base}/releases/${release.id}`}
                                            className="font-medium hover:underline"
                                        >
                                            {release.version}
                                        </Link>
                                        <p className="text-xs text-muted-foreground">
                                            {release.channelName} ·{" "}
                                            {t("releaseCreatedAt", {
                                                time: formatDateTime(release.createdAt, locale),
                                            })}
                                        </p>
                                    </div>
                                    {release.state ? (
                                        <Badge variant="outline">{stateLabel(release.state)}</Badge>
                                    ) : null}
                                </li>
                            ))}
                        </ul>
                    )}
                </Panel>

                <Panel
                    title={t("recentAnnouncements")}
                    icon={<MegaphoneIcon className="size-4" />}
                    count={data.announcements.length}
                    action={
                        <Link
                            to={`${base}/announcements`}
                            className="text-sm text-link hover:underline"
                        >
                            {t("viewAll")}
                        </Link>
                    }
                >
                    {data.announcements.length === 0 ? (
                        <p className="px-4 py-4 text-sm text-muted-foreground">
                            {t("noAnnouncements")}
                        </p>
                    ) : (
                        <ul className="divide-y">
                            {data.announcements.slice(0, 5).map((item) => (
                                <li
                                    key={item.id}
                                    className="flex items-center justify-between gap-3 px-4 py-2.5 text-sm"
                                >
                                    <Link
                                        to={`${base}/announcements/${item.id}`}
                                        className="truncate text-link hover:underline"
                                    >
                                        {item.title ?? t("missingDefaultContent")}
                                    </Link>
                                    <div className="flex shrink-0 items-center gap-1.5">
                                        {item.title === null ? (
                                            <Badge
                                                variant="outline"
                                                className="border-warning/40 text-warning"
                                            >
                                                {t("missingDefaultBadge")}
                                            </Badge>
                                        ) : null}
                                        <Badge variant="outline">{stateLabel(item.state)}</Badge>
                                    </div>
                                </li>
                            ))}
                        </ul>
                    )}
                </Panel>

                <Panel
                    title={t("runStatusHeading")}
                    icon={<CircleCheckIcon className="size-4" />}
                >
                    <ul className="divide-y text-sm">
                        <li className="flex items-center justify-between gap-3 px-4 py-3">
                            <div className="min-w-0">
                                <p className="flex items-center gap-2 font-medium">
                                    <KeyRoundIcon className="size-4 text-muted-foreground" />
                                    {t("signingKeysLabel")}
                                </p>
                                <p className="mt-1 pl-6 text-xs text-muted-foreground">
                                    {t("signingKeysBreakdown", {
                                        sparkle: sparkleKeys,
                                        repo: repoKeys,
                                    })}
                                </p>
                            </div>
                            <Badge variant={activeKeys.length === 0 ? "secondary" : "outline"}>
                                {activeKeys.length === 0
                                    ? t("signingKeysUnused")
                                    : t("signingKeysCount", { count: activeKeys.length })}
                            </Badge>
                        </li>
                        <li className="flex items-center justify-between gap-3 px-4 py-3">
                            <div className="min-w-0">
                                <p className="flex items-center gap-2 font-medium">
                                    <HardDriveIcon className="size-4 text-muted-foreground" />
                                    {t("mirrorsLabel")}
                                </p>
                                <p className="mt-1 pl-6 text-xs text-muted-foreground">
                                    {t("mirrorsRequired", { count: requiredMirrors })}
                                </p>
                            </div>
                            <Badge variant="outline">
                                {t("mirrorsEnabled", {
                                    enabled: enabledMirrors,
                                    total: data.mirrors.length,
                                })}
                            </Badge>
                        </li>
                        <li className="flex items-center justify-between gap-3 px-4 py-3">
                            <div className="min-w-0">
                                <p className="flex items-center gap-2 font-medium">
                                    <RadioIcon className="size-4 text-muted-foreground" />
                                    {t("lobbyLabel")}
                                </p>
                                <p className="mt-1 pl-6 text-xs text-muted-foreground">
                                    {t("lobbyCount", { count: lobbyServices.length })}
                                    {lobbyAlerts > 0
                                        ? ` · ${t("lobbyAlerts", { count: lobbyAlerts })}`
                                        : null}
                                </p>
                            </div>
                            <Badge variant="outline">{tLobby(lobbyStatusKey)}</Badge>
                        </li>
                    </ul>
                </Panel>
            </div>
        </div>
    );
}
