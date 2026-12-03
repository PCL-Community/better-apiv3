import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";

import { RoleBadge } from "@/components/role-badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { requireServerSession } from "@/infrastructure/auth/server";
import { ApiError } from "@/infrastructure/http/errors";
import { getOrganization, listAccessRules, listMembers } from "@/modules/organizations/service";

import { AccessRuleManager } from "./access-rule-manager";
import { AddMemberForm } from "./add-member-form";
import { MemberTable } from "./member-table";
import { OrganizationSettingsForm } from "./organization-settings-form";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "组织详情",
};

export default async function OrganizationPage({ params }: { params: Promise<{ orgId: string }> }) {
  const { orgId } = await params;
  const session = await requireServerSession();

  let organization;
  try {
    organization = await getOrganization(session.user.id, orgId);
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) {
      notFound();
    }
    throw error;
  }

  const [members, rules] = await Promise.all([
    listMembers(session.user.id, orgId),
    listAccessRules(session.user.id, orgId),
  ]);

  return (
    <div className="space-y-8">
      <div>
        <Button asChild variant="ghost" size="sm" className="-ml-3">
          <Link href="/admin">← 返回组织列表</Link>
        </Button>
      </div>

      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">{organization.name}</h1>
          <div className="text-muted-foreground mt-1 flex items-center gap-3 text-sm">
            <span className="font-mono text-xs">{organization.slug}</span>
            <RoleBadge role={organization.role} />
          </div>
        </div>
      </div>

      {organization.role === "owner" ? (
        <Card>
          <CardHeader>
            <CardTitle>组织设置</CardTitle>
            <CardDescription>
              修改展示名称。slug 创建后固定，避免破坏已有 API 路径。
            </CardDescription>
          </CardHeader>
          <CardContent>
            <OrganizationSettingsForm organization={organization} />
          </CardContent>
        </Card>
      ) : null}

      <section className="space-y-3">
        <div>
          <h2 className="text-lg font-semibold tracking-tight">登录规则</h2>
          <p className="text-muted-foreground mt-1 text-sm">
            GitHub 用户、组织或 Team 匹配后允许登录，并映射到组织角色。规则在下次登录时生效。
          </p>
        </div>
        <AccessRuleManager
          organizationId={organization.id}
          rules={rules}
          canManage={organization.role === "owner"}
        />
      </section>

      <section className="space-y-3">
        <div>
          <h2 className="text-lg font-semibold tracking-tight">成员</h2>
          <p className="text-muted-foreground mt-1 text-sm">
            显式角色由 Owner 管理。GitHub 授权来自登录规则，下次登录时刷新。
          </p>
        </div>
        {organization.role === "owner" ? <AddMemberForm organizationId={organization.id} /> : null}
        <MemberTable
          organizationId={organization.id}
          members={members}
          canManage={organization.role === "owner"}
          currentUserId={session.user.id}
        />
      </section>
    </div>
  );
}
