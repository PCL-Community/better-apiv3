import { ProjectPage } from "@/components/admin-page";
import { ApiClientError as ApiError } from "@/lib/api";

import { getOrganizationRole, getOrganization } from "@/client/accounts";
import { delegationInfo, projectPolicies, channelSettings } from "@/client/releases";
import { getOrganizationProject } from "@/client/projects";
import { listSigningKeys } from "@/client/distribution";

import { Label, Link } from "@primer/react";
import type { Metadata } from "next";
import { getTranslations } from "@/client/language";
import { notFound } from "@/client/navigation";
import { ChannelTrust } from "./channel-trust";

import { SigningKeysManager } from "./signing-keys-manager";

export async function generateMetadata(): Promise<Metadata> {
    const t = await getTranslations("SigningKeys");
    return {
        title: t("title"),
    };
}

export default async function SigningKeysPage({
    params,
}: {
    params: Promise<{ orgId: string; projectId: string }>;
}) {
    const { orgId, projectId } = await params;
    const [t, tSettings, tOrgs, tProjects] = await Promise.all([
        getTranslations("SigningKeys"),
        getTranslations("ProjectSettings"),
        getTranslations("Orgs"),
        getTranslations("Projects"),
    ]);
    let organization;
    let role;
    let project;
    let keys;
    try {
        [organization, role, project, keys] = await Promise.all([
            getOrganization(orgId),
            getOrganizationRole(orgId),
            getOrganizationProject(orgId, projectId),
            listSigningKeys(projectId),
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

    const [channels, delegation, policies] = await Promise.all([
        channelSettings(projectId),
        delegationInfo(projectId),
        projectPolicies(projectId),
    ]);
    const path = `/admin/organizations/${orgId}/projects/${projectId}`;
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
                {
                    label: tSettings("breadcrumb"),
                    href: `/admin/organizations/${orgId}/projects/${projectId}/settings`,
                },
                { label: t("title") },
            ]}
            title={t("title")}
        >
            <div className="gh-page-sections">
                <section className="gh-section">
                    <header className="gh-section-header">
                        <h2 className="gh-section-title">{t("updates")}</h2>
                    </header>
                    <p className="gh-muted">{t("channelHint")}</p>
                    {role === "owner" && policies.length > 0 && (
                        <ChannelTrust
                            orgId={orgId}
                            projectId={projectId}
                            project={project.slug}
                            policies={policies}
                            delegation={delegation}
                        />
                    )}

                    <div className="gh-box gh-box-list">
                        {channels.map((channel) => (
                            <div
                                className="gh-box-row gh-list-row"
                                key={channel.channelId}
                            >
                                <div className="gh-row-content">
                                    <strong>{channel.name}</strong>
                                    {channel.settings ? (
                                        <span className="gh-muted">
                                            {t("policy", {
                                                epoch: channel.settings.epoch,
                                                policy: channel.settings.policyVersion,
                                            })}
                                        </span>
                                    ) : (
                                        <span className="gh-muted">{t("unconfigured")}</span>
                                    )}
                                </div>
                                <div className="gh-row-actions">
                                    {channel.settings && (
                                        <Label
                                            variant={
                                                channel.settings.enabled ? "success" : "secondary"
                                            }
                                        >
                                            {t(channel.settings.enabled ? "enabled" : "disabled")}
                                        </Label>
                                    )}
                                    {role === "owner"
                                        && delegation
                                        && channel.settings
                                        && !channel.staleSparkle && (
                                            <Link
                                                href={`/control/projects/${projectId}/signer-scope/${channel.channelId}`}
                                                download={`${channel.channel}-scope.json`}
                                            >
                                                {t("scopeDownload")}
                                            </Link>
                                        )}
                                    <Link
                                        href={`${path}/channels/${channel.channelId}${
                                            role === "owner" ? "?tab=settings#signing" : ""
                                        }`}
                                    >
                                        {t(role === "owner" ? "configure" : "view")}
                                    </Link>
                                </div>
                            </div>
                        ))}
                    </div>
                </section>
                <section className="gh-section">
                    <header className="gh-section-header">
                        <h2 className="gh-section-title">{t("distribution")}</h2>
                    </header>
                    <SigningKeysManager
                        projectId={projectId}
                        initialKeys={keys}
                        canManage={role === "owner"}
                    />
                </section>
            </div>
        </ProjectPage>
    );
}
