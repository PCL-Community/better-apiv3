export type AccessRuleDto = {
    id: string;
    kind: "github_user" | "github_org" | "github_team";
    githubUserId: string | null;
    githubOrgSlug: string | null;
    githubTeamSlug: string | null;
    role: "viewer" | "editor" | "maintainer" | "owner";
    enabled: boolean;
    createdAt: string;
};

export type AuditLogItemDto = {
    id: string;
    organizationId: string | null;
    actorUserId: string | null;
    actorName: string | null;
    actorEmail: string | null;
    action: string;
    targetType: string | null;
    targetId: string | null;
    metadata: Record<string, unknown>;
    requestId: string | null;
    createdAt: string;
};

export type AuditLogListDto = {
    items: Array<{
        id: string;
        organizationId: string | null;
        actorUserId: string | null;
        actorName: string | null;
        actorEmail: string | null;
        action: string;
        targetType: string | null;
        targetId: string | null;
        metadata: Record<string, unknown>;
        requestId: string | null;
        createdAt: string;
    }>;
    nextCursor: string | null;
};

export type AnnouncementDetailDto = {
    id: string;
    organizationId: string;
    projectId: string;
    state: "draft" | "published" | "archived";
    startsAt: string | null;
    endsAt: string | null;
    publishedAt: string | null;
    pinned: boolean;
    scopeChannels: Array<string>;
    scopePlatforms: Array<string>;
    scopePackages: Array<string>;
    sourceVersion: number;
    rowVersion: number;
    translations: Array<{
        locale: string;
        title: string;
        bodyMarkdown: string;
        actions: Array<{ label: string; url: string }>;
        sourceVersion: number;
        reviewedAt: string | null;
        stale: boolean;
    }>;
};

export type MemberDto = {
    userId: string;
    name: string;
    email: string;
    image: string | null;
    explicitRole: "viewer" | "editor" | "maintainer" | "owner" | null;
    grantRoles: Array<"viewer" | "editor" | "maintainer" | "owner">;
    effectiveRole: "viewer" | "editor" | "maintainer" | "owner" | null;
    disabledAt: string | null;
    createdAt: string | null;
    lastVerifiedAt: string | null;
};

export type OrganizationDto = {
    id: string;
    slug: string;
    name: string;
    policyVersion: number;
    createdAt: string;
    updatedAt: string;
    role: "viewer" | "editor" | "maintainer" | "owner";
};

export type ProjectDto = {
    id: string;
    organizationId: string;
    slug: string;
    name: string;
    visibility: "public";
    defaultLocale: string;
    supportedLocales: Array<string>;
    features: Record<string, unknown>;
    createdAt: string;
    updatedAt: string;
};

export type ProjectRepoConfigDto = {
    id: string;
    projectId: string;
    format: "rpm" | "apt";
    enabled: boolean;
    allowedPackageNames: Array<string>;
    aptOrigin: string;
    aptLabel: string;
    aptComponent: string;
    aptValidUntilDays: number;
    rpmRequirePackageSig: boolean;
    retentionDays: number;
    maxVersionsPerChannel: number;
    createdAt: string;
    updatedAt: string;
};

export type SparkleConfigDto = {
    projectId: string;
    enabled: boolean;
    bundleIdentifier: string;
    feedTitle: string;
    feedDescription: string;
    defaultMinMacosVersion: string;
    notesMode: "inline_markdown" | "external_html";
    enclosureBaseUrl: string | null;
    includeMirrorsExtension: boolean;
    createdAt: string;
    updatedAt: string;
};

export type AnnouncementDto = Pick<AnnouncementDetailDto, "id" | "state" | "pinned"> & {
    updatedAt: string;
    translations: Array<{ locale: string; title: string }>;
};

export type AutomationSettings = {
    epoch: number;
    policyVersion: number;
    keys: Array<{
        keyid: string;
        algorithm: "ml-dsa-87" | "rsa-4096-pss-sha512";
        spkiBase64: string;
    }>;
    signerTokenHashes: Array<string>;
    approvalKeys: Array<string>;
    targetIds: Array<string>;
    lifetimeHours: number;
    renewHours: number;
    schedule: {
        cron: string;
        timezone: string;
        versionFile: string;
        basePointer: string;
        codePointer: string;
        suffix: string;
    } | null;
    github: {
        prerelease: boolean;
        followUps: Array<{ workflow: string; inputs: Record<string, string> }>;
    } | null;
    enabled: boolean;
    repository: string;
    repositoryId: number;
    ref: string;
    workflow: string;
    reusableWorkflows: Array<string>;
    baseline?: { base: string; code: number } | undefined;
    versionRule?: "custom" | "beta" | "semver" | undefined;
    retention?: number | undefined;
    repositories?: Array<"rpm" | "apt"> | undefined;
    sparkle?: boolean | undefined;
    mirrors?: boolean | undefined;
};

