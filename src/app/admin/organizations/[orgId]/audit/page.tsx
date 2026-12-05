import { AdminPage } from "@/components/admin-page";
import { AuditLogViewer } from "@/components/admin/audit-log-viewer";
import { requireServerSession } from "@/infrastructure/auth/server";
import { ApiError } from "@/infrastructure/http/errors";
import { listOrganizationAuditLogs } from "@/modules/audit/service";
import { getOrganization } from "@/modules/organizations/service";
import type { Metadata } from "next";
import { notFound } from "next/navigation";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
    title: "审计日志",
};

export default async function OrganizationAuditPage({
                                                        params,
                                                    }: {
    params: Promise<{ orgId: string }>;
}) {
    const { orgId } = await params;
    const session = await requireServerSession();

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
                { label: "组织", href: "/admin" },
                { label: organization.name, href: `/admin/organizations/${orgId}` },
                { label: "审计日志" },
            ]}
            title="审计日志"
        >
            <AuditLogViewer organizationId={orgId} initialData={initialData}/>
        </AdminPage>
    );
}
