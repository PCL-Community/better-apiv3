import { PeopleIcon, ProjectIcon, ShieldLockIcon } from "@primer/octicons-react";
import { CounterLabel, Label, Link } from "@primer/react";
import { useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { useTranslations } from "use-intl";

import { Failure } from "@/app/route-error";
import { EmptyState } from "@/components/empty-state";
import { RoleBadge } from "@/components/role-badge";
import ConsoleLink from "@/components/router-link";
import { StatCard } from "@/components/stat-card";
import { organizationOverview } from "@/features/organizations/queries";
import { AdminPage } from "@/layouts/admin-page";

export const Route = createFileRoute("/admin/_shell/organizations/$orgId/")({
    errorComponent: Failure,
    staticData: { breadcrumb: "organization" },

    loader: async ({ context, params }) => {
        await context.queryClient.query(organizationOverview(params.orgId));
    },
    component: Screen,
});

function Screen() {
    const { organization } = Route.useRouteContext();
    const { orgId } = Route.useParams();
    const t = useTranslations("Orgs");
    const title = t("overviewTitle");
    const { data } = useSuspenseQuery(organizationOverview(orgId));
    const { projects } = data;
    const tNav = useTranslations("Nav");
    return (
        <>
            <title>{`${title} | better-apiv3`}</title>
            <AdminPage title={organization.name}>
                <div style={{ display: "grid", gap: 16 }}>
                    <div className="gh-meta-strip">
                        <code className="gh-code">{organization.slug}</code>
                        <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                            <span>{t("currentRole")}</span>
                            <RoleBadge role={organization.role} />
                        </span>
                        <span>
                            {t("policyVersionValue", { version: organization.policyVersion })}
                        </span>
                    </div>

                    <div className="stat-grid">
                        <StatCard
                            label={tNav("projects")}
                            value={data.project_count}
                            href={`/admin/organizations/${orgId}/projects`}
                            icon={ProjectIcon}
                        />
                        <StatCard
                            label={tNav("members")}
                            value={data.member_count}
                            href={`/admin/organizations/${orgId}/members`}
                            icon={PeopleIcon}
                        />
                        <StatCard
                            label={tNav("accessRules")}
                            value={data.rule_count}
                            href={`/admin/organizations/${orgId}/access-rules`}
                            icon={ShieldLockIcon}
                        />
                    </div>

                    <section className="gh-box">
                        <div className="gh-box-header">
                            <span className="gh-box-title">
                                <ProjectIcon size={16} />
                                <span>{t("recentProjects")}</span>
                                <CounterLabel>{data.project_count}</CounterLabel>
                            </span>
                            <Link
                                as={ConsoleLink}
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
                                {projects.map((project) => (
                                    <div
                                        key={project.id}
                                        className="gh-box-row gh-box-row-interactive"
                                    >
                                        <div className="gh-row-content">
                                            <Link
                                                as={ConsoleLink}
                                                href={`/admin/organizations/${orgId}/projects/${project.id}`}
                                                style={{ fontWeight: 600 }}
                                            >
                                                {project.name}
                                            </Link>
                                            <div className="gh-meta-strip">
                                                <code className="gh-code">{project.slug}</code>
                                                <span>
                                                    {t("localeCount", {
                                                        count: project.localeCount,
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
        </>
    );
}
