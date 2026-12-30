import { AdminPage } from "@/components/admin-page";
import { AccessRulesManager } from "@/components/admin/access-rules-manager";
import { ApiClientError as ApiError } from "@/lib/api";
import { getOrganization, listAccessRules } from "@/client/accounts";
import type { Metadata } from "next";
import { getTranslations } from "@/client/language";
import { notFound } from "@/client/navigation";

export async function generateMetadata(): Promise<Metadata> {
    const t = await getTranslations("AccessRules");
    return { title: t("title") };
}

export default async function AccessRulesPage({ params }: { params: Promise<{ orgId: string }> }) {
    const { orgId } = await params;
    const [t, tOrgs] = await Promise.all([getTranslations("AccessRules"), getTranslations("Orgs")]);

    let organization;

    try {
        organization = await getOrganization(orgId);
    } catch (error) {
        if (error instanceof ApiError && error.status === 404) {
            notFound();
        }
        throw error;
    }

    const rules = await listAccessRules(orgId);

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
