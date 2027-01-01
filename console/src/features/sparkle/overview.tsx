import { Link } from "@primer/react";
import { useTranslations } from "use-intl";

import ConsoleLink from "@/components/router-link";
import type { SparkleConfigDto } from "@/features/distribution/queries";
import type { ChannelDto, ProjectDto, TargetDto } from "@/features/projects/queries";
import type { OrganizationDto } from "@/features/security/accounts";
import { AdminPage } from "@/layouts/admin-page";

import { SparkleTabs } from "./navigation";
import { ConfigPage } from "./settings-pages";
import { SparkleManager } from "./sparkle-manager";

export default function SparklePage({
    organization,
    project,
    channels,
    targets,
    config,
    tab,
    publicBase,
}: {
    organization: OrganizationDto;
    project: ProjectDto;
    channels: ChannelDto[];
    targets: TargetDto[];
    config: SparkleConfigDto | null;
    tab: "settings" | "overview" | "publications";
    publicBase: string;
}) {
    const { id: orgId, role } = organization;
    const projectId = project.id;
    const t = useTranslations("Sparkle");

    const canManage = role === "maintainer" || role === "owner";
    const tabs = [
        { id: "overview", label: t("overview") },
        { id: "publications", label: t("publicationsHeading") },
        { id: "settings", label: t("settings") },
    ];

    return (
        <AdminPage title={t("title")}>
            <div className="gh-page-sections">
                <SparkleTabs
                    label={t("section")}
                    tabs={tabs}
                    tab={tab}
                    defaultChannel={channels[0]?.id ?? ""}
                />
                {tab === "settings" ? (
                    <div className="gh-form-page">
                        <ConfigPage
                            key={config?.updatedAt}
                            editable={canManage}
                            config={config}
                            projectName={project.name}
                        />
                        <section className="gh-section">
                            <h2 className="gh-section-title">{t("signing")}</h2>
                            <p className="gh-muted">{t("signingHint")}</p>
                            <Link
                                as={ConsoleLink}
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
                        canManage={canManage}
                    />
                )}
            </div>
        </AdminPage>
    );
}
