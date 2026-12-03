import { sql } from "drizzle-orm";

import { getDb } from "@/infrastructure/db";
import {
  accessRules,
  account,
  organizationMembers,
  organizationRoleGrants,
  organizations,
  user,
} from "@/infrastructure/db/schema";

export async function truncateAll(): Promise<void> {
  await getDb().execute(
    sql`TRUNCATE TABLE
            audit_logs,
      organization_role_grants,
      access_rules,
      organization_members,
      organizations,
      session,
      account,
      verification,
      "user"
    RESTART IDENTITY CASCADE`,
  );
}

export async function createUser(input: {
  id: string;
  name: string;
  email: string;
}): Promise<void> {
  await getDb().insert(user).values({
    id: input.id,
    name: input.name,
    email: input.email,
    emailVerified: true,
  });
}

export async function createOrganization(input: {
  id: string;
  slug: string;
  name: string;
}): Promise<void> {
  await getDb().insert(organizations).values(input);
}

export async function addMember(input: {
  organizationId: string;
  userId: string;
  role: "viewer" | "editor" | "maintainer" | "owner";
  disabledAt?: Date | null;
}): Promise<void> {
  await getDb()
    .insert(organizationMembers)
    .values({
      organizationId: input.organizationId,
      userId: input.userId,
      role: input.role,
      disabledAt: input.disabledAt ?? null,
    });
}

export async function addRule(input: {
  id: string;
  organizationId: string;
  githubUserId?: string;
  role: "viewer" | "editor" | "maintainer" | "owner";
}): Promise<void> {
  await getDb()
    .insert(accessRules)
    .values({
      id: input.id,
      organizationId: input.organizationId,
      kind: "github_user",
      githubUserId: input.githubUserId ?? "123",
      role: input.role,
    });
}

export async function addGrant(input: {
  organizationId: string;
  userId: string;
  ruleId: string;
  role: "viewer" | "editor" | "maintainer" | "owner";
}): Promise<void> {
  await getDb().insert(organizationRoleGrants).values({
    organizationId: input.organizationId,
    userId: input.userId,
    ruleId: input.ruleId,
    role: input.role,
  });
}

export async function addGithubAccount(input: {
  id: string;
  userId: string;
  githubId: string;
}): Promise<void> {
  await getDb().insert(account).values({
    id: input.id,
    userId: input.userId,
    providerId: "github",
    accountId: input.githubId,
    createdAt: new Date(),
    updatedAt: new Date(),
  });
}
