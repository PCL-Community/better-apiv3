import { clearPublicL1Cache } from "@/infrastructure/cache/public-cache";
import { getDb } from "@/infrastructure/db";
import {
    accessRules,
    account,
    announcements,
    announcementTranslations,
    channels,
    channelSignatureRequirements,
    lobbyServices,
    organizationMembers,
    organizationRoleGrants,
    organizations,
    projects,
    projectTargets,
    serviceCredentials,
    storageMirrors,
    user,
} from "@/infrastructure/db/schema";
import { resetLocalRateLimits } from "@/infrastructure/http/rate-limit";
import { sql } from "drizzle-orm";

export async function truncateAll(): Promise<void> {
    clearPublicL1Cache();
    resetLocalRateLimits();
    await getDb().execute(
        sql`
            TRUNCATE TABLE
                channel_sparkle_pointers,
                sparkle_signatures,
                sparkle_publications,
                sparkle_artifact_metadata,
                project_sparkle_configs,
                channel_repo_pointers,
                repo_publication_files,
                repo_publications,
                channel_repo_memberships,
                repo_packages,
                project_repo_configs,
                channel_manifest_pointers,
                withdrawals,
                object_signatures,
                manifest_publications,
                deployments,
                release_preparations,
                signing_keys,
                release_notes,
                idempotency_records,
                job_attempts,
                job_dispatches,
                jobs,
                upload_sessions,
                delta_patches,
                artifacts,
                releases,
                object_mirror_states,
                channel_signature_requirements,
                service_credentials,
                lobby_services,
                announcement_translations,
                announcements,
                channels,
                project_targets,
                storage_mirrors,
                projects,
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

export async function createProject(input: {
    id?: string;
    organizationId: string;
    slug: string;
    name?: string;
    defaultLocale?: string;
    supportedLocales?: string[];
}) {
    const [row] = await getDb()
        .insert(projects)
        .values({
            ...(
                input.id
                    ? { id: input.id }
                    : {}
            ),
            organizationId: input.organizationId,
            slug: input.slug,
            name: input.name ?? input.slug,
            defaultLocale: input.defaultLocale ?? "zh-CN",
            supportedLocales: input.supportedLocales ?? ["zh-CN"],
        })
        .returning();
    if (!row) {
        throw new Error("Failed to create project");
    }
    return row;
}

export async function addTarget(input: {
    organizationId: string;
    projectId: string;
    platform: "windows" | "linux" | "macos";
    arch: "x64" | "arm64" | "universal";
    packageFormat: string;
    delivery?: "direct" | "package_repo";
    patchSupported?: boolean;
    label?: string | null;
}) {
    const [row] = await getDb()
        .insert(projectTargets)
        .values({
            organizationId: input.organizationId,
            projectId: input.projectId,
            platform: input.platform,
            arch: input.arch,
            packageFormat: input.packageFormat,
            delivery: input.delivery ?? "direct",
            patchSupported: input.patchSupported ?? true,
            label: input.label ?? null,
        })
        .returning();
    if (!row) {
        throw new Error("Failed to create target");
    }
    return row;
}

export async function addChannel(input: {
    organizationId: string;
    projectId: string;
    slug: string;
    name?: string;
}) {
    const [row] = await getDb()
        .insert(channels)
        .values({
            organizationId: input.organizationId,
            projectId: input.projectId,
            slug: input.slug,
            name: input.name ?? input.slug,
        })
        .returning();
    if (!row) {
        throw new Error("Failed to create channel");
    }
    await getDb()
        .insert(channelSignatureRequirements)
        .values([
            { channelId: row.id, scheme: "ml-dsa-87", required: true, minKeyCount: 1 },
            { channelId: row.id, scheme: "rsa-4096", required: true, minKeyCount: 1 },
        ])
        .onConflictDoNothing();
    return row;
}

export async function addAnnouncement(input: {
    organizationId: string;
    projectId: string;
    state?: "draft" | "published" | "archived";
    pinned?: boolean;
    publishedAt?: Date | null;
    startsAt?: Date | null;
    endsAt?: Date | null;
    scopeChannels?: string[];
    scopePlatforms?: string[];
    scopePackages?: string[];
    sourceVersion?: number;
    rowVersion?: number;
}) {
    const [row] = await getDb()
        .insert(announcements)
        .values({
            organizationId: input.organizationId,
            projectId: input.projectId,
            state: input.state ?? "draft",
            pinned: input.pinned ?? false,
            publishedAt: input.publishedAt ?? null,
            startsAt: input.startsAt ?? null,
            endsAt: input.endsAt ?? null,
            scopeChannels: input.scopeChannels ?? [],
            scopePlatforms: input.scopePlatforms ?? [],
            scopePackages: input.scopePackages ?? [],
            sourceVersion: input.sourceVersion ?? 1,
            rowVersion: input.rowVersion ?? 1,
        })
        .returning();
    if (!row) {
        throw new Error("Failed to create announcement");
    }
    return row;
}

export async function addTranslation(input: {
    announcementId: string;
    locale: string;
    title?: string;
    bodyMarkdown?: string;
    actions?: Array<{ label: string; url: string }>;
    sourceVersion?: number;
    reviewedAt?: Date | null;
}) {
    await getDb()
        .insert(announcementTranslations)
        .values({
            announcementId: input.announcementId,
            locale: input.locale,
            title: input.title ?? input.locale,
            bodyMarkdown: input.bodyMarkdown ?? "body",
            actions: input.actions ?? [],
            sourceVersion: input.sourceVersion ?? 1,
            reviewedAt: input.reviewedAt ?? null,
        });
}

export async function addLobbyService(input: {
    organizationId: string;
    projectId: string;
    slug: string;
    name?: string;
    critical?: boolean;
    maintenance?: boolean;
    staleAfterSeconds?: number;
}) {
    const [row] = await getDb()
        .insert(lobbyServices)
        .values({
            organizationId: input.organizationId,
            projectId: input.projectId,
            slug: input.slug,
            name: input.name ?? input.slug,
            critical: input.critical ?? false,
            maintenance: input.maintenance ?? false,
            staleAfterSeconds: input.staleAfterSeconds ?? 90,
        })
        .returning();
    if (!row) {
        throw new Error("Failed to create lobby service");
    }
    return row;
}

export async function addCredential(input: {
    organizationId: string;
    projectId: string;
    serviceId: string;
    tokenHash: string;
    tokenPrefix?: string;
    expiresAt?: Date | null;
    revokedAt?: Date | null;
}) {
    const [row] = await getDb()
        .insert(serviceCredentials)
        .values({
            organizationId: input.organizationId,
            projectId: input.projectId,
            serviceId: input.serviceId,
            tokenHash: input.tokenHash,
            tokenPrefix: input.tokenPrefix ?? input.tokenHash.slice(0, 12),
            allowedActions: ["heartbeat"],
            expiresAt: input.expiresAt ?? null,
            revokedAt: input.revokedAt ?? null,
        })
        .returning();
    if (!row) {
        throw new Error("Failed to create credential");
    }
    return row;
}

export async function addMirror(input: {
    organizationId: string;
    projectId: string;
    name: string;
    kind?: "ftp" | "http";
    publicBaseUrl?: string;
    groupName?: string;
    priority?: number;
    required?: boolean;
    enabled?: boolean;
}) {
    const [row] = await getDb()
        .insert(storageMirrors)
        .values({
            organizationId: input.organizationId,
            projectId: input.projectId,
            name: input.name,
            kind: input.kind ?? "http",
            publicBaseUrl: input.publicBaseUrl ?? "https://mirror.example.com",
            groupName: input.groupName ?? "global",
            priority: input.priority ?? 100,
            required: input.required ?? false,
            enabled: input.enabled ?? true,
        })
        .returning();
    if (!row) {
        throw new Error("Failed to create mirror");
    }
    return row;
}