export type TargetDto = {
    id: string;
    organizationId: string;
    projectId: string;
    platform: "windows" | "linux" | "macos";
    arch: "x64" | "arm64" | "universal";
    packageFormat: string;
    delivery: "direct" | "package_repo";
    label: string | null;
    createdAt: string;
};

export type ChannelDto = {
    id: string;
    organizationId: string;
    projectId: string;
    slug: string;
    name: string;
    revision: number;
    createdAt: string;
    updatedAt: string;
};

export type PublicLobbyStatusDto = {
    status: "unknown" | "operational" | "degraded" | "unavailable" | "maintenance";
    observedAt: string | null;
    validUntil: string | null;
    degradedReason: string | null;
    services: Array<{
        slug: string;
        name: string;
        critical: boolean;
        status: "unknown" | "operational" | "degraded" | "unavailable" | "maintenance";
        reason: string | null;
        observedAt: string | null;
        validUntil: string | null;
    }>;
};

export type LobbyServiceDto = {
    id: string;
    organizationId: string;
    projectId: string;
    slug: string;
    name: string;
    critical: boolean;
    maintenance: boolean;
    staleAfterSeconds: number;
};

export type MirrorTask = {
    id: string;
    state: "running" | "queued" | "succeeded" | "failed" | "uncertain" | "cancelled" | "retrying";
    progress: number;
    updatedAt: string;
    error: string | null;
    digest: string;
};

export type StorageMirrorDto = {
    tasks: MirrorTask[];
    total: number;
    ready: number;
    id: string;
    revision: number;
    hostKey: string | null;
    name: string;
    kind: "ftp" | "http";
    endpoint: string | null;
    hasCredentials: boolean;
    publicBaseUrl: string;
    groupName: string;
    priority: number;
    required: boolean;
    enabled: boolean;
    syncStatus?:
        "ready" | "failed" | "cancelled" | "pending" | "idle" | "syncing" | "retrying" | undefined;
};

export type ChannelRepoPointerDto = {
    channelId: string;
    format: "apt" | "rpm";
    repoArchKey: string;
    aptComponent: string | null;
    publicationId: string;
    revision: number;
    updatedAt: string;
    publication: RepoPublicationDto;
};

export type ChannelRepoMembershipDto = {
    channelId: string;
    repoPackageId: string;
    package: RepoPackageDto;
    addedAt: string;
};

export type RepoPackageDto = {
    errorCode?: string | null;
    deleteAfterAt?: string | null;
    id: string;
    releaseId: string | null;
    format: "apt" | "rpm";
    packageName: string | null;
    packageVersion: string | null;
    repoArch: string | null;
    fileName: string;
    sha256: string;
    size: number;
    verifiedSize: number;
    state: "verified" | "retired";
    createdAt: string;
};

export type RepoPublicationDto = {
    id: string;
    channelId: string;
    format: "rpm" | "apt";
    repoArch: "x86_64" | "aarch64" | null;
    publicationSequence: number;
    source: "release" | "renewal" | "withdrawal" | "rebuild";
    state: "building" | "verified" | "awaiting_signature" | "rejected" | "superseded";
    unsignedEntrySha256: string | null;
    validUntil: string | null;
    packageCount: number;
    errorCode?: string | null;
    errorMessage?: string | null;
    createdAt: string;
    verifiedAt: string | null;
    publishedAt: string | null;
};

export type ReleaseDto = { id: string; version: string; versionCode: number };

export type SparklePublicationDto = {
    id: string;
    channelId: string;
    targetId: string;
    releaseId: string | null;
    kind: "release" | "pause" | "renewal";
    deploymentSequence: number;
    publicationSequence: number;
    sha256: string;
    expiresAt: string;
    state: "draft" | "verified" | "awaiting_signature" | "rejected" | "superseded";
    createdAt: string;
    verifiedAt: string | null;
    publishedAt: string | null;
};

export type AnnouncementAction = { label: string; url: string };

export type CredentialDto = {
    id: string;
    tokenPrefix: string;
    expiresAt: string | null;
    revokedAt: string | null;
    lastUsedAt: string | null;
    createdAt: string;
};

export type SigningKeyDto = {
    id: string;
    keyId: string;
    usage: import("./enums").SigningKeyUsage;
    scheme: import("./enums").SignatureScheme;
    fingerprint: string;
    state: "active" | "retired" | "revoked";
    createdAt: string;
    revokedAt: string | null;
    dependentPackages: string[];
};
