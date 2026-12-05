import { ProjectPage } from "@/components/admin-page";
import { requireServerSession } from "@/infrastructure/auth/server";
import { ApiError } from "@/infrastructure/http/errors";
import { getOrganizationRole } from "@/modules/access/service";
import { getOrganization } from "@/modules/organizations/service";
import { getOrganizationProject } from "@/modules/projects/service";
import { KeyIcon } from "@primer/octicons-react";
import { LinkButton, Text } from "@primer/react";
import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";

import { ProjectSettingsForm } from "./project-settings-form";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
    const t = await getTranslations("ProjectSettings");
    return {
        title: t("title"),
    };
}

export default async function ProjectSettingsPage(
    {
        params,
    }: {
        params: Promise<{ orgId: string; projectId: string }>;
    },
) {
    const { orgId, projectId } = await params;
    const [session, t, tOrgs, tProjects] = await Promise.all([
        requireServerSession(),
        getTranslations("ProjectSettings"),
        getTranslations("Orgs"),
        getTranslations("Projects"),
    ]);

    let organization;
    let role;
    let project;
    try {
        [organization, role, project] = await Promise.all([
            getOrganization(session.user.id, orgId),
            getOrganizationRole(session.user.id, orgId),
            getOrganizationProject(session.user.id, orgId, projectId),
        ]);
    } catch (error) {
        if (error instanceof ApiError && error.status === 404) {
            notFound();
        }
        throw error;
    }

    if (!role) {
        notFound();
    }

    return (
        <ProjectPage
            organizationId={orgId}
            projectId={projectId}
            breadcrumbs={[
                { label: tOrgs("title"), href: "/admin" },
                { label: organization.name, href: `/admin/organizations/${orgId}` },
                { label: tProjects("title"), href: `/admin/organizations/${orgId}/projects` },
                {
                    label: project.name,
                    href: `/admin/organizations/${orgId}/projects/${projectId}`,
                },
                { label: t("breadcrumb") },
            ]}
            title={t("title")}
        >
            <div className="gh-settings-stack">
                <ProjectSettingsForm
                    project={project}
                    canManage={role !== "viewer"}
                    canManageLocales={role === "maintainer" || role === "owner"}
                />
                <section className="gh-box">
                    <div className="gh-box-header">
                        <span className="gh-box-title">
                            <KeyIcon size={16}/>
                            <span>{t("signingSectionTitle")}</span>
                        </span>
                    </div>
                    <div className="gh-box-row">
                        <div style={{ display: "grid", gap: 4, minWidth: 0 }}>
                            <Text weight="semibold" size="small">
                                {t("signingPublicKeyTitle")}
                            </Text>
                            <Text size="small" style={{ color: "var(--fgColor-muted)" }}>
                                {t("signingPublicKeyDesc")}
                            </Text>
                        </div>
                        <LinkButton
                            size="small"
                            href={`/admin/organizations/${orgId}/projects/${projectId}/settings/signing-keys`}
                        >
                            {t("manageSigningKeys")}
                        </LinkButton>
                    </div>
                </section>
            </div>
        </ProjectPage>
    );
}
