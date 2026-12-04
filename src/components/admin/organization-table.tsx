"use client";

import { AdminDataTable } from "@/components/admin/admin-data-table";
import { RoleBadge } from "@/components/role-badge";
import { formatDateTime } from "@/lib/format";
import type { OrganizationDto } from "@/modules/organizations/schemas";
import { Link, Text } from "@primer/react";
import type { Column } from "@primer/react/experimental";

export function OrganizationTable({ organizations }: { organizations: OrganizationDto[] }) {
    const columns: Column<OrganizationDto>[] = [
        {
            id: "name",
            header: "组织",
            rowHeader: true,
            renderCell: (organization) => (
                <Link href={`/admin/organizations/${organization.id}`}>{organization.name}</Link>
            ),
        },
        {
            id: "slug",
            header: "slug",
            renderCell: (organization) => <code style={{ fontSize: 12 }}>{organization.slug}</code>,
        },
        {
            id: "role",
            header: "角色",
            renderCell: (organization) => <RoleBadge role={organization.role}/>,
        },
        {
            id: "policyVersion",
            header: "策略版本",
            renderCell: (organization) => organization.policyVersion,
        },
        {
            id: "updatedAt",
            header: "更新时间",
            renderCell: (organization) => (
                <Text size="small" style={{ color: "var(--fgColor-muted)" }}>
                    {formatDateTime(organization.updatedAt)}
                </Text>
            ),
        },
    ];

    return (
        <>
            <div className="desktop-only">
                <AdminDataTable
                    ariaLabel="组织列表"
                    data={organizations}
                    columns={columns}
                    emptyTitle="还没有可访问的组织"
                    emptyDescription="首个 Owner 需要通过受控 bootstrap 命令初始化。"
                />
            </div>
            <div className="mobile-only">
                <div style={{ display: "grid", gap: 8 }}>
                    <Text weight="semibold">可访问的组织</Text>
                    <div className="mobile-card-list">
                        {organizations.map((organization) => (
                            <div key={organization.id} className="mobile-card-row">
                                <Link
                                    href={`/admin/organizations/${organization.id}`}
                                    style={{ fontWeight: 600 }}
                                >
                                    {organization.name}
                                </Link>
                                <Text size="small" style={{ color: "var(--fgColor-muted)" }}>
                                    {organization.slug} · 策略版本 {organization.policyVersion}
                                </Text>
                                <div>
                                    <RoleBadge role={organization.role}/>
                                </div>
                            </div>
                        ))}
                    </div>
                </div>
            </div>
        </>
    );
}
