import { AdminPage } from "@/components/admin-page";
import { AuditLogViewer } from "@/components/admin/audit-log-viewer";
import type { OrganizationInput } from "@/client/queries";
import { listOrganizationAuditLogs, organizationOf } from "@/client/accounts";
import { getTranslations } from "@/client/language";

export async function load({ account, params: { orgId }, queries }: OrganizationInput) {
    const organization = organizationOf(account, orgId);
    const initialData = await listOrganizationAuditLogs(queries.fresh, orgId, { limit: 50 });
    return { title: getTranslations("Audit")("title"), orgId, organization, initialData };
}

export default function AuditPage({
    orgId,
    organization,
    initialData,
}: Awaited<ReturnType<typeof load>>) {
    const t = getTranslations("Audit");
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
            <AuditLogViewer
                organizationId={orgId}
                initialData={initialData}
            />
        </AdminPage>
    );
}
