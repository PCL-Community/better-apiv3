import { closeDatabase, getDb } from "@/infrastructure/db";
import { account, organizationMembers, organizations, user } from "@/infrastructure/db/schema";
import { getEnv } from "@/infrastructure/config";
import { recordAudit } from "@/modules/audit/service";

import { and, eq } from "drizzle-orm";
import { parseArgs } from "node:util";

const slugPattern = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

function usage(): never {
    console.error(`Usage:
  bun run bootstrap:owner --github-id <id> --org-slug <slug> --org-name "<name>"

The GitHub account must have signed in at least once so a local user row exists.`);
    process.exit(1);
}

async function main() {
    const { values } = parseArgs({
        options: {
            "github-id": { type: "string" },
            "org-slug": { type: "string" },
            "org-name": { type: "string" },
        },
        strict: true,
    });

    const githubId = values["github-id"]?.trim();
    const orgSlug = values["org-slug"]?.trim();
    const orgName = values["org-name"]?.trim();

    if (!githubId || !/^\d+$/.test(githubId)) {
        usage();
    }
    if (!orgSlug || !slugPattern.test(orgSlug)) {
        usage();
    }
    if (!orgName || orgName.length > 100) {
        usage();
    }

    const env = getEnv();
    if (env.BOOTSTRAP_OWNER_GITHUB_ID && env.BOOTSTRAP_OWNER_GITHUB_ID !== githubId) {
        console.warn(
            `Warning: BOOTSTRAP_OWNER_GITHUB_ID is ${env.BOOTSTRAP_OWNER_GITHUB_ID}, but --github-id is ${githubId}.`,
        );
    }

    const db = getDb();

    try {
        const [existingUser] = await db
            .select({
                id: user.id,
                name: user.name,
                email: user.email,
            })
            .from(account)
            .innerJoin(user, eq(account.userId, user.id))
            .where(and(eq(account.providerId, "github"), eq(account.accountId, githubId)))
            .limit(1);

        if (!existingUser) {
            console.error(
                `No local user is linked to GitHub ID ${githubId}.\nAsk that account to sign in once, then run this command again.`,
            );
            process.exitCode = 1;
            return;
        }

        const result = await db.transaction(async (tx) => {
            const [existingOrganization] = await tx
                .select()
                .from(organizations)
                .where(eq(organizations.slug, orgSlug))
                .limit(1);

            const organization =
                existingOrganization
                ?? (
                    await tx
                        .insert(organizations)
                        .values({
                            slug: orgSlug,
                            name: orgName,
                        })
                        .returning()
                )[0];

            if (!organization) {
                throw new Error("Failed to create organization");
            }

            if (existingOrganization && existingOrganization.name !== orgName) {
                await tx
                    .update(organizations)
                    .set({ name: orgName, updatedAt: new Date() })
                    .where(eq(organizations.id, organization.id));
            }

            await tx
                .insert(organizationMembers)
                .values({
                    organizationId: organization.id,
                    userId: existingUser.id,
                    role: "owner",
                })
                .onConflictDoUpdate({
                    target: [organizationMembers.organizationId, organizationMembers.userId],
                    set: {
                        role: "owner",
                        disabledAt: null,
                        updatedAt: new Date(),
                    },
                });

            await recordAudit(tx, {
                organizationId: organization.id,
                actorUserId: existingUser.id,
                action: "organization.bootstrap_owner",
                targetType: "organization",
                targetId: organization.id,
                metadata: {
                    githubId,
                    source: "bootstrap-owner-cli",
                    organizationSlug: organization.slug,
                },
            });

            return organization;
        });

        console.log(
            `Owner initialized.\n  organization: ${result.name} (${result.slug})\n  organizationId: ${result.id}\n  user: ${existingUser.name} <${existingUser.email}>\n  githubId: ${githubId}`,
        );
    } finally {
        await closeDatabase();
    }
}

main().catch(async (error) => {
    console.error(error);
    await closeDatabase();
    process.exit(1);
});
