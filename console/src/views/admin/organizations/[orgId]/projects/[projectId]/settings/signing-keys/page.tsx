import { AdminPage } from "@/components/admin-page";
import type { ProjectInput } from "@/client/queries";
import { loadProject } from "@/client/projects";
import { delegationInfo, projectPolicies, channelSettings } from "@/client/releases";
import { listSigningKeys } from "@/client/distribution";

import { Label, Link } from "@primer/react";
import { getTranslations } from "@/client/language";
import { ChannelTrust } from "./channel-trust";

import { SigningKeysManager } from "./signing-keys-manager";

export async function load(input: ProjectInput) {
    const { projectId } = input.params;
    const [{ orgId, organization, role, project }, keys, channels, delegation, policies] =
        await Promise.all([
            loadProject(input),
            listSigningKeys(input.queries.read, projectId),
            channelSettings(input.queries.read, projectId),
            delegationInfo(input.queries.read, projectId),
            projectPolicies(input.queries.read, projectId),
        ]);

    return {
        title: getTranslations("SigningKeys")("title"),
        orgId,
        projectId,
        organization,
        role,
        project,
        keys,
        channels,
        delegation,
        policies,
    };
}

export default function SigningKeysPage({
    orgId,
    projectId,
    organization,
    role,
    project,
    keys,
    channels,
    delegation,
    policies,
}: Awaited<ReturnType<typeof load>>) {
    const t = getTranslations("SigningKeys");
    const tSettings = getTranslations("ProjectSettings");
    const tOrgs = getTranslations("Orgs");
    const tProjects = getTranslations("Projects");
    const path = `/admin/organizations/${orgId}/projects/${projectId}`;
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
        </AdminPage>
    );
}
