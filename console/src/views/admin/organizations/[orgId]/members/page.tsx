import { AdminPage } from "@/components/admin-page";
import { MembersManager } from "@/components/admin/members-manager";
import type { OrganizationInput } from "@/client/queries";
import { organizationOf, listMembers } from "@/client/accounts";
import { getTranslations } from "@/client/language";

export async function load({ account, params: { orgId }, queries }: OrganizationInput) {
    const organization = organizationOf(account, orgId);
    const members = await listMembers(queries.read, orgId);
    return { title: getTranslations("Members")("title"), orgId, organization, members };
}

export default function MembersPage({
    orgId,
    organization,
    members,
}: Awaited<ReturnType<typeof load>>) {
    const t = getTranslations("Members");
    const tOrgs = getTranslations("Orgs");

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
