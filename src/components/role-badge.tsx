import { ORG_ROLE_LABELS, type OrgRole } from "@/modules/access/roles";
import { Label } from "@primer/react";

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
    return role
        ? (
            <Label variant={roleVariants[role]}>{ORG_ROLE_LABELS[role]}</Label>
        )
        : (
            <Label variant="secondary">无权限</Label>
        );
}
