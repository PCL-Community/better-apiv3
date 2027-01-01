import type { ProjectInput } from "@/client/queries";
import { listRepoConfigs, repositoryTrust } from "@/client/distribution";
import { getTranslations } from "@/client/language";
import { notFound } from "@/client/navigation";
import { loadProject } from "@/client/projects";

import { channelSettings, getBuildProfile } from "@/client/releases";
import { AdminPage } from "@/components/admin-page";
import { ApiClientError as ApiError } from "@/lib/api";

import { repositorySource } from "@/modules/repositories/client-config";
import { LinkButton } from "@primer/react";

import { RepositoriesManager } from "./repositories-manager";
import { RepositorySettings } from "./repository-settings";

export async function loadRepositories(input: ProjectInput, format?: string, settings = false) {
    if (format !== undefined && format !== "apt" && format !== "rpm") {
        notFound();
    }
    const [{ orgId, projectId, organization, role, project, channels }, configs] =
        await Promise.all([
            loadProject(input),
            listRepoConfigs(input.queries.read, input.params.projectId),
        ]);
    const session = input.account;
    const t = getTranslations("Repositories");
    const path = `/admin/organizations/${orgId}/projects/${projectId}/repositories`;
    const title = format
        ? settings
            ? t(format === "apt" ? "aptConfigHeading" : "rpmConfigHeading")
            : t("sourceTitle", { format: format.toUpperCase() })
        : t("title");
    const canManage = role === "maintainer" || role === "owner";
    const publicBase = `${session.publicBase.replace(
        /\/+$/,
        "",
    )}/v3/${organization.slug}/${project.slug}`;
    const config = configs.find((item) => item.format === format);
    let signerSettings: { channel: string; name: string; json: string }[] = [];
    if (settings && format && config?.enabled && canManage) {
        try {
            const trust = await repositoryTrust(input.queries.read, projectId, format);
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
                        repoId,
                        ...trust,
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
            if (!(error instanceof ApiError) || ![404, 409].includes(error.status)) {
                throw error;
            }
        }
    }
    const [profile, automation] =
        canManage && format && !settings
            ? await Promise.all([
                  getBuildProfile(input.queries.read, projectId),
                  channelSettings(input.queries.read, projectId),
              ])
            : [null, []];
    const delivery =
        format && canManage
            ? Object.fromEntries(
                  automation.map((item) => {
                      const supported =
                          profile?.repositories.includes(format)
                          && (!Object.keys(profile.channels).length
                              || Object.hasOwn(profile.channels, item.channel));
                      const ready =
                          item.settings?.enabled && item.settings.repositories?.includes(format);
                      return [
                          item.channelId,
                          supported ? (ready ? "ready" : "channel") : "profile",
                      ] as const;
                  }),
              )
            : {};
    return {
        title: format ? title : t("metaTitle"),
        heading: title,
        orgId,
        projectId,
        organization,
        role,
        project,
        channels,
        configs,
        settings,
        format,
        path,
        canManage,
        publicBase,
        config,
        signerSettings,
        delivery,
    } as const;
}

export function RepositoryScreen({
    heading: title,
    orgId,
    projectId,
    organization,
    role,
    project,
    channels,
    configs,
    settings,
    format,
    path,
    canManage,
    publicBase,
    config,
    signerSettings,
    delivery,
}: Awaited<ReturnType<typeof loadRepositories>>) {
    const t = getTranslations("Repositories");
    const tOrgs = getTranslations("Orgs");
    const tProjects = getTranslations("Projects");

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
                { label: t("title"), href: path },
                ...(settings && format
                    ? [{ label: format.toUpperCase(), href: `${path}/${format}` }]
                    : []),
                ...(format ? [{ label: title }] : []),
            ]}
            title={title}
        >
            {format ? (
                settings ? (
                    <RepositorySettings
                        key={format}
                        format={format}
                        canManage={canManage}
                        path={`${path}/${format}`}
                        projectId={projectId}
                        signerSettings={signerSettings}
                        config={config}
                    />
                ) : (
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
                )
            ) : (
                <div className="gh-box gh-box-list">
                    {(["apt", "rpm"] as const).map((name) => (
                        <div
                            key={name}
                            className="gh-box-row gh-list-row"
                        >
                            <div className="gh-row-content">
                                <strong>{name.toUpperCase()}</strong>
                                <span className="gh-muted">
                                    {t(name === "apt" ? "aptDesc" : "rpmDesc")}
                                </span>
                            </div>
                            <LinkButton href={`${path}/${name}`}>
                                {t("sourceTitle", { format: name.toUpperCase() })}
                            </LinkButton>
                        </div>
                    ))}
                </div>
            )}
        </AdminPage>
    );
}
