"use client";

import { Loader2Icon, Trash2Icon } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";

import { RoleBadge } from "@/components/role-badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { apiFetch } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import { ORG_ROLE_LABELS, orgRoleValues, type OrgRole } from "@/modules/access/roles";
import type { AccessRuleDto } from "@/modules/organizations/schemas";

const kindLabels: Record<AccessRuleDto["kind"], string> = {
  github_user: "GitHub 用户",
  github_org: "GitHub 组织",
  github_team: "GitHub Team",
};

function ruleTarget(rule: AccessRuleDto): string {
  if (rule.kind === "github_user") {
    return rule.githubUserId ?? "—";
  }
  if (rule.kind === "github_org") {
    return rule.githubOrgSlug ?? "—";
  }
  return `${rule.githubOrgSlug ?? "—"}/${rule.githubTeamSlug ?? "—"}`;
}

export function AccessRuleManager({
  organizationId,
  rules,
  canManage,
}: {
  organizationId: string;
  rules: AccessRuleDto[];
  canManage: boolean;
}) {
  const router = useRouter();
  const [kind, setKind] = useState<AccessRuleDto["kind"]>("github_team");
  const [githubUserId, setGithubUserId] = useState("");
  const [githubOrgSlug, setGithubOrgSlug] = useState("");
  const [githubTeamSlug, setGithubTeamSlug] = useState("");
  const [role, setRole] = useState<OrgRole>("viewer");
  const [pending, setPending] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const targetValid =
    kind === "github_user"
      ? /^\d+$/.test(githubUserId.trim())
      : kind === "github_org"
        ? githubOrgSlug.trim().length > 0
        : githubOrgSlug.trim().length > 0 && githubTeamSlug.trim().length > 0;

  async function createRule() {
    if (!targetValid || pending) {
      return;
    }

    setPending(true);
    try {
      await apiFetch(`/api/v3/organizations/${organizationId}/access-rules`, {
        method: "POST",
        body: JSON.stringify({
          kind,
          role,
          githubUserId: kind === "github_user" ? githubUserId.trim() : undefined,
          githubOrgSlug: kind === "github_user" ? undefined : githubOrgSlug.trim(),
          githubTeamSlug: kind === "github_team" ? githubTeamSlug.trim() : undefined,
        }),
      });
      toast.success("登录规则已添加");
      setGithubUserId("");
      setGithubOrgSlug("");
      setGithubTeamSlug("");
      router.refresh();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "添加规则失败");
    } finally {
      setPending(false);
    }
  }

  async function removeRule(ruleId: string) {
    setDeletingId(ruleId);
    try {
      await apiFetch(`/api/v3/organizations/${organizationId}/access-rules/${ruleId}`, {
        method: "DELETE",
      });
      toast.success("登录规则已删除");
      router.refresh();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "删除规则失败");
    } finally {
      setDeletingId(null);
    }
  }

  return (
    <div className="space-y-4">
      {canManage ? (
        <form
          className="bg-card grid gap-3 rounded-lg border p-4 md:grid-cols-[160px_1fr_1fr_150px_auto]"
          onSubmit={(event) => {
            event.preventDefault();
            void createRule();
          }}
        >
          <div className="grid gap-2">
            <Label>类型</Label>
            <Select value={kind} onValueChange={(value) => setKind(value as AccessRuleDto["kind"])}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="github_team">GitHub Team</SelectItem>
                <SelectItem value="github_org">GitHub 组织</SelectItem>
                <SelectItem value="github_user">GitHub 用户</SelectItem>
              </SelectContent>
            </Select>
          </div>

          {kind === "github_user" ? (
            <div className="grid gap-2 md:col-span-2">
              <Label htmlFor="rule-github-id">GitHub 数字 ID</Label>
              <Input
                id="rule-github-id"
                inputMode="numeric"
                placeholder="例如 116699482"
                value={githubUserId}
                onChange={(event) => setGithubUserId(event.target.value)}
                disabled={pending}
              />
            </div>
          ) : (
            <>
              <div className="grid gap-2">
                <Label htmlFor="rule-org-slug">组织 slug</Label>
                <Input
                  id="rule-org-slug"
                  placeholder="acme"
                  value={githubOrgSlug}
                  onChange={(event) => setGithubOrgSlug(event.target.value)}
                  disabled={pending}
                />
              </div>
              <div className="grid gap-2">
                <Label htmlFor="rule-team-slug">Team slug</Label>
                <Input
                  id="rule-team-slug"
                  placeholder="release"
                  value={githubTeamSlug}
                  onChange={(event) => setGithubTeamSlug(event.target.value)}
                  disabled={pending || kind !== "github_team"}
                />
              </div>
            </>
          )}

          <div className="grid gap-2">
            <Label>角色</Label>
            <Select value={role} onValueChange={(value) => setRole(value as OrgRole)}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {orgRoleValues.map((value) => (
                  <SelectItem key={value} value={value}>
                    {ORG_ROLE_LABELS[value]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="flex items-end">
            <Button type="submit" className="w-full" disabled={!targetValid || pending}>
              {pending ? <Loader2Icon className="animate-spin" /> : null}
              添加
            </Button>
          </div>
        </form>
      ) : null}

      {rules.length === 0 ? (
        <p className="bg-card text-muted-foreground rounded-lg border p-4 text-sm">
          还没有登录规则。除 Owner 白名单外，其他用户需要匹配至少一条规则才能登录。
        </p>
      ) : (
        <div className="overflow-x-auto rounded-lg border">
          <table className="w-full text-sm">
            <thead className="bg-muted/50 text-left">
              <tr>
                <th className="px-4 py-3 font-medium">类型</th>
                <th className="px-4 py-3 font-medium">目标</th>
                <th className="px-4 py-3 font-medium">映射角色</th>
                <th className="px-4 py-3 font-medium">创建时间</th>
                <th className="px-4 py-3 text-right font-medium">操作</th>
              </tr>
            </thead>
            <tbody>
              {rules.map((rule) => (
                <tr key={rule.id} className="border-t">
                  <td className="px-4 py-3">{kindLabels[rule.kind]}</td>
                  <td className="px-4 py-3 font-mono text-xs">{ruleTarget(rule)}</td>
                  <td className="px-4 py-3">
                    <RoleBadge role={rule.role} />
                  </td>
                  <td className="text-muted-foreground px-4 py-3 text-xs">
                    {formatDateTime(rule.createdAt)}
                  </td>
                  <td className="px-4 py-3 text-right">
                    {canManage ? (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        disabled={deletingId === rule.id}
                        onClick={() => void removeRule(rule.id)}
                      >
                        {deletingId === rule.id ? (
                          <Loader2Icon className="animate-spin" />
                        ) : (
                          <Trash2Icon />
                        )}
                        删除
                      </Button>
                    ) : (
                      <span className="text-muted-foreground text-xs">只读</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
