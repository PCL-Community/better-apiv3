import { AdminPage } from "@/components/admin-page";
import { AuditLogViewer } from "@/components/admin/audit-log-viewer";
import { requireServerSession } from "@/infrastructure/auth/server";
import { ApiError } from "@/infrastructure/http/errors";
import { listOrganizationAuditLogs } from "@/modules/audit/service";
import { getOrganization } from "@/modules/organizations/service";
import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";

export const dynamic = "force-dynamic";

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
    const [session, t, tOrgs] = await Promise.all([
        requireServerSession(),
        getTranslations("Audit"),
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

    const initialData = await listOrganizationAuditLogs(session.user.id, orgId, { limit: 50 });

    return (
        <AdminPage
            breadcrumbs={[
                { label: tOrgs("title"), href: "/admin" },
                { label: organization.name, href: `/admin/organizations/${orgId}` },
                { label: t("title") },
            ]}
            title={t("title")}
        >
            <AuditLogViewer organizationId={orgId} initialData={initialData}/>
        </AdminPage>
    );
}
