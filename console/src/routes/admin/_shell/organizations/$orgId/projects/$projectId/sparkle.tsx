import { useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { useTranslations } from "use-intl";

import { searchFields } from "@/app/navigation";
import { distributionOptions, sparkleConfig } from "@/features/distribution/queries";
import { projectChannels, projectTargets } from "@/features/projects/queries";
import SparklePage from "@/features/sparkle/overview";
import { feedHistory, feedStatus } from "@/features/sparkle/queries";

export const Route = createFileRoute(
    "/admin/_shell/organizations/$orgId/projects/$projectId/sparkle",
)({
    validateSearch: (values: Record<string, unknown>) =>
        searchFields(values, "tab", "channel", "state"),
    loaderDeps: ({ search }) => search,
    loader: async ({ params, context: { queryClient }, deps }) => {
        if (deps.tab === "settings") {
            await queryClient.query(distributionOptions(params));
            return;
        }

        const channels = await queryClient.query(projectChannels(params));
        const channel = channels.find((c) => c.id === deps.channel)?.id;
        const selected = channel ?? channels[0]?.id;
        await Promise.all([
            queryClient.query(distributionOptions(params)),
            queryClient.query(projectTargets(params)),
            deps.tab === "publications"
                ? queryClient.infiniteQuery(feedHistory(params, channel, deps.state))
                : selected && queryClient.query(feedStatus(params, selected)),
        ]);
    },
    component: Screen,
});

function Screen() {
    const { organization, account, project } = Route.useRouteContext();
    const scope = Route.useParams();
    const query = Route.useSearch();
    const tab = query.tab === "settings" || query.tab === "publications" ? query.tab : "overview";
    const { data } = useSuspenseQuery(distributionOptions(scope));
    const { data: channels = [] } = useQuery({
        ...projectChannels(scope),
        enabled: tab !== "settings",
    });
    const { data: build } = useQuery({ ...projectTargets(scope), enabled: tab !== "settings" });
    return (
        <>
            <title>{`${useTranslations("Sparkle")("metaTitle")} | better-apiv3`}</title>
            <SparklePage
                project={project}
                organization={organization}
                config={sparkleConfig(data)}
                channels={tab === "settings" ? [] : channels}
                targets={build?.targets ?? []}
                tab={tab}
                publicBase={account.publicBase}
            />
        </>
    );
}
