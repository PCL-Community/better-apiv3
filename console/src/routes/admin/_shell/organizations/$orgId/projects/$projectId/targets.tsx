import { RepoIcon } from "@primer/octicons-react";
import { LinkButton } from "@primer/react";
import { useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { useTranslations } from "use-intl";

import ConsoleLink from "@/components/router-link";
import { projectTargets } from "@/features/projects/queries";
import { TargetManager } from "@/features/projects/target-manager";
import { AdminPage } from "@/layouts/admin-page";

export const Route = createFileRoute(
    "/admin/_shell/organizations/$orgId/projects/$projectId/targets",
)({
    loader: async ({ context, params }) => {
        await context.queryClient.query(projectTargets(params));
    },
    component: Screen,
});

function Screen() {
    const scope = Route.useParams();
    const { organization } = Route.useRouteContext();
    const {
        data: { targets, assignments },
    } = useSuspenseQuery(projectTargets(scope));
    const t = useTranslations("Targets");
    const canManage = organization.role === "owner";
    return (
        <>
            <title>{`${t("metaTitle")} | better-apiv3`}</title>
            <AdminPage
                title={t("title")}
                description={
                    <div className="admin-page-description-row">
                        <span>{t("sourceInfo")}</span>
                        {canManage ? (
                            <LinkButton
                                as={ConsoleLink}
                                leadingVisual={RepoIcon}
                                href={`/admin/organizations/${scope.orgId}/projects/${scope.projectId}/settings/repository`}
                            >
                                {t("manage")}
                            </LinkButton>
                        ) : null}
                    </div>
                }
            >
                <TargetManager
                    organizationId={scope.orgId}
                    projectId={scope.projectId}
                    targets={targets.filter((target) => target.active)}
                    usage={assignments}
                    canManage={canManage}
                />
            </AdminPage>
        </>
    );
}
