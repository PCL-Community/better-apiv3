"use client";

import type { OrgRole } from "@/modules/access/roles";
import { Label } from "@primer/react";
import { useTranslations } from "next-intl";

const roleVariants: Record<
    OrgRole,
    "default" | "primary" | "secondary" | "accent" | "success" | "attention"
> =
    {
        owner: "success",
        maintainer: "accent",
        editor: "attention",
        viewer: "secondary",
    };

export function RoleBadge({ role }: { role: OrgRole | null }) {
    const t = useTranslations("Roles");
    return role
        ? (
            <Label variant={roleVariants[role]}>{t(role)}</Label>
        )
        : (
            <Label variant="secondary">{t("none")}</Label>
        );
}
