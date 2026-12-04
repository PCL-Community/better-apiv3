import { AdminPage } from "@/components/admin-page";
import { CopyButton } from "@/components/admin/copy-button";
import { EmptyState } from "@/components/admin/empty-state";
import { OrganizationTable } from "@/components/admin/organization-table";
import { requireServerSession } from "@/infrastructure/auth/server";
import { getEnv } from "@/infrastructure/env";
import { listOrganizations } from "@/modules/organizations/service";

import type { Metadata } from "next";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
    title: "组织",
};

const bootstrapOwnerGithubId = getEnv().BOOTSTRAP_OWNER_GITHUB_ID ?? "<github-id>";
const bootstrapCommand = `bun run bootstrap:owner \
  --github-id ${bootstrapOwnerGithubId} \
  --org-slug <slug> \
  --org-name "<组织名称>"`;

export default async function AdminHomePage() {
    const session = await requireServerSession();
    const organizations = await listOrganizations(session.user.id);

    return (
        <AdminPage
            breadcrumbs={[{ label: "组织" }]}
            title="组织"
        >
            {organizations.length === 0
                ? (
                    <EmptyState
                        title="还没有可访问的组织"
                        description="首个 Owner 需要通过受控命令初始化，而不是由第一个登录的人自动获得权限。"
                    >
          <pre
              style={{
                  margin: "0 auto",
                  padding: 16,
                  background: "var(--bgColor-muted)",
                  borderRadius: "var(--borderRadius-medium)",
                  textAlign: "left",
                  fontSize: 12,
                  overflowX: "auto",
                  maxWidth: 720,
              }}
          >
            {bootstrapCommand}
          </pre>
                        <div style={{ display: "flex", justifyContent: "center", marginTop: 12 }}>
                            <CopyButton value={bootstrapCommand}/>
                        </div>
                    </EmptyState>
                )
                : (
                    <OrganizationTable organizations={organizations}/>
                )}
        </AdminPage>
    );
}
