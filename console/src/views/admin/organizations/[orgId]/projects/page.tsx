import { AdminPage } from "@/components/admin-page";
import { ProjectTable } from "@/components/admin/project-table";
import { ApiClientError as ApiError } from "@/lib/api";
import { getOrganization } from "@/client/accounts";
import { listOrganizationProjects } from "@/client/projects";
import type { Metadata } from "next";
import { getTranslations } from "@/client/language";
import { notFound } from "@/client/navigation";

export async function generateMetadata(): Promise<Metadata> {
    const t = await getTranslations("Projects");
    return { title: t("title") };
}

export default async function ProjectsPage({ params }: { params: Promise<{ orgId: string }> }) {
    const { orgId } = await params;
    const [t, tOrgs] = await Promise.all([getTranslations("Projects"), getTranslations("Orgs")]);

    let organization;

    try {
        organization = await getOrganization(orgId);
    } catch (error) {
        if (error instanceof ApiError && error.status === 404) {
            notFound();
        }
        throw error;
    }

    const projects = await listOrganizationProjects(orgId);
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
