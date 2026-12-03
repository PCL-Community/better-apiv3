import { Badge } from "@/components/ui/badge";
import { ORG_ROLE_LABELS, type OrgRole } from "@/modules/access/roles";

const roleVariants: Record<OrgRole, "default" | "secondary" | "outline" | "destructive"> = {
  owner: "default",
  maintainer: "secondary",
  editor: "outline",
  viewer: "secondary",
};

export function RoleBadge({ role }: { role: OrgRole | null }) {
  return !role ? (
    <Badge variant="outline">无权限</Badge>
  ) : (
    <Badge variant={roleVariants[role]}>{ORG_ROLE_LABELS[role]}</Badge>
  );
}
