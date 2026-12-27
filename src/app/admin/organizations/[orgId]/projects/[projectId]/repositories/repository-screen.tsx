import { ProjectPage } from "@/components/admin-page";
import { requireServerSession } from "@/infrastructure/auth/server";
import { getEnv } from "@/infrastructure/env";
import { ApiError } from "@/infrastructure/http/errors";
import { getOrganizationRole } from "@/modules/access/service";
import { getBuildProfile } from "@/modules/automation/profile";
import { channelSettings } from "@/modules/automation/service";
import { getOrganization } from "@/modules/organizations/service";
import { getOrganizationProject, listProjectChannels } from "@/modules/projects/service";
import { repositorySource } from "@/modules/repositories/client-config";
import { repositoryTrust } from "@/modules/repositories/client-trust";
import { listRepoConfigs } from "@/modules/repositories/service";
import { LinkButton } from "@primer/react";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";

import { RepositoriesManager } from "./repositories-manager";
import { RepositorySettings } from "./repository-settings";
import type { RepoFormat } from "./repository-ui";

export async function RepositoryScreen({ orgId, projectId, format, settings = false }: {
    orgId: string;
    projectId: string;
    format?: RepoFormat;
    settings?: boolean;
}) {
    const [session, t, tOrgs, tProjects] = await Promise.all([
        requireServerSession(),
        getTranslations("Repositories"),
        getTranslations("Orgs"),
        getTranslations("Projects"),
    ]);

    let organization;
    let role;
    let project;
    let channels;
    let configs;
    try {
        [organization, role, project, channels, configs] = await Promise.all([
            getOrganization(session.user.id, orgId),
            getOrganizationRole(session.user.id, orgId),
            getOrganizationProject(session.user.id, orgId, projectId),
            listProjectChannels(session.user.id, orgId, projectId),
            listRepoConfigs(session.user.id, orgId, projectId),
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

    const path = `/admin/organizations/${orgId}/projects/${projectId}/repositories`;
    const title = format
        ? settings
            ? t(format === "apt"
                ? "aptConfigHeading"
                : "rpmConfigHeading")
            : t("sourceTitle", { format: format.toUpperCase() })
        : t("title");
    const canManage = role === "maintainer" || role === "owner";
    const publicBase = `${getEnv()
        .APP_ORIGIN
        .replace(/\/+$/, "")}/v3/${organization.slug}/${project.slug}`;
    const config = configs.find(item => item.format === format);
    let signerSettings: { channel: string; name: string; json: string }[] = [];
    if (settings && format && config?.enabled && canManage) {
        try {
            const trust = await repositoryTrust(organization.slug, project.slug, projectId, format);
            const requirePackageSig = format === "rpm" && config.rpmRequirePackageSig;
            if (!requirePackageSig || trust.packageFingerprints.length) {
                signerSettings = channels.map(({ slug, name }) => {
                    const { baseUrl, component, repoId } = repositorySource(
                        publicBase,
                        slug,
                        format,
                        config.aptComponent,
                    );
                    const pin = {
                        baseUrl,
                        packages: config.allowedPackageNames,
                        component,
                        repoId, ...trust,
                        requirePackageSig,
                    };
                    return {
                        channel: slug,
                        name,
                        json: JSON.stringify({ [format]: pin }, null, 2),
                    };
                });
            }
        } catch (error) {
            if (!(
                error instanceof ApiError
            ) || ![404, 409].includes(error.status)) {
                throw error;
            }
        }
    }
    const [profile, automation] = canManage && format && !settings
        ? await Promise.all([getBuildProfile(projectId), channelSettings(projectId)])
        : [null, []];
    const delivery = format && canManage
        ? Object.fromEntries(automation.map(item => {
            const supported = profile?.repositories.includes(format) &&
                              (
                                  !Object.keys(profile.channels).length
                                  || Object.hasOwn(profile.channels, item.channel)
                              );
            const ready = item.settings?.enabled && item.settings.repositories?.includes(format);
            return [
                item.channelId,
                !supported
                    ? "profile"
                    : ready
                        ? "ready"
                        : "channel",
            ] as const;
        }))
        : {};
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
                { label: t("title"), href: path },
                ...settings && format
                    ? [{ label: format.toUpperCase(), href: path + "/" + format }]
                    : [],
                ...format
                    ? [{ label: title }]
                    : [],
            ]}
            title={title}
        >
            {!format
                ? (
                    <div className="gh-box gh-box-list">
                        {(
                            ["apt", "rpm"] as const
                        ).map(name => (
                            <div key={name} className="gh-box-row gh-list-row">
                                <div className="gh-row-content">
                                    <strong>{name.toUpperCase()}</strong>
                                    <span className="gh-muted">{t(name === "apt"
                                        ? "aptDesc"
                                        : "rpmDesc")}</span>
                                </div>
                                <LinkButton href={path + "/" + name}>{t(
                                    "sourceTitle",
                                    { format: name.toUpperCase() },
                                )}</LinkButton>
                            </div>
                        ))}
                    </div>
                )
                : settings
                    ? (
                        <RepositorySettings key={format} format={format} canManage={canManage}
                                            path={path + "/" + format}
                                            base={`/api/v3/organizations/${orgId}/projects/${projectId}/repositories`}
                                            signerSettings={signerSettings} config={config}/>
                    )
                    : (
                        <RepositoriesManager
                            key={projectId}
                            organizationId={orgId}
                            projectId={projectId}
                            publicBase={publicBase}
                            channels={channels}
                            initialConfigs={configs}
                            delivery={delivery}
                            owner={role === "owner"}
                            format={format}
                            canManage={canManage}
                        />
                    )}
        </ProjectPage>
    );
}
