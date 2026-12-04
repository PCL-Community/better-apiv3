import { AdminPage } from "@/components/admin-page";
import { requireServerSession } from "@/infrastructure/auth/server";
import { ApiError } from "@/infrastructure/http/errors";
import { getOrganization } from "@/modules/organizations/service";
import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { OrganizationSettingsForm } from "./organization-settings-form";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
    title: "组织设置",
};

export default async function OrganizationSettingsPage(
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

    return (
        <AdminPage
            breadcrumbs={[
                { label: "组织", href: "/admin" },
                { label: organization.name, href: `/admin/organizations/${orgId}` },
                { label: "设置" },
            ]}
            title="组织设置"
        >
            <OrganizationSettingsForm
                organization={organization}
                canManage={organization.role === "owner"}
            />
        </AdminPage>
    );
}
