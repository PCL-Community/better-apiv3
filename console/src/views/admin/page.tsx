import { AdminPage } from "@/components/admin-page";
import { CopyButton } from "@/components/admin/copy-button";
import { EmptyState } from "@/components/admin/empty-state";
import { OrganizationTable } from "@/components/admin/organization-table";
import { organizationsOf } from "@/client/accounts";
import type { PageInput } from "@/client/queries";

import { getTranslations } from "@/client/language";

export async function load({ account }: PageInput) {
    return {
        title: getTranslations("Orgs")("title"),
        organizations: organizationsOf(account),
        githubId: account.user.github_id,
    };
}

export default function AdminHomePage({
    organizations,
    githubId,
}: Awaited<ReturnType<typeof load>>) {
    const t = getTranslations("Orgs");
    const bootstrapCommand = `apiv3ctl bootstrap ${githubId} <slug> "<${t("bootstrapOrgNamePlaceholder")}>"`;

    return (
        <AdminPage
            breadcrumbs={[{ label: t("title") }]}
            title={t("title")}
        >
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
    );
}
