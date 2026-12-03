import type { Metadata } from "next";
import Link from "next/link";

import { RoleBadge } from "@/components/role-badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { requireServerSession } from "@/infrastructure/auth/server";
import { listOrganizations } from "@/modules/organizations/service";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "组织",
};

export default async function AdminHomePage() {
  const session = await requireServerSession();
  const organizations = await listOrganizations(session.user.id);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">组织</h1>
          <p className="text-muted-foreground mt-1 text-sm">你当前可访问的组织和角色。</p>
        </div>
      </div>

      {organizations.length === 0 ? (
        <Card>
          <CardHeader>
            <CardTitle>还没有可访问的组织</CardTitle>
            <CardDescription>
              首个 Owner 需要通过受控命令初始化，而不是由第一个登录的人自动获得权限。
            </CardDescription>
          </CardHeader>
          <CardContent>
            <pre className="bg-muted overflow-x-auto rounded-md p-4 text-xs leading-6">
              {`bun run bootstrap:owner \\
  --github-id 116699482 \\
  --org-slug <slug> \\
  --org-name "<组织名称>"`}
            </pre>
          </CardContent>
        </Card>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {organizations.map((organization) => (
            <Card key={organization.id} className="flex flex-col">
              <CardHeader>
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <CardTitle className="truncate">{organization.name}</CardTitle>
                    <CardDescription className="mt-1 font-mono text-xs">
                      {organization.slug}
                    </CardDescription>
                  </div>
                  <RoleBadge role={organization.role} />
                </div>
              </CardHeader>
              <CardContent className="flex-1">
                <p className="text-muted-foreground text-xs">
                  策略版本 {organization.policyVersion}
                </p>
              </CardContent>
              <CardFooter>
                <Button asChild variant="outline" size="sm">
                  <Link href={`/admin/organizations/${organization.id}`}>管理组织</Link>
                </Button>
              </CardFooter>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
