import { AdminPage } from "@/components/admin-page";
import type { ProjectInput } from "@/client/queries";
import { loadProject } from "@/client/projects";
import { getSparkleConfig, getSparkleOverview } from "@/client/distribution";

import { Link } from "@primer/react";
import { getTranslations } from "@/client/language";
import { SparkleTabs } from "./navigation";
import { ConfigPage } from "./settings-pages";

import { SparkleManager } from "./sparkle-manager";

export async function load(input: ProjectInput) {
    const {
        params: { projectId },
        account,
        searchParams: query,
        queries: { read },
    } = input;
    const tab = query.tab === "publications" || query.tab === "settings" ? query.tab : "overview";
    const [{ orgId, organization, role, project, channels, targets }, config, overview] =
        await Promise.all([
            loadProject(input),
            getSparkleConfig(read, projectId),
            tab === "settings" ? null : getSparkleOverview(read, projectId),
        ]);

    return {
        title: getTranslations("Sparkle")("metaTitle"),
        orgId,
        projectId,
        organization,
        role,
        project,
        channels: tab === "settings" ? [] : channels,
        targets,
        overview,
        config,
        tab,
        publicBase: account.publicBase,
    } as const;
}

export default function SparklePage({
    orgId,
    projectId,
    organization,
    role,
    project,
    channels,
    targets,
    overview,
    config,
    tab,
    publicBase,
}: Awaited<ReturnType<typeof load>>) {
    const t = getTranslations("Sparkle");
    const tOrgs = getTranslations("Orgs");
    const tProjects = getTranslations("Projects");
    const canManage = role === "maintainer" || role === "owner";
    const tabs = [
        { id: "overview", label: t("overview") },
        { id: "publications", label: t("publicationsHeading") },
        { id: "settings", label: t("settings") },
    ];

    return (
        <AdminPage
            breadcrumbs={[
                { label: tOrgs("title"), href: "/admin" },
                { label: organization.name, href: `/admin/organizations/${orgId}` },
                { label: tProjects("title"), href: `/admin/organizations/${orgId}/projects` },
                {
                    label: project.name,
                    href: `/admin/organizations/${orgId}/projects/${projectId}`,
                },
                { label: t("title") },
            ]}
            title={t("title")}
        >
            <div className="gh-page-sections">
                <SparkleTabs
                    label={t("section")}
                    tabs={tabs}
                    tab={tab}
                    defaultChannel={channels[0]?.id ?? ""}
                />
                {tab === "settings" || !overview ? (
                    <div className="gh-form-page">
                        <ConfigPage
                            key={config?.updatedAt}
                            projectId={projectId}
                            editable={canManage}
                            config={config}
                            projectName={project.name}
                        />
                        <section className="gh-section">
                            <h2 className="gh-section-title">{t("signing")}</h2>
                            <p className="gh-muted">{t("signingHint")}</p>
                            <Link
                                href={`/admin/organizations/${orgId}/projects/${projectId}/settings/signing-keys?usage=sparkle_feed`}
                            >
                                {t("keys")}
                            </Link>
                        </section>
                    </div>
                ) : (
                    <SparkleManager
                        key={projectId}
                        tab={tab}
                        organizationId={orgId}
                        projectId={projectId}
                        feedBase={`${publicBase.replace(
                            /\/+$/,
                            "",
                        )}/v3/${organization.slug}/${project.slug}/sparkle`}
                        channels={channels}
                        targets={targets.filter(
                            (target) => target.platform === "macos" && target.delivery === "direct",
                        )}
                        config={config}
                        {...overview}
                        canManage={canManage}
                    />
                )}
            </div>
        </AdminPage>
    );
}
