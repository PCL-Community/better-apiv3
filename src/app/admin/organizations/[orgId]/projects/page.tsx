import { AdminPage } from "@/components/admin-page";
import { ProjectTable } from "@/components/admin/project-table";
import { requireServerSession } from "@/infrastructure/auth/server";
import { ApiError } from "@/infrastructure/http/errors";
import { getOrganization } from "@/modules/organizations/service";
import { listOrganizationProjects } from "@/modules/projects/service";
import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
    const t = await getTranslations("Projects");
    return { title: t("title") };
}

export default async function ProjectsPage(
    {
        params,
    }: {
        params: Promise<{ orgId: string }>;
    },
) {
    const { orgId } = await params;
    const [session, t, tOrgs] = await Promise.all([
        requireServerSession(),
        getTranslations("Projects"),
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

    const projects = await listOrganizationProjects(session.user.id, orgId);
    const canManage = organization.role !== "viewer";

    return (
        <AdminPage
            breadcrumbs={[
                { label: tOrgs("title"), href: "/admin" },
                { label: organization.name, href: `/admin/organizations/${orgId}` },
                { label: t("title") },
            ]}
            title={t("title")}
        >
            <ProjectTable
                organizationId={orgId}
                projects={projects}
                canManage={canManage}
            />
        </AdminPage>
    );
}
