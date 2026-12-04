import { AdminPage } from "@/components/admin-page";
import { MembersManager } from "@/components/admin/members-manager";
import { requireServerSession } from "@/infrastructure/auth/server";
import { ApiError } from "@/infrastructure/http/errors";
import { getOrganization, listMembers } from "@/modules/organizations/service";
import type { Metadata } from "next";
import { notFound } from "next/navigation";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
    title: "成员",
};

export default async function MembersPage(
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

    const members = await listMembers(session.user.id, orgId);

    return (
        <AdminPage
            breadcrumbs={[
                { label: "组织", href: "/admin" },
                { label: organization.name, href: `/admin/organizations/${orgId}` },
                { label: "成员" },
            ]}
            title="成员"
        >
            <MembersManager
                organizationId={orgId}
                members={members}
                canManage={organization.role === "owner"}
            />
        </AdminPage>
    );
}
