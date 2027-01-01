import { createFileRoute } from "@tanstack/react-router";
import { useTranslations } from "use-intl";

import { Failure } from "@/app/route-error";
import { CopyButton } from "@/components/copy-button";
import { EmptyState } from "@/components/empty-state";
import { OrganizationTable } from "@/features/organizations/organization-table";
import { organizationsOf } from "@/features/security/accounts";
import { AdminPage } from "@/layouts/admin-page";

export const Route = createFileRoute("/admin/_shell/")({
    errorComponent: Failure,
    component: Screen,
});

function Screen() {
    const { account } = Route.useRouteContext();
    const organizations = organizationsOf(account);
    const githubId = account.user.github_id;
    const t = useTranslations("Orgs");
    const bootstrapCommand = `apiv3ctl bootstrap ${githubId} <slug> "<${t("bootstrapOrgNamePlaceholder")}>"`;

    return (
        <>
            <title>{`${t("title")} | better-apiv3`}</title>
            <AdminPage title={t("title")}>
                {organizations.length === 0 ? (
                    <EmptyState
                        title={t("emptyTitle")}
                        description={t("emptyDesc")}
                    >
                        <pre
                            style={{
                                margin: "0 auto",
                                padding: 16,
                                background: "var(--bgColor-muted)",
                                borderRadius: "var(--borderRadius-medium)",
                                textAlign: "left",
                                fontSize: 12,
                                overflowX: "auto",
                                maxWidth: 720,
                            }}
                        >
                            {bootstrapCommand}
                        </pre>
                        <div style={{ display: "flex", justifyContent: "center", marginTop: 12 }}>
                            <CopyButton value={bootstrapCommand} />
                        </div>
                    </EmptyState>
                ) : (
                    <OrganizationTable organizations={organizations} />
                )}
            </AdminPage>
        </>
    );
}
