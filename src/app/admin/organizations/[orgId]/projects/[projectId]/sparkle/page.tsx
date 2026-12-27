import { ProjectPage } from "@/components/admin-page";
import { requireServerSession } from "@/infrastructure/auth/server";
import { getEnv } from "@/infrastructure/env";
import { ApiError } from "@/infrastructure/http/errors";
import { getOrganizationRole } from "@/modules/access/service";
import { getOrganization } from "@/modules/organizations/service";
import {
    getOrganizationProject,
    listProjectChannels,
    listProjectTargets,
} from "@/modules/projects/service";
import { getSparkleConfig, getSparkleOverview } from "@/modules/sparkle/service";
import { Link } from "@primer/react";
import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { SparkleTabs } from "./navigation";
import { ConfigPage } from "./settings-pages";

import { SparkleManager } from "./sparkle-manager";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
    const t = await getTranslations("Sparkle");
    return {
        title: t("metaTitle"),
    };
}

export default async function SparklePage(
    {
        params,
        searchParams,
    }: {
        params: Promise<{ orgId: string; projectId: string }>;
        searchParams: Promise<Record<string, string | string[] | undefined>>;
    },
) {
    const [{ orgId, projectId }, query] = await Promise.all([params, searchParams]);
    const tab = query.tab === "publications" || query.tab === "settings"
        ? query.tab
        : "overview";
    const list = tab !== "settings";
    const base = `/api/v3/organizations/${orgId}/projects/${projectId}/sparkle`;
    const [session, t, tOrgs, tProjects] = await Promise.all([
        requireServerSession(),
        getTranslations("Sparkle"),
        getTranslations("Orgs"),
        getTranslations("Projects"),
    ]);

    let organization;
    let role;
    let project;
    let channels;
    let targets;
    let config;
    let overview;
    try {
        [organization, role, project, channels, targets, config, overview] =
            await Promise.all([
                getOrganization(session.user.id, orgId),
                getOrganizationRole(session.user.id, orgId),
                getOrganizationProject(session.user.id, orgId, projectId),
                list
                    ? listProjectChannels(session.user.id, orgId, projectId)
                    : [],
                list
                    ? listProjectTargets(session.user.id, orgId, projectId)
                    : [],
                getSparkleConfig(session.user.id, orgId, projectId),
                tab !== "settings"
                    ? getSparkleOverview(session.user.id, orgId, projectId)
                    : null,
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

    const canManage = role === "maintainer" || role === "owner";
    const tabs = [
        { id: "overview", label: t("overview") },
        { id: "publications", label: t("publicationsHeading") },
        { id: "settings", label: t("settings") },
    ];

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
                { label: t("title") },
            ]}
            title={t("title")}
        >
            <div className="gh-page-sections">
                <SparkleTabs label={t("section")} tabs={tabs} tab={tab}
                             defaultChannel={channels[0]?.id ?? ""}/>
                {tab === "settings" || !overview
                    ? (
                        <div className="gh-form-page">
                            <ConfigPage key={config?.updatedAt} base={base} editable={canManage}
                                        config={config} projectName={project.name}/>
                            <section className="gh-section">
                                <h2 className="gh-section-title">{t("signing")}</h2>
                                <p className="gh-muted">{t("signingHint")}</p>
                                <Link
                                    href={`/admin/organizations/${orgId}/projects/${projectId}/settings/signing-keys?usage=sparkle_feed`}>
                                    {t("keys")}
                                </Link>
                            </section>
                        </div>
                    )
                    : (
                        <SparkleManager
                            key={projectId}
                            tab={tab}
                            organizationId={orgId}
                            projectId={projectId}
                            feedBase={`${getEnv()
                                .APP_ORIGIN
                                .replace(
                                    /\/+$/,
                                    "",
                                )}/v3/${organization.slug}/${project.slug}/sparkle`}
                            channels={channels}
                            targets={targets.filter((target) => target.platform === "macos"
                                                                && target.delivery === "direct")}
                            config={config}
                            {...overview}
                            canManage={canManage}
                        />
                    )}
            </div>
        </ProjectPage>
    );
}
