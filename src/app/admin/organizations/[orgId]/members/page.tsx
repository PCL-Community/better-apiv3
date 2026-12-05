import { AdminPage } from "@/components/admin-page";
import { MembersManager } from "@/components/admin/members-manager";
import { requireServerSession } from "@/infrastructure/auth/server";
import { ApiError } from "@/infrastructure/http/errors";
import { getOrganization, listMembers } from "@/modules/organizations/service";
import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
    const t = await getTranslations("Members");
    return { title: t("title") };
}

export default async function MembersPage(
    {
        params,
    }: {
        params: Promise<{ orgId: string }>;
    },
) {
    const { orgId } = await params;
    const [session, t, tOrgs] = await Promise.all([
        requireServerSession(),
        getTranslations("Members"),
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

    const members = await listMembers(session.user.id, orgId);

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
