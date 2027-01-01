import { AdminPage } from "@/components/admin-page";
import { AccessRulesManager } from "@/components/admin/access-rules-manager";
import type { OrganizationInput } from "@/client/queries";
import { organizationOf, listAccessRules } from "@/client/accounts";
import { getTranslations } from "@/client/language";

export async function load({ account, params: { orgId }, queries }: OrganizationInput) {
    const organization = organizationOf(account, orgId);
    const rules = await listAccessRules(queries.read, orgId);
    return { title: getTranslations("AccessRules")("title"), orgId, organization, rules };
}

export default function AccessRulesPage({
    orgId,
    organization,
    rules,
}: Awaited<ReturnType<typeof load>>) {
    const t = getTranslations("AccessRules");
    const tOrgs = getTranslations("Orgs");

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
