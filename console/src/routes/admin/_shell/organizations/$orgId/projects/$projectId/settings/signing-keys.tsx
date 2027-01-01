import { createFileRoute } from "@tanstack/react-router";
import { useTranslations } from "use-intl";

import { searchFields } from "@/app/navigation";
import { signingKeyUsageValues } from "@/features/distribution/model";
import { keyHistory } from "@/features/distribution/queries";
import { releaseOptions } from "@/features/releases/settings";
import Page from "@/features/signing/signing-keys";

export const Route = createFileRoute(
    "/admin/_shell/organizations/$orgId/projects/$projectId/settings/signing-keys",
)({
    validateSearch: (values: Record<string, unknown>) => {
        const { usage, cursor } = searchFields(values, "usage", "cursor");
        return { usage: signingKeyUsageValues.find((item) => item === usage), cursor };
    },
    loaderDeps: ({ search }) => search,

    staticData: { breadcrumb: "settings" },
    loader: async ({ context, params, deps, location }) => {
        if (context.currentPath() === location.pathname) {
            return;
        }
        const { queryClient } = context;
        await Promise.all([
            queryClient.query(releaseOptions(params)),
            queryClient.query(keyHistory(params, deps)),
        ]);
    },
    component: Screen,
});

function Screen() {
    const { organization, project } = Route.useRouteContext();
    return (
        <>
            <title>{`${useTranslations("SigningKeys")("title")} | better-apiv3`}</title>
            <Page
                role={organization.role}
                project={project}
                filters={Route.useSearch()}
            />
        </>
    );
}
