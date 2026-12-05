import { AdminPage } from "@/components/admin-page";
import { requireServerSession } from "@/infrastructure/auth/server";
import { ApiError } from "@/infrastructure/http/errors";
import { getOrganization } from "@/modules/organizations/service";
import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";

import { OrganizationSettingsForm } from "./organization-settings-form";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
    const t = await getTranslations("OrgSettings");
    return { title: t("title") };
}

export default async function OrganizationSettingsPage(
    {
        params,
    }: {
        params: Promise<{ orgId: string }>;
    },
) {
    const { orgId } = await params;
    const [session, t, tOrgs] = await Promise.all([
        requireServerSession(),
        getTranslations("OrgSettings"),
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
