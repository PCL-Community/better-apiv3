import { AdminPage } from "@/components/admin-page";
import type { OrganizationInput } from "@/client/queries";
import { organizationOf } from "@/client/accounts";
import { getTranslations } from "@/client/language";

import { OrganizationSettingsForm } from "./organization-settings-form";

export async function load({ account, params: { orgId } }: OrganizationInput) {
    const organization = organizationOf(account, orgId);

    return { title: getTranslations("OrgSettings")("title"), orgId, organization };
}

export default function OrgSettingsPage({ orgId, organization }: Awaited<ReturnType<typeof load>>) {
    const t = getTranslations("OrgSettings");
    const tOrgs = getTranslations("Orgs");

    return (
        <AdminPage
            breadcrumbs={[
                { label: tOrgs("title"), href: "/admin" },
                { label: organization.name, href: `/admin/organizations/${orgId}` },
                { label: t("breadcrumb") },
            ]}
            title={t("title")}
        >
            <OrganizationSettingsForm
                organization={organization}
                canManage={organization.role === "owner"}
            />
        </AdminPage>
    );
}
