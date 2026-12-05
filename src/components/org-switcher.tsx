"use client";

import { RoleBadge } from "@/components/role-badge";
import type { OrgRole } from "@/modules/access/roles";
import { HomeIcon } from "@primer/octicons-react";
import { ActionList, ActionMenu } from "@primer/react";
import { useTranslations } from "next-intl";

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
    const t = useTranslations("Nav");
    const current = organizations.find((organization) => organization.id === currentOrganizationId);

    return (
        <ActionMenu>
            <ActionMenu.Button
                aria-label={t("switchOrg")}
                className="admin-org-switcher"
                variant="invisible"
            >
                {current?.name ?? t("allOrgs")}
            </ActionMenu.Button>
            <ActionMenu.Overlay>
                <ActionList style={{ minWidth: 220 }}>
                    <ActionList.LinkItem href="/admin" active={!currentOrganizationId}>
                        <ActionList.LeadingVisual>
                            <HomeIcon/>
                        </ActionList.LeadingVisual>
                        {t("allOrgs")}
                    </ActionList.LinkItem>
                    {organizations.length > 0
                        ? <ActionList.Divider/>
                        : null}
                    {organizations.length === 0
                        ? (
                            <ActionList.Item disabled>{t("noAccessibleOrgs")}</ActionList.Item>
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
