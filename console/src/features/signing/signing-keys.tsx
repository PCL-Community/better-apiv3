import { Label, Link } from "@primer/react";
import { useSuspenseQuery } from "@tanstack/react-query";
import { useTranslations } from "use-intl";

import ConsoleLink from "@/components/router-link";
import type { QueryOf } from "@/api/contract";
import type { OrgRole } from "@/features/organizations/roles";
import { useProjectScope } from "@/features/projects/queries";
import { releaseOptions, settingsFor } from "@/features/releases/settings";
import { AdminPage } from "@/layouts/admin-page";

import { ChannelTrust } from "./channel-trust";
import { SigningKeysManager } from "./signing-keys-manager";

export default function SigningKeysPage({
    role,
    project,
    filters,
}: {
    filters: QueryOf<"distributionKeyHistory">;
    role: OrgRole;
    project: import("@/features/projects/queries").ProjectDto;
}) {
    const scope = useProjectScope();
    const { orgId, projectId } = scope;
    const { data: settings } = useSuspenseQuery(releaseOptions(scope));
    const { channels, delegation, policies } = settingsFor(settings, projectId);
    const t = useTranslations("SigningKeys");

    const path = `/admin/organizations/${orgId}/projects/${projectId}`;
    return (
        <AdminPage title={t("title")}>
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
                                        as={ConsoleLink}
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
                        filters={filters}
                        canManage={role === "owner"}
                    />
                </section>
            </div>
        </AdminPage>
    );
}
