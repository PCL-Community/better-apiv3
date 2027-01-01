import { useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { useTranslations } from "use-intl";

import { notFound, searchFields } from "@/app/navigation";
import { CursorPagination } from "@/components/cursor-pagination";
import { ChannelView } from "@/features/channels/channel-view";
import { distributionOptions } from "@/features/distribution/queries";
import { mirrorOptions } from "@/features/mirrors/queries";
import { hasRequiredRole } from "@/features/organizations/roles";
import { projectChannels, projectTargets } from "@/features/projects/queries";
import { publicationAccess } from "@/features/releases/access";
import { releaseList } from "@/features/releases/list";
import {
    buildProfile,
    channelSettings,
    currentUpdates,
    releaseOptions,
} from "@/features/releases/settings";
import { AdminPage } from "@/layouts/admin-page";

export const Route = createFileRoute(
    "/admin/_shell/organizations/$orgId/projects/$projectId/channels/$channelId",
)({
    validateSearch: (values: Record<string, unknown>) => searchFields(values, "tab", "cursor"),
    loaderDeps: ({ search }) => search,
    staticData: { breadcrumb: "channel" },

    loader: async ({ params, context, deps }) => {
        const {
            queryClient,
            organization: { role },
        } = context;
        const { channelId } = params;
        const tab =
            deps.tab === "history" || (deps.tab === "settings" && role !== "viewer")
                ? deps.tab
                : "overview";
        const showTargets = tab === "settings" && hasRequiredRole(role, "maintainer");
        const configure = tab === "settings" && role === "owner";
        const list = {
            scope: "plans" as const,
            channel: channelId,
            limit: tab === "history" ? 50 : 4,
            cursor: tab === "history" ? deps.cursor : undefined,
        };
        const [channels] = await Promise.all([
            queryClient.query(projectChannels(params)),
            queryClient.query(releaseList(params, list)),
            queryClient.query(releaseOptions(params)),
            showTargets && queryClient.query(projectTargets(params)),
            configure && queryClient.query(distributionOptions(params)),
            configure && queryClient.query(mirrorOptions(params)),
        ]);
        const channel = channels.find((item) => item.id === channelId) ?? notFound();
        return { channel, tab, configure, showTargets, list } as const;
    },
    component: Screen,
});

function Screen() {
    const { tab, configure, showTargets, list, channel: initial } = Route.useLoaderData();
    const scope = Route.useParams();
    const {
        project,
        organization: { role },
        account: {
            user: { id: userId },
        },
    } = Route.useRouteContext();
    const { data: channels } = useSuspenseQuery(projectChannels(scope));
    const channel = channels.find((item) => item.id === scope.channelId) ?? initial;
    const channelCount = channels.length;
    const { data: build } = useQuery({ ...projectTargets(scope), enabled: showTargets });
    const { data: distribution } = useQuery({ ...distributionOptions(scope), enabled: configure });
    const { data: mirrors } = useQuery({ ...mirrorOptions(scope), enabled: configure });
    const targets = showTargets ? (build?.targets ?? []) : [];
    const available = {
        apt: configure && !!distribution?.settings.apt?.enabled,
        rpm: configure && !!distribution?.settings.rpm?.enabled,
        sparkle: configure && !!distribution?.settings.sparkle?.enabled,
        mirrors: configure && !!mirrors?.some((mirror) => mirror.enabled),
    };
    const title = useTranslations("Channels")("detailMetaTitle");
    const { orgId, projectId, channelId } = scope;
    const { data: settings } = useSuspenseQuery(releaseOptions(scope));
    const access = publicationAccess(settings, userId, project, role);
    const projectPath = `/admin/organizations/${orgId}/projects/${projectId}`;
    const requiresOwner =
        role !== "owner" && settings.channels.some((c) => c.id === channelId && !!c.policy);
    const options = releaseList(scope, list);
    const { data: page } = useSuspenseQuery({
        ...options,
        refetchInterval: tab === "settings" ? false : options.refetchInterval,
    });
    const plans = page.items.filter((item) => item.kind === "plan");

    return (
        <>
            <title>{`${title} | better-apiv3`}</title>
            <AdminPage title={channel.name}>
                <ChannelView
                    key={channel.id}
                    scope={scope}
                    projectPath={projectPath}
                    tab={tab}
                    profile={tab === "settings" && access?.owner ? buildProfile(settings) : null}
                    available={available}
                    channel={channel}
                    editable={role !== "viewer"}
                    access={access}
                    plans={plans}
                    dashboard={
                        tab === "settings" && access
                            ? (channelSettings(settings, projectId, channelId)[0] ?? null)
                            : null
                    }
                    targets={targets.filter((target) => target.delivery === "direct")}
                    deletionRequiresOwner={requiresOwner}
                    canDelete={!requiresOwner && channelCount > 1 && !plans.length}
                    update={
                        currentUpdates(settings).find((item) => item.channelId === channelId)
                        ?? null
                    }
                />
                {tab === "history" && (
                    <CursorPagination
                        page={page}
                        href={(cursor) =>
                            `${projectPath}/channels/${channelId}?tab=history&cursor=${encodeURIComponent(
                                cursor,
                            )}`
                        }
                    />
                )}
            </AdminPage>
        </>
    );
}
