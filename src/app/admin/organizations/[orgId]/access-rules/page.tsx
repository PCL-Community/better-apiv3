import { AdminPage } from "@/components/admin-page";
import { AccessRulesManager } from "@/components/admin/access-rules-manager";
import { requireServerSession } from "@/infrastructure/auth/server";
import { ApiError } from "@/infrastructure/http/errors";
import { getOrganization, listAccessRules } from "@/modules/organizations/service";
import type { Metadata } from "next";
import { notFound } from "next/navigation";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
    title: "登录规则",
};

export default async function AccessRulesPage(
    {
        params,
    }: {
        params: Promise<{ orgId: string }>;
    },
) {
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

    const rules = await listAccessRules(session.user.id, orgId);

    return (
        <AdminPage
            breadcrumbs={[
                { label: "组织", href: "/admin" },
                { label: organization.name, href: `/admin/organizations/${orgId}` },
                { label: "登录规则" },
            ]}
            title="登录规则"
        >
            <AccessRulesManager
                organizationId={orgId}
                rules={rules}
                canManage={organization.role === "owner"}
            />
        </AdminPage>
    );
}
