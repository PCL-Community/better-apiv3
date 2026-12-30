import { AdminPage } from "@/components/admin-page";
import { MembersManager } from "@/components/admin/members-manager";
import { ApiClientError as ApiError } from "@/lib/api";
import { getOrganization, listMembers } from "@/client/accounts";
import type { Metadata } from "next";
import { getTranslations } from "@/client/language";
import { notFound } from "@/client/navigation";

export async function generateMetadata(): Promise<Metadata> {
    const t = await getTranslations("Members");
    return { title: t("title") };
}

export default async function MembersPage({ params }: { params: Promise<{ orgId: string }> }) {
    const { orgId } = await params;
    const [t, tOrgs] = await Promise.all([getTranslations("Members"), getTranslations("Orgs")]);

    let organization;

    try {
        organization = await getOrganization(orgId);
    } catch (error) {
        if (error instanceof ApiError && error.status === 404) {
            notFound();
        }
        throw error;
    }

    const members = await listMembers(orgId);

    return (
        <AdminPage
            breadcrumbs={[
                { label: tOrgs("title"), href: "/admin" },
                { label: organization.name, href: `/admin/organizations/${orgId}` },
                { label: t("title") },
            ]}
            title={t("title")}
        >
            <MembersManager
                organizationId={orgId}
                members={members}
                canManage={organization.role === "owner"}
            />
        </AdminPage>
    );
}
