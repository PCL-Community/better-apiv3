import { createFileRoute } from "@tanstack/react-router";
import { useTranslations } from "use-intl";

import { notFound, searchFields } from "@/app/navigation";
import { hasRequiredRole } from "@/features/organizations/roles";
import { projectTargets } from "@/features/projects/queries";
import { releaseDraft } from "@/features/releases/drafts";
import Page from "@/features/releases/new-release";
import { releaseOptions } from "@/features/releases/settings";

export const Route = createFileRoute(
    "/admin/_shell/organizations/$orgId/projects/$projectId/releases/new",
)({
    validateSearch: (values: Record<string, unknown>) =>
        searchFields(values, "q", "state", "channel", "cursor", "draft", "filterChannel"),
    loaderDeps: ({ search }) => search,
    staticData: { breadcrumb: "newRelease" },
    loader: async ({ context: { queryClient, organization }, params, deps }) => {
        const id = deps.draft;
        if (
            !hasRequiredRole(organization.role, "maintainer")
            || (id !== undefined && !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id))
        ) {
            notFound();
        }
        const [draft] = await Promise.all([
            id ? queryClient.query(releaseDraft(params, id)) : undefined,
            queryClient.query(projectTargets(params)),
            queryClient.query(releaseOptions(params)),
        ]);
        return draft ?? null;
    },
    component: Screen,
});

function Screen() {
    const draft = Route.useLoaderData();
    const { account, organization, project } = Route.useRouteContext();
    const t = useTranslations();
    const title = draft ? t("ReleaseFlow.draftView") : t("Automation.publishAction");
    return (
        <>
            <title>{`${title} | better-apiv3`}</title>
            <Page
                scope={Route.useParams()}
                title={title}
                project={project}
                organization={organization}
                userId={account.user.id}
                draft={draft ?? undefined}
                query={Route.useSearch()}
            />
        </>
    );
}
