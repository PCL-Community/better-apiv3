import { ProjectPage } from "@/components/admin-page";
import { requireServerSession } from "@/infrastructure/auth/server";
import { ApiError } from "@/infrastructure/http/errors";
import { getOrganizationRole } from "@/modules/access/service";
import { getOrganization } from "@/modules/organizations/service";
import { getOrganizationProject } from "@/modules/projects/service";
import { KeyIcon } from "@primer/octicons-react";
import { LinkButton, Text } from "@primer/react";
import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { ProjectSettingsForm } from "./project-settings-form";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
    title: "项目设置",
};

export default async function ProjectSettingsPage(
    {
        params,
    }: {
        params: Promise<{ orgId: string; projectId: string }>;
    },
) {
    const { orgId, projectId } = await params;
    const session = await requireServerSession();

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
                { label: "组织", href: "/admin" },
                { label: organization.name, href: `/admin/organizations/${orgId}` },
                { label: "项目", href: `/admin/organizations/${orgId}/projects` },
                {
                    label: project.name,
                    href: `/admin/organizations/${orgId}/projects/${projectId}`,
                },
                { label: "设置" },
            ]}
            title="项目设置"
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
                            <span>签名与安全</span>
                        </span>
                    </div>
                    <div className="gh-box-row">
                        <div style={{ display: "grid", gap: 4, minWidth: 0 }}>
                            <Text weight="semibold" size="small">
                                离线清单签名公钥
                            </Text>
                            <Text size="small" style={{ color: "var(--fgColor-muted)" }}>
                                管理用于校验 ML-DSA-87 与 RSA-4096 双签名的项目公钥，私钥保留在离线环境。
                            </Text>
                        </div>
                        <LinkButton
                            size="small"
                            href={`/admin/organizations/${orgId}/projects/${projectId}/settings/signing-keys`}
                        >
                            管理签名公钥
                        </LinkButton>
                    </div>
                </section>
            </div>
        </ProjectPage>
    );
}
