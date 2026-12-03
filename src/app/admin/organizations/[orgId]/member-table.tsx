"use client";

import { Loader2Icon } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";

import { RoleBadge } from "@/components/role-badge";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { apiFetch } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import { ORG_ROLE_LABELS, orgRoleValues, type OrgRole } from "@/modules/access/roles";
import type { MemberDto } from "@/modules/organizations/schemas";

type MemberTableProps = {
  organizationId: string;
  members: MemberDto[];
  canManage: boolean;
  currentUserId: string;
};

export function MemberTable({
  organizationId,
  members,
  canManage,
  currentUserId,
}: MemberTableProps) {
  const router = useRouter();
  const [pendingUserId, setPendingUserId] = useState<string | null>(null);

  async function updateMember(member: MemberDto, input: { role?: OrgRole; disabled?: boolean }) {
    setPendingUserId(member.userId);
    try {
      await apiFetch(`/api/v3/organizations/${organizationId}/members/${member.userId}`, {
        method: "PATCH",
        body: JSON.stringify(input),
      });
      toast.success("成员权限已更新");
      router.refresh();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "更新失败");
    } finally {
      setPendingUserId(null);
    }
  }

  return (
    <div className="overflow-x-auto rounded-lg border">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>成员</TableHead>
            <TableHead>显式角色</TableHead>
            <TableHead>GitHub 授权</TableHead>
            <TableHead>有效角色</TableHead>
            <TableHead>状态</TableHead>
            <TableHead className="text-right">操作</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {members.length === 0 ? (
            <TableRow>
              <TableCell colSpan={6} className="text-muted-foreground h-24 text-center">
                暂无成员
              </TableCell>
            </TableRow>
          ) : null}
          {members.map((member) => {
            const pending = pendingUserId === member.userId;
            const disabled = member.disabledAt !== null;

            return (
              <TableRow key={member.userId}>
                <TableCell>
                  <div className="flex flex-col gap-1">
                    <div className="flex items-center gap-2">
                      <span className="font-medium">{member.name}</span>
                      {member.userId === currentUserId ? <Badge variant="outline">你</Badge> : null}
                    </div>
                    <span className="text-muted-foreground text-xs">{member.email}</span>
                  </div>
                </TableCell>
                <TableCell>
                  {canManage ? (
                    <Select
                      value={member.explicitRole ?? "none"}
                      disabled={pending}
                      onValueChange={(value) => {
                        if (value === "none") {
                          return;
                        }
                        void updateMember(member, { role: value as OrgRole });
                      }}
                    >
                      <SelectTrigger className="w-36">
                        <SelectValue placeholder="未设置" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="none" disabled>
                          未设置
                        </SelectItem>
                        {orgRoleValues.map((role) => (
                          <SelectItem key={role} value={role}>
                            {ORG_ROLE_LABELS[role]}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  ) : (
                    <RoleBadge role={member.explicitRole} />
                  )}
                </TableCell>
                <TableCell>
                  {member.grantRoles.length > 0 ? (
                    <div className="flex flex-wrap gap-1">
                      {member.grantRoles.map((role) => (
                        <Badge key={role} variant="outline">
                          {ORG_ROLE_LABELS[role]}
                        </Badge>
                      ))}
                    </div>
                  ) : (
                    <span className="text-muted-foreground text-xs">—</span>
                  )}
                </TableCell>
                <TableCell>
                  <RoleBadge role={member.effectiveRole} />
                </TableCell>
                <TableCell>
                  {disabled ? (
                    <Badge variant="destructive">已禁用</Badge>
                  ) : (
                    <span className="text-muted-foreground text-xs">
                      最近校验 {formatDateTime(member.lastVerifiedAt)}
                    </span>
                  )}
                </TableCell>
                <TableCell className="text-right">
                  {canManage ? (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={pending}
                      onClick={() => void updateMember(member, { disabled: !disabled })}
                    >
                      {pending ? <Loader2Icon className="animate-spin" /> : null}
                      {disabled ? "启用" : "禁用"}
                    </Button>
                  ) : (
                    <span className="text-muted-foreground text-xs">只读</span>
                  )}
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </div>
  );
}
