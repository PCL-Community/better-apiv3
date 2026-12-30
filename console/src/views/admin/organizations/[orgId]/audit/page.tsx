import { AdminPage } from "@/components/admin-page";
import { AuditLogViewer } from "@/components/admin/audit-log-viewer";
import { ApiClientError as ApiError } from "@/lib/api";
import { listOrganizationAuditLogs, getOrganization } from "@/client/accounts";
import type { Metadata } from "next";
import { getTranslations } from "@/client/language";
import { notFound } from "@/client/navigation";

export async function generateMetadata(): Promise<Metadata> {
    const t = await getTranslations("Audit");
    return { title: t("title") };
}

export default async function OrganizationAuditPage({
    params,
}: {
    params: Promise<{ orgId: string }>;
}) {
    const { orgId } = await params;
    const [t, tOrgs] = await Promise.all([getTranslations("Audit"), getTranslations("Orgs")]);

    let organization;

    try {
        organization = await getOrganization(orgId);
    } catch (error) {
        if (error instanceof ApiError && error.status === 404) {
            notFound();
        }
        throw error;
    }

    const initialData = await listOrganizationAuditLogs(orgId, { limit: 50 });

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
