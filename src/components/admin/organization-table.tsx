"use client";

import { AdminDataTable } from "@/components/admin/admin-data-table";
import { RoleBadge } from "@/components/role-badge";
import { formatDateTime } from "@/lib/format";
import type { OrganizationDto } from "@/modules/organizations/schemas";
import { Link, Text } from "@primer/react";
import type { Column } from "@primer/react/experimental";
import { useLocale, useTranslations } from "next-intl";

export function OrganizationTable({ organizations }: { organizations: OrganizationDto[] }) {
    const t = useTranslations("Orgs");
    const locale = useLocale();

    const columns: Column<OrganizationDto>[] = [
        {
            id: "name",
            header: t("colOrg"),
            rowHeader: true,
            renderCell: (organization) => (
                <Link href={`/admin/organizations/${organization.id}`}>{organization.name}</Link>
            ),
        },
        {
            id: "slug",
            header: t("colSlug"),
            renderCell: (organization) => <code className="gh-code">{organization.slug}</code>,
        },
        {
            id: "role",
            header: t("colRole"),
            renderCell: (organization) => <RoleBadge role={organization.role} />,
        },
        {
            id: "policyVersion",
            header: t("colPolicyVersion"),
            renderCell: (organization) => organization.policyVersion,
        },
        {
            id: "updatedAt",
            header: t("colUpdatedAt"),
            renderCell: (organization) => (
                <Text
                    size="small"
                    style={{ color: "var(--fgColor-muted)" }}
                >
                    {formatDateTime(organization.updatedAt, locale)}
                </Text>
            ),
        },
    ];

    return (
        <>
            <div className="desktop-only">
                <AdminDataTable
                    ariaLabel={t("listAriaLabel")}
                    data={organizations}
                    columns={columns}
                    emptyTitle={t("emptyTitle")}
                    emptyDescription={t("tableEmptyDesc")}
                />
            </div>
            <div className="mobile-only">
                <div style={{ display: "grid", gap: 8 }}>
                    <Text weight="semibold">{t("accessibleOrgs")}</Text>
                    <div className="mobile-card-list">
                        {organizations.map((organization) => (
                            <div
                                key={organization.id}
                                className="mobile-card-row"
                            >
                                <Link
                                    href={`/admin/organizations/${organization.id}`}
                                    style={{ fontWeight: 600 }}
                                >
                                    {organization.name}
                                </Link>
                                <Text
                                    size="small"
                                    style={{ color: "var(--fgColor-muted)" }}
                                >
                                    <code>{organization.slug}</code>{" "}
                                    {t("policyVersionValue", {
                                        version: organization.policyVersion,
                                    })}
                                </Text>
                                <div>
                                    <RoleBadge role={organization.role} />
                                </div>
                            </div>
                        ))}
                    </div>
                </div>
            </div>
        </>
    );
}
