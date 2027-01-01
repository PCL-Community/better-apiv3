import { createFileRoute } from "@tanstack/react-router";
import { useTranslations } from "use-intl";

import { notFound, searchFields } from "@/app/navigation";
import { hasRequiredRole } from "@/features/organizations/roles";
import { releaseDetail } from "@/features/releases/detail";
import Page from "@/features/releases/release-detail";
import { releaseOptions } from "@/features/releases/settings";

export const Route = createFileRoute(
    "/admin/_shell/organizations/$orgId/projects/$projectId/releases/$releaseId",
)({
    validateSearch: (values: Record<string, unknown>) =>
        searchFields(values, "q", "state", "channel", "cursor"),
    staticData: { breadcrumb: "release" },
    loader: async ({ context, params }) => {
        const { queryClient, organization } = context;
        const [result] = await Promise.all([
            queryClient.query(releaseDetail(params, params.releaseId)),
            hasRequiredRole(organization.role, "maintainer")
                && queryClient.query(releaseOptions(params)),
        ]);
        if (!result.plan) {
            notFound();
        }
    },
    component: Screen,
});

function Screen() {
    const { account, organization, project } = Route.useRouteContext();
    const params = Route.useParams();
    const title = useTranslations("Releases")("detailTitle");
    return (
        <>
            <title>{`${title} | better-apiv3`}</title>
            <Page
                key={params.releaseId}
                scope={params}
                project={project}
                organization={organization}
                userId={account.user.id}
                publicBase={account.publicBase}
            />
        </>
    );
}
