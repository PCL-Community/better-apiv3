import { AdminPage } from "@/components/admin-page";
import { StatCard } from "@/components/admin/stat-card";
import { RoleBadge } from "@/components/role-badge";
import { requireServerSession } from "@/infrastructure/auth/server";
import { ApiError } from "@/infrastructure/http/errors";
import { getOrganization, listAccessRules, listMembers } from "@/modules/organizations/service";
import { listOrganizationProjects } from "@/modules/projects/service";
import { PeopleIcon, ProjectIcon, ShieldLockIcon } from "@primer/octicons-react";
import { Link, Text } from "@primer/react";
import type { Metadata } from "next";
import { notFound } from "next/navigation";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
    title: "组织概览",
};

export default async function OrganizationPage(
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

    const [members, rules, projects] = await Promise.all([
        listMembers(session.user.id, orgId),
        listAccessRules(session.user.id, orgId),
        listOrganizationProjects(session.user.id, orgId),
    ]);

    return (
        <AdminPage
            breadcrumbs={[{ label: "组织", href: "/admin" }, { label: organization.name }]}
            title={organization.name}
        >
            <div style={{ display: "grid", gap: 16 }}>
                <div
                    style={{
                        display: "flex",
                        alignItems: "center",
                        gap: 8,
                        color: "var(--fgColor-muted)",
                    }}
                >
                    <Text size="small">当前角色</Text>
                    <RoleBadge role={organization.role}/>
                    <Text size="small" style={{ color: "var(--fgColor-muted)" }}>
                        策略版本 {organization.policyVersion}
                    </Text>
                </div>

                <div className="stat-grid">
                    <StatCard
                        label="项目"
                        value={projects.length}
                        href={`/admin/organizations/${orgId}/projects`}
                        icon={ProjectIcon}
                    />
                    <StatCard
                        label="成员"
                        value={members.length}
                        href={`/admin/organizations/${orgId}/members`}
                        icon={PeopleIcon}
                    />
                    <StatCard
                        label="登录规则"
                        value={rules.length}
                        href={`/admin/organizations/${orgId}/access-rules`}
                        icon={ShieldLockIcon}
                    />
                </div>

                <section
                    style={{
                        display: "grid",
                        gap: 12,
                        padding: 16,
                        border: "1px solid var(--borderColor-default)",
                        borderRadius: "var(--borderRadius-medium)",
                    }}
                >
                    <Text weight="semibold">最近项目</Text>
                    {projects.length === 0
                        ? (
                            <Text size="small" style={{ color: "var(--fgColor-muted)" }}>
                                还没有项目。进入项目页创建第一个项目。
                            </Text>
                        )
                        : (
                            <div style={{ display: "grid", gap: 8 }}>
                                {projects.slice(0, 5).map((project) => (
                                    <div
                                        key={project.id}
                                        style={{
                                            display: "flex",
                                            alignItems: "center",
                                            justifyContent: "space-between",
                                            gap: 12,
                                            padding: "8px 0",
                                            borderTop: "1px solid var(--borderColor-muted)",
                                        }}
                                    >
                                        <div style={{ display: "grid", gap: 2, minWidth: 0 }}>
                                            <Link
                                                href={`/admin/organizations/${orgId}/projects/${project.id}`}
                                                style={{ fontWeight: 600 }}
                                            >
                                                {project.name}
                                            </Link>
                                            <Text size="small"
                                                  style={{ color: "var(--fgColor-muted)" }}>
                                                {project.slug} · {project.defaultLocale} ·{" "}
                                                {project.supportedLocales.length} 种语言
                                            </Text>
                                        </div>
                                    </div>
                                ))}
                            </div>
                        )}
                </section>
            </div>
        </AdminPage>
    );
}
