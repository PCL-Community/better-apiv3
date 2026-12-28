import { ProjectPage } from "@/components/admin-page";
import { requireServerSession } from "@/infrastructure/auth/server";
import { getDb } from "@/infrastructure/db";
import { ApiError } from "@/infrastructure/http/errors";
import { getOrganizationRole } from "@/modules/access/service";
import { delegationInfo, projectPolicies } from "@/modules/automation/delegations";
import { channelSettings } from "@/modules/automation/service";
import { getOrganization } from "@/modules/organizations/service";
import { getOrganizationProject } from "@/modules/projects/service";
import { listSigningKeys } from "@/modules/signing/service";
import { Label, Link } from "@primer/react";
import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { ChannelTrust } from "./channel-trust";

import { SigningKeysManager } from "./signing-keys-manager";

export const dynamic = "force-dynamic";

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
    const [session, t, tSettings, tOrgs, tProjects] = await Promise.all([
        requireServerSession(),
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
            getOrganization(session.user.id, orgId),
            getOrganizationRole(session.user.id, orgId),
            getOrganizationProject(session.user.id, orgId, projectId),
            listSigningKeys(session.user.id, orgId, projectId),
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
        projectPolicies(getDb(), projectId),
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
                        organizationId={orgId}
                        projectId={projectId}
                        initialKeys={keys}
                        canManage={role === "owner"}
                    />
                </section>
            </div>
        </ProjectPage>
    );
}
