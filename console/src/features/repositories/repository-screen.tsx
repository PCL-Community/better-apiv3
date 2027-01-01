import { LinkButton } from "@primer/react";
import { useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { useTranslations } from "use-intl";

import { ApiClientError as ApiError } from "@/api/errors";
import { notFound } from "@/app/navigation";
import { queryClient } from "@/app/query-client";
import ConsoleLink from "@/components/router-link";
import {
    distributionKeys,
    distributionOptions,
    repoConfigs,
    repositoryTrust,
    repositoryDelivery,
} from "@/features/distribution/queries";
import { hasRequiredRole, type OrgRole } from "@/features/organizations/roles";
import {
    projectChannels,
    useProjectScope,
    type ProjectDto,
    type ProjectScope,
} from "@/features/projects/queries";
import type { Account, OrganizationDto } from "@/features/security/accounts";
import { AdminPage } from "@/layouts/admin-page";

import { repositorySource } from "./client-config";
import { RepositoriesManager } from "./repositories-manager";
import { RepositorySettings } from "./repository-settings";

export async function prepareRepositories(
    scope: ProjectScope,
    role: OrgRole,
    requested?: string,
    settings = false,
) {
    if (requested !== undefined && requested !== "apt" && requested !== "rpm") {
        notFound();
    }
    const manage = hasRequiredRole(role, "maintainer");
    const [data] = await Promise.all([
        queryClient.query(distributionOptions(scope)),
        requested && queryClient.query(projectChannels(scope)),
        requested && !settings && manage && queryClient.query(repositoryDelivery(scope)),
    ]);
    if (requested && manage && settings && data.settings[requested]?.enabled) {
        await queryClient.query(distributionKeys(scope));
    }
    return requested ?? null;
}

export function RepositoryScreen({
    session,
    project,
    organization,
    format,
    settings,
}: {
    session: Account;
    project: ProjectDto;
    organization: OrganizationDto;
    format: "apt" | "rpm" | null;
    settings: boolean;
}) {
    const scope = useProjectScope();
    const { orgId, projectId } = scope;
    const { role } = organization;
    const { data } = useSuspenseQuery(distributionOptions(scope));
    const configs = repoConfigs(data);
    const { data: channels = [] } = useQuery({ ...projectChannels(scope), enabled: !!format });
    const { data: availability } = useQuery({
        ...repositoryDelivery(scope),
        enabled: !!format && !settings && hasRequiredRole(role, "maintainer"),
    });
    const { data: keys } = useQuery({
        ...distributionKeys(scope),
        enabled:
            !!format
            && settings
            && hasRequiredRole(role, "maintainer")
            && !!data.settings[format]?.enabled,
    });
    const t = useTranslations("Repositories");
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
    if (settings && format && config?.enabled && canManage && keys) {
        try {
            const trust = repositoryTrust(keys, format);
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

    const delivery =
        format && canManage && availability
            ? Object.fromEntries(availability.map((entry) => [entry.id, entry[format]]))
            : {};

    return (
        <>
            <title>{`${format ? title : t("metaTitle")} | better-apiv3`}</title>
            <AdminPage title={title}>
                {format ? (
                    settings ? (
                        <RepositorySettings
                            key={format}
                            format={format}
                            canManage={canManage}
                            path={`${path}/${format}`}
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
                                <LinkButton
                                    as={ConsoleLink}
                                    href={`${path}/${name}`}
                                >
                                    {t("sourceTitle", { format: name.toUpperCase() })}
                                </LinkButton>
                            </div>
                        ))}
                    </div>
                )}
            </AdminPage>
        </>
    );
}
