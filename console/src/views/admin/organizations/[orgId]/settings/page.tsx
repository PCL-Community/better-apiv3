import { AdminPage } from "@/components/admin-page";
import { ApiClientError as ApiError } from "@/lib/api";
import { getOrganization } from "@/client/accounts";
import type { Metadata } from "next";
import { getTranslations } from "@/client/language";
import { notFound } from "@/client/navigation";

import { OrganizationSettingsForm } from "./organization-settings-form";

export async function generateMetadata(): Promise<Metadata> {
    const t = await getTranslations("OrgSettings");
    return { title: t("title") };
}

export default async function OrganizationSettingsPage({
    params,
}: {
    params: Promise<{ orgId: string }>;
}) {
    const { orgId } = await params;
    const [t, tOrgs] = await Promise.all([getTranslations("OrgSettings"), getTranslations("Orgs")]);

    let organization;

    try {
        organization = await getOrganization(orgId);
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
