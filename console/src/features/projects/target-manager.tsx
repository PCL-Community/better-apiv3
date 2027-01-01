import { RepoIcon } from "@primer/octicons-react";
import { Link, LinkButton } from "@primer/react";
import type { Column } from "@primer/react/experimental";
import { useTranslations } from "use-intl";

import { AdminDataTable } from "@/components/admin-data-table";
import ConsoleLink from "@/components/router-link";

import type { TargetDto } from "./queries";

const platforms = { windows: "Windows", linux: "Linux", macos: "macOS" };
const architectures = { x64: "x64", arm64: "ARM64", universal: "Universal" };

export function TargetManager({
    organizationId,
    projectId,
    targets,
    usage,
    canManage,
}: {
    organizationId: string;
    projectId: string;
    targets: TargetDto[];
    usage: { id: string; name: string; targetIds: string[] }[];
    canManage: boolean;
}) {
    const t = useTranslations("Targets");
    const base = `/admin/organizations/${organizationId}/projects/${projectId}`;
    const columns: Column<TargetDto>[] = [
        {
            id: "platform",
            header: t("colPlatform"),
            rowHeader: true,
            renderCell: (target) => <strong>{platforms[target.platform]}</strong>,
        },
        {
            id: "architecture",
            header: t("colArch"),
            renderCell: (target) => architectures[target.arch],
        },
        {
            id: "format",
            header: t("colPackageFormat"),
            renderCell: (target) => <code className="gh-code">{target.packageFormat}</code>,
        },
        {
            id: "channels",
            header: t("usage"),
            renderCell: (target) => {
                const channels = usage.filter((item) => item.targetIds.includes(target.id));
                return channels.length ? (
                    <div className="gh-row-actions">
                        {channels.map((channel) => (
                            <Link
                                as={ConsoleLink}
                                key={channel.id}
                                href={`${base}/channels/${channel.id}`}
                            >
                                {channel.name}
                            </Link>
                        ))}
                    </div>
                ) : (
                    <div className="gh-row-actions">
                        <span className="gh-muted">{t("unassigned")}</span>
                        {canManage && (
                            <LinkButton
                                as={ConsoleLink}
                                size="small"
                                href={`${base}/channels`}
                            >
                                {t("configureChannels")}
                            </LinkButton>
                        )}
                    </div>
                );
            },
        },
    ];
    return (
        <div className="gh-section">
            <div
                className="gh-row-actions"
                style={{ justifyContent: "space-between" }}
            >
                <span className="gh-muted">{t("sourceInfo")}</span>
                {canManage && (
                    <LinkButton
                        as={ConsoleLink}
                        leadingVisual={RepoIcon}
                        href={`${base}/settings/repository`}
                    >
                        {t("manage")}
                    </LinkButton>
                )}
            </div>
            <AdminDataTable
                ariaLabel={t("listAriaLabel")}
                columns={columns}
                data={targets}
                emptyTitle={t("emptyTitle")}
                emptyDescription={t("emptyDesc")}
            />
        </div>
    );
}
