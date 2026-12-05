import { AdminPage } from "@/components/admin-page";
import { AccessRulesManager } from "@/components/admin/access-rules-manager";
import { requireServerSession } from "@/infrastructure/auth/server";
import { ApiError } from "@/infrastructure/http/errors";
import { getOrganization, listAccessRules } from "@/modules/organizations/service";
import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
    const t = await getTranslations("AccessRules");
    return { title: t("title") };
}

export default async function AccessRulesPage(
    {
        params,
    }: {
        params: Promise<{ orgId: string }>;
    },
) {
    const { orgId } = await params;
    const [session, t, tOrgs] = await Promise.all([
        requireServerSession(),
        getTranslations("AccessRules"),
        getTranslations("Orgs"),
    ]);

    let organization;
    try {
        organization = await getOrganization(session.user.id, orgId);
    } catch (error) {
        if (error instanceof ApiError && error.status === 404) {
            notFound();
        }
        throw error;
    }

    const rules = await listAccessRules(session.user.id, orgId);

    return (
        <AdminPage
            breadcrumbs={[
                { label: tOrgs("title"), href: "/admin" },
                { label: organization.name, href: `/admin/organizations/${orgId}` },
                { label: t("title") },
            ]}
            title={t("title")}
        >
            <AccessRulesManager
                organizationId={orgId}
                rules={rules}
                canManage={organization.role === "owner"}
            />
        </AdminPage>
    );
}
