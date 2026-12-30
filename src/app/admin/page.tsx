import { AdminPage } from "@/components/admin-page";
import { CopyButton } from "@/components/admin/copy-button";
import { EmptyState } from "@/components/admin/empty-state";
import { OrganizationTable } from "@/components/admin/organization-table";
import { requireServerSession } from "@/infrastructure/auth/server";
import { getEnv } from "@/infrastructure/config";
import { listOrganizations } from "@/modules/organizations/service";

import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
    const t = await getTranslations("Orgs");
    return { title: t("title") };
}

const bootstrapOwnerGithubId = getEnv().BOOTSTRAP_OWNER_GITHUB_ID ?? "<github-id>";

export default async function AdminHomePage() {
    const [session, t] = await Promise.all([requireServerSession(), getTranslations("Orgs")]);
    const organizations = await listOrganizations(session.user.id);
    const bootstrapCommand = `bun run bootstrap:owner \
  --github-id ${bootstrapOwnerGithubId} \
  --org-slug <slug> \
  --org-name "<${t("bootstrapOrgNamePlaceholder")}>"`;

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
