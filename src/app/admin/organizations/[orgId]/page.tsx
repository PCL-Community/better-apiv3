import { AdminPage } from "@/components/admin-page";
import { EmptyState } from "@/components/admin/empty-state";
import { StatCard } from "@/components/admin/stat-card";
import { RoleBadge } from "@/components/role-badge";
import { requireServerSession } from "@/infrastructure/auth/server";
import { ApiError } from "@/infrastructure/http/errors";
import { getOrganization, listAccessRules, listMembers } from "@/modules/organizations/service";
import { listOrganizationProjects } from "@/modules/projects/service";
import { PeopleIcon, ProjectIcon, ShieldLockIcon } from "@primer/octicons-react";
import { CounterLabel, Label, Link } from "@primer/react";
import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
    const t = await getTranslations("Orgs");
    return { title: t("overviewTitle") };
}

export default async function OrganizationPage(
    {
        params,
    }: {
        params: Promise<{ orgId: string }>;
    },
) {
    const { orgId } = await params;
    const [session, t, tNav] = await Promise.all([
        requireServerSession(),
        getTranslations("Orgs"),
        getTranslations("Nav"),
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

    const [members, rules, projects] = await Promise.all([
        listMembers(session.user.id, orgId),
        listAccessRules(session.user.id, orgId),
        listOrganizationProjects(session.user.id, orgId),
    ]);

    return (
        <AdminPage
            breadcrumbs={[{ label: t("title"), href: "/admin" }, { label: organization.name }]}
            title={organization.name}
        >
            <div style={{ display: "grid", gap: 16 }}>
                <div className="gh-meta-strip">
                    <code className="gh-code">{organization.slug}</code>
                    <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                        <span>{t("currentRole")}</span>
                        <RoleBadge role={organization.role}/>
                    </span>
                    <span>{t("policyVersionValue", { version: organization.policyVersion })}</span>
                </div>

                <div className="stat-grid">
                    <StatCard
                        label={tNav("projects")}
                        value={projects.length}
                        href={`/admin/organizations/${orgId}/projects`}
                        icon={ProjectIcon}
                    />
                    <StatCard
                        label={tNav("members")}
                        value={members.length}
                        href={`/admin/organizations/${orgId}/members`}
                        icon={PeopleIcon}
                    />
                    <StatCard
                        label={tNav("accessRules")}
                        value={rules.length}
                        href={`/admin/organizations/${orgId}/access-rules`}
                        icon={ShieldLockIcon}
                    />
                </div>

                <section className="gh-box">
                    <div className="gh-box-header">
                        <span className="gh-box-title">
                            <ProjectIcon size={16}/>
                            <span>{t("recentProjects")}</span>
                            <CounterLabel>{projects.length}</CounterLabel>
                        </span>
                        <Link href={`/admin/organizations/${orgId}/projects`}
                              style={{ fontSize: 12 }}>
                            {t("viewAll")}
                        </Link>
                    </div>
                    {projects.length === 0
                        ? (
                            <EmptyState
                                variant="plain"
                                title={t("noProjectsTitle")}
                                description={t("noProjectsDesc")}
                            />
                        )
                        : (
                            <div className="gh-box-list">
                                {projects.slice(0, 5).map((project) => (
                                    <div
                                        key={project.id}
                                        className="gh-box-row gh-box-row-interactive"
                                    >
                                        <div style={{ display: "grid", gap: 4, minWidth: 0 }}>
                                            <Link
                                                href={`/admin/organizations/${orgId}/projects/${project.id}`}
                                                style={{ fontWeight: 600 }}
                                            >
                                                {project.name}
                                            </Link>
                                            <div className="gh-meta-strip">
                                                <code className="gh-code">{project.slug}</code>
                                                <span>
                                                    {t(
                                                        "localeCount",
                                                        { count: project.supportedLocales.length },
                                                    )}
                                                </span>
                                            </div>
                                        </div>
                                        <Label variant="secondary">{project.defaultLocale}</Label>
                                    </div>
                                ))}
                            </div>
                        )}
                </section>
            </div>
        </AdminPage>
    );
}
