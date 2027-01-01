import { AdminPage } from "@/components/admin-page";
import { EmptyState } from "@/components/admin/empty-state";
import { StatCard } from "@/components/admin/stat-card";
import { RoleBadge } from "@/components/role-badge";
import type { OrganizationInput } from "@/client/queries";
import { organizationOf, listAccessRules, listMembers } from "@/client/accounts";
import { listOrganizationProjects } from "@/client/projects";
import { PeopleIcon, ProjectIcon, ShieldLockIcon } from "@primer/octicons-react";
import { CounterLabel, Label, Link } from "@primer/react";
import { getTranslations } from "@/client/language";

export async function load({ params: { orgId }, account, queries }: OrganizationInput) {
    const organization = organizationOf(account, orgId);
    const [members, rules, projects] = await Promise.all([
        listMembers(queries.read, orgId),
        listAccessRules(queries.read, orgId),
        listOrganizationProjects(orgId, queries.read),
    ]);
    return {
        title: getTranslations("Orgs")("overviewTitle"),
        orgId,
        organization,
        members,
        rules,
        projects,
    };
}

export default function OrganizationPage({
    orgId,
    organization,
    members,
    rules,
    projects,
}: Awaited<ReturnType<typeof load>>) {
    const t = getTranslations("Orgs");
    const tNav = getTranslations("Nav");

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
                        <RoleBadge role={organization.role} />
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
                            <ProjectIcon size={16} />
                            <span>{t("recentProjects")}</span>
                            <CounterLabel>{projects.length}</CounterLabel>
                        </span>
                        <Link
                            href={`/admin/organizations/${orgId}/projects`}
                            style={{ fontSize: 12 }}
                        >
                            {t("viewAll")}
                        </Link>
                    </div>
                    {projects.length === 0 ? (
                        <EmptyState
                            variant="plain"
                            title={t("noProjectsTitle")}
                            description={t("noProjectsDesc")}
                        />
                    ) : (
                        <div className="gh-box-list">
                            {projects.slice(0, 5).map((project) => (
                                <div
                                    key={project.id}
                                    className="gh-box-row gh-box-row-interactive"
                                >
                                    <div className="gh-row-content">
                                        <Link
                                            href={`/admin/organizations/${orgId}/projects/${project.id}`}
                                            style={{ fontWeight: 600 }}
                                        >
                                            {project.name}
                                        </Link>
                                        <div className="gh-meta-strip">
                                            <code className="gh-code">{project.slug}</code>
                                            <span>
                                                {t("localeCount", {
                                                    count: project.supportedLocales.length,
                                                })}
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
