export const orgRoleValues = ["viewer", "editor", "maintainer", "owner"] as const;
export type OrgRole = (typeof orgRoleValues)[number];

export const accessRuleKindValues = ["github_user", "github_org", "github_team"] as const;
export type AccessRuleKind = (typeof accessRuleKindValues)[number];

export const platformValues = ["windows", "linux", "macos"] as const;
export type Platform = (typeof platformValues)[number];

export const archValues = ["x64", "arm64", "universal"] as const;
export type Arch = (typeof archValues)[number];

export const announcementStateValues = ["draft", "published", "archived"] as const;
export type AnnouncementState = (typeof announcementStateValues)[number];

export const mirrorKindValues = ["ftp", "http"] as const;
export type MirrorKind = (typeof mirrorKindValues)[number];

export const deliveryValues = ["direct", "package_repo"] as const;
export type Delivery = (typeof deliveryValues)[number];

export const artifactFormatValues = ["single_file", "zip", "tar_gz"] as const;
export type ArtifactFormat = (typeof artifactFormatValues)[number];

export const releaseStateValues = ["draft", "processing", "ready", "failed"] as const;
export type ReleaseState = (typeof releaseStateValues)[number];

export const artifactStateValues = [
    "pending_upload",
    "verifying",
    "verified",
    "rejected",
    "skipped",
] as const;
export type ArtifactState = (typeof artifactStateValues)[number];

export const uploadPurposeValues = ["artifact", "patch", "repo_package"] as const;
export type UploadPurpose = (typeof uploadPurposeValues)[number];

export const uploadSessionStateValues = [
    "created",
    "uploading",
    "completing",
    "completed",
    "aborted",
    "expired",
    "failed",
] as const;
export type UploadSessionState = (typeof uploadSessionStateValues)[number];

export const jobKindValues = [
    "verify_artifact",
    "verify_delta",
    "mirror_object",
    "cleanup_upload_sessions",
    "prepare_manifest",
    "prepare_sparkle",
    "verify_repo_package",
    "build_repo_snapshot",
] as const;
export type JobKind = (typeof jobKindValues)[number];

export const jobStateValues = ["queued", "running", "succeeded", "failed", "cancelled"] as const;
export type JobState = (typeof jobStateValues)[number];

export const mirrorStateValues = ["pending", "syncing", "ready", "failed"] as const;
export type MirrorState = (typeof mirrorStateValues)[number];

export const signingKeyUsageValues = [
    "manifest",
    "sparkle_feed",
    "apt_repo",
    "rpm_repo",
    "rpm_package",
] as const;
export type SigningKeyUsage = (typeof signingKeyUsageValues)[number];

export const signatureSchemeValues = [
    "ml-dsa-87",
    "rsa-4096",
    "openpgp-rsa4096",
    "openpgp-pqc-mldsa87",
] as const;
export type SignatureScheme = (typeof signatureSchemeValues)[number];

export const repoFormatValues = ["apt", "rpm"] as const;
export type RepoFormat = (typeof repoFormatValues)[number];

export const preparationKindValues = ["release", "pause"] as const;
export type PreparationKind = (typeof preparationKindValues)[number];

export const preparationStateValues = [
    "processing",
    "awaiting_signature",
    "ready",
    "failed",
    "stale",
    "deployed",
] as const;
export type PreparationState = (typeof preparationStateValues)[number];

export const publicationKindValues = ["release", "pause", "renewal"] as const;
export type PublicationKind = (typeof publicationKindValues)[number];

export const publicationStateValues = [
    "draft",
    "awaiting_signature",
    "verified",
    "rejected",
    "superseded",
] as const;
export type PublicationState = (typeof publicationStateValues)[number];

export const publicationSourceValues = [
    "prepared",
    "pause",
    "renewal",
] as const;
export type PublicationSource = (typeof publicationSourceValues)[number];

export const deploymentKindValues = ["release", "pause"] as const;
export type DeploymentKind = (typeof deploymentKindValues)[number];

export const signingKeyStateValues = ["active", "retired", "revoked"] as const;
export type SigningKeyState = (typeof signingKeyStateValues)[number];
