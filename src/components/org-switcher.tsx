"use client";

import { RoleBadge } from "@/components/role-badge";
import type { OrgRole } from "@/modules/access/roles";
import { HomeIcon } from "@primer/octicons-react";
import { ActionList, ActionMenu } from "@primer/react";

type OrganizationOption = {
    id: string;
    slug: string;
    name: string;
    role: OrgRole;
};

export function OrgSwitcher(
    {
        organizations,
        currentOrganizationId,
    }: {
        organizations: OrganizationOption[];
        currentOrganizationId?: string;
    },
) {
    const current = organizations.find((organization) => organization.id === currentOrganizationId);

    return (
        <ActionMenu>
            <ActionMenu.Button
                aria-label="切换组织"
                className="admin-org-switcher"
                variant="invisible"
            >
                {current?.name ?? "所有组织"}
            </ActionMenu.Button>
            <ActionMenu.Overlay>
                <ActionList style={{ minWidth: 220 }}>
                    <ActionList.LinkItem href="/admin" active={!currentOrganizationId}>
                        <ActionList.LeadingVisual>
                            <HomeIcon/>
                        </ActionList.LeadingVisual>
                        所有组织
                    </ActionList.LinkItem>
                    {organizations.length > 0
                        ? <ActionList.Divider/>
                        : null}
                    {organizations.length === 0
                        ? (
                            <ActionList.Item disabled>没有可访问的组织</ActionList.Item>
                        )
                        : (
                            organizations.map((organization) => (
                                <ActionList.LinkItem
                                    key={organization.id}
                                    href={`/admin/organizations/${organization.id}`}
                                    active={organization.id === currentOrganizationId}
                                >
                                    {organization.name}
                                    <ActionList.TrailingVisual>
                                        <RoleBadge role={organization.role}/>
                                    </ActionList.TrailingVisual>
                                </ActionList.LinkItem>
                            ))
                        )}
                </ActionList>
            </ActionMenu.Overlay>
        </ActionMenu>
    );
}
