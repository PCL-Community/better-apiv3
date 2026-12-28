CREATE TYPE "public"."announcement_state" AS ENUM('draft', 'published', 'archived');--> statement-breakpoint
CREATE TYPE "public"."job_kind" AS ENUM('mirror_object');--> statement-breakpoint
CREATE TYPE "public"."job_state" AS ENUM('queued', 'running', 'succeeded', 'failed', 'cancelled');--> statement-breakpoint
CREATE TYPE "public"."artifact_format" AS ENUM('single_file', 'zip', 'tar_gz');--> statement-breakpoint
CREATE TYPE "public"."release_state" AS ENUM('processing', 'ready', 'failed');--> statement-breakpoint
CREATE TYPE "public"."access_rule_kind" AS ENUM('github_user', 'github_org', 'github_team');--> statement-breakpoint
CREATE TYPE "public"."org_role" AS ENUM('viewer', 'editor', 'maintainer', 'owner');--> statement-breakpoint
CREATE TYPE "public"."arch" AS ENUM('x64', 'arm64', 'universal');--> statement-breakpoint
CREATE TYPE "public"."delivery" AS ENUM('direct', 'package_repo');--> statement-breakpoint
CREATE TYPE "public"."platform" AS ENUM('windows', 'linux', 'macos');--> statement-breakpoint
CREATE TYPE "public"."publication_kind" AS ENUM('release', 'pause', 'renewal');--> statement-breakpoint
CREATE TYPE "public"."publication_state" AS ENUM('draft', 'awaiting_signature', 'verified', 'rejected', 'superseded');--> statement-breakpoint
CREATE TYPE "public"."signing_key_state" AS ENUM('active', 'retired', 'revoked');--> statement-breakpoint
CREATE TYPE "public"."signing_key_usage" AS ENUM('sparkle_feed', 'apt_repo', 'rpm_repo', 'rpm_package');--> statement-breakpoint
CREATE TYPE "public"."repo_format" AS ENUM('apt', 'rpm');--> statement-breakpoint
CREATE TYPE "public"."mirror_kind" AS ENUM('ftp', 'http');--> statement-breakpoint
CREATE TYPE "public"."object_mirror_state" AS ENUM('pending', 'syncing', 'ready', 'failed', 'cancelled');--> statement-breakpoint
CREATE TABLE "announcement_translations"
(
    "announcement_id" uuid                                   NOT NULL,
    "locale"          text                                   NOT NULL,
    "title"           text                                   NOT NULL,
    "body_markdown"   text                                   NOT NULL,
    "actions"         jsonb                    DEFAULT '[]'::jsonb NOT NULL,
    "source_version"  integer                                NOT NULL,
    "reviewed_at"     timestamp with time zone,
    "created_by"      text,
    "created_at"      timestamp with time zone DEFAULT now() NOT NULL,
    "updated_at"      timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT "announcement_translations_announcement_id_locale_pk" PRIMARY KEY ("announcement_id", "locale")
);
--> statement-breakpoint
CREATE TABLE "announcements"
(
    "id"              uuid PRIMARY KEY         DEFAULT gen_random_uuid() NOT NULL,
    "organization_id" uuid                                               NOT NULL,
    "project_id"      uuid                                               NOT NULL,
    "state"           "announcement_state"     DEFAULT 'draft'           NOT NULL,
    "starts_at"       timestamp with time zone,
    "ends_at"         timestamp with time zone,
    "published_at"    timestamp with time zone,
    "pinned"          boolean                  DEFAULT false             NOT NULL,
    "scope_channels"  text[] DEFAULT ARRAY
            []::text[] NOT NULL,
    "scope_platforms" text[] DEFAULT ARRAY
            []::text[] NOT NULL,
    "scope_packages"  text[] DEFAULT ARRAY
            []::text[] NOT NULL,
    "source_version"  integer                  DEFAULT 1                 NOT NULL,
    "row_version"     integer                  DEFAULT 1                 NOT NULL,
    "created_by"      text,
    "created_at"      timestamp with time zone DEFAULT now()             NOT NULL,
    "updated_at"      timestamp with time zone DEFAULT now()             NOT NULL,
    CONSTRAINT "announcements_source_version_positive" CHECK ("announcements"."source_version"
        > 0),
    CONSTRAINT "announcements_row_version_positive" CHECK ("announcements"."row_version"
        > 0),
    CONSTRAINT "announcements_time_window" CHECK ("announcements"."starts_at" IS NULL OR
                                                  "announcements"."ends_at" IS NULL
        OR
                                                  "announcements"."ends_at"
                                                      >
                                                  "announcements"."starts_at")
);
--> statement-breakpoint
CREATE TABLE "job_attempts"
(
    "job_id"              uuid                                   NOT NULL,
    "attempt"             integer                                NOT NULL,
    "dispatch_generation" integer                                NOT NULL,
    "state"               text                                   NOT NULL,
    "worker_id"           text,
    "started_at"          timestamp with time zone DEFAULT now() NOT NULL,
    "finished_at"         timestamp with time zone,
    "error_code"          text,
    "error_message"       text,
    CONSTRAINT "job_attempts_job_id_attempt_pk" PRIMARY KEY ("job_id", "attempt"),
    CONSTRAINT "job_attempts_attempt_positive" CHECK ("job_attempts"."attempt"
        > 0)
);
--> statement-breakpoint
CREATE TABLE "job_dispatches"
(
    "job_id"              uuid                                   NOT NULL,
    "dispatch_generation" integer                                NOT NULL,
    "next_dispatch_at"    timestamp with time zone DEFAULT now() NOT NULL,
    "dispatched_at"       timestamp with time zone,
    "created_at"          timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT "job_dispatches_job_id_dispatch_generation_pk" PRIMARY KEY ("job_id", "dispatch_generation"),
    CONSTRAINT "job_dispatches_generation_positive" CHECK ("job_dispatches"."dispatch_generation"
        > 0)
);
--> statement-breakpoint
CREATE TABLE "jobs"
(
    "id"                   uuid PRIMARY KEY         DEFAULT gen_random_uuid() NOT NULL,
    "organization_id"      uuid                                               NOT NULL,
    "project_id"           uuid                                               NOT NULL,
    "kind"                 "job_kind"                                         NOT NULL,
    "state"                "job_state"              DEFAULT 'queued'          NOT NULL,
    "stage"                text,
    "progress"             integer,
    "attempt"              integer                  DEFAULT 0                 NOT NULL,
    "max_attempts"         integer                  DEFAULT 3                 NOT NULL,
    "execution_generation" integer                  DEFAULT 0                 NOT NULL,
    "lease_owner"          text,
    "lease_expires_at"     timestamp with time zone,
    "heartbeat_at"         timestamp with time zone,
    "cancel_requested_at"  timestamp with time zone,
    "error_code"           text,
    "error_message"        text,
    "payload"              jsonb                    DEFAULT '{}'::jsonb NOT NULL,
    "result"               jsonb,
    "revision"             integer                  DEFAULT 1                 NOT NULL,
    "created_by"           text,
    "created_at"           timestamp with time zone DEFAULT now()             NOT NULL,
    "started_at"           timestamp with time zone,
    "finished_at"          timestamp with time zone,
    "updated_at"           timestamp with time zone DEFAULT now()             NOT NULL,
    CONSTRAINT "jobs_attempt_nonnegative" CHECK ("jobs"."attempt"
        >= 0),
    CONSTRAINT "jobs_max_attempts_positive" CHECK ("jobs"."max_attempts"
        > 0),
    CONSTRAINT "jobs_progress_range" CHECK ("jobs"."progress" IS NULL OR (
        "jobs"."progress"
            >=
        0
            AND
        "jobs"."progress"
            <=
        100
        )),
    CONSTRAINT "jobs_revision_positive" CHECK ("jobs"."revision"
        > 0)
);
--> statement-breakpoint
CREATE TABLE "artifacts"
(
    "id"              uuid PRIMARY KEY         DEFAULT gen_random_uuid() NOT NULL,
    "organization_id" uuid                                               NOT NULL,
    "project_id"      uuid                                               NOT NULL,
    "release_id"      uuid                                               NOT NULL,
    "target_id"       uuid                                               NOT NULL,
    "file_name"       text                                               NOT NULL,
    "object_key"      text                                               NOT NULL,
    "sha256"          text                                               NOT NULL,
    "size"            bigint                                             NOT NULL,
    "format"          "artifact_format"                                  NOT NULL,
    "verified_at"     timestamp with time zone DEFAULT now()             NOT NULL,
    "created_at"      timestamp with time zone DEFAULT now()             NOT NULL,
    "updated_at"      timestamp with time zone DEFAULT now()             NOT NULL,
    CONSTRAINT "artifacts_sha256_format" CHECK ("artifacts"."sha256" ~ '^[0-9a-f]{64}$'
) ,
	CONSTRAINT "artifacts_size_range" CHECK ("artifacts"."size" between 1 and 2147483648)
);
--> statement-breakpoint
CREATE TABLE "releases"
(
    "id"              uuid PRIMARY KEY         DEFAULT gen_random_uuid() NOT NULL,
    "organization_id" uuid                                               NOT NULL,
    "project_id"      uuid                                               NOT NULL,
    "version"         text                                               NOT NULL,
    "reserved"        boolean                  DEFAULT true              NOT NULL,
    "version_code"    integer                                            NOT NULL,
    "version_commit"  text,
    "notes"           text                     DEFAULT ''                NOT NULL,
    "state"           "release_state"          DEFAULT 'processing'      NOT NULL,
    "row_version"     integer                  DEFAULT 1                 NOT NULL,
    "created_by"      text,
    "created_at"      timestamp with time zone DEFAULT now()             NOT NULL,
    "updated_at"      timestamp with time zone DEFAULT now()             NOT NULL,
    CONSTRAINT "releases_version_commit_format" CHECK ("releases"."version_commit"
        ~ '^[a-f0-9]{40}$'
) ,
	CONSTRAINT "releases_version_format" CHECK ("releases"."version"
            ~ '^[0-9A-Za-z][0-9A-Za-z._+-]{0,63}$'),
	CONSTRAINT "releases_version_code_range" CHECK ("releases"."version_code"
            > 0 AND
            "releases"."version_code"
            <=
            2147483647),
	CONSTRAINT "releases_row_version_positive" CHECK ("releases"."row_version"
        > 0)
);
--> statement-breakpoint
CREATE TABLE "access_rules"
(
    "id"               uuid PRIMARY KEY         DEFAULT gen_random_uuid() NOT NULL,
    "organization_id"  uuid,
    "kind"             "access_rule_kind"                                 NOT NULL,
    "github_org_id"    text,
    "github_org_slug"  text,
    "github_team_id"   text,
    "github_team_slug" text,
    "github_user_id"   text,
    "role"             "org_role",
    "enabled"          boolean                  DEFAULT true              NOT NULL,
    "created_at"       timestamp with time zone DEFAULT now()             NOT NULL,
    "updated_at"       timestamp with time zone DEFAULT now()             NOT NULL,
    CONSTRAINT "access_rules_target_shape" CHECK (
        (
            "access_rules"."kind" = 'github_user'
                AND "access_rules"."github_user_id" IS NOT NULL)
            OR (
            "access_rules"."kind"
                =
            'github_org'
                AND
            "access_rules"."github_org_slug" IS NOT NULL
            )
            OR
        (
            "access_rules"."kind"
                =
            'github_team'
                AND
            "access_rules"."github_org_slug" IS NOT NULL
                AND
            "access_rules"."github_team_slug" IS NOT NULL
            )
        ),
    CONSTRAINT "access_rules_role_required_for_organization" CHECK (
        "access_rules"."organization_id" IS NULL
            OR
        "access_rules"."role" IS NOT NULL)
);
--> statement-breakpoint
CREATE TABLE "audit_logs"
(
    "id"              uuid PRIMARY KEY         DEFAULT gen_random_uuid() NOT NULL,
    "organization_id" uuid,
    "actor_user_id"   text,
    "action"          text                                               NOT NULL,
    "target_type"     text,
    "target_id"       text,
    "metadata"        jsonb                    DEFAULT '{}'::jsonb NOT NULL,
    "request_id"      text,
    "created_at"      timestamp with time zone DEFAULT now()             NOT NULL
);
--> statement-breakpoint
CREATE TABLE "organization_members"
(
    "organization_id" uuid                                      NOT NULL,
    "user_id"         text                                      NOT NULL,
    "role"            "org_role"               DEFAULT 'viewer' NOT NULL,
    "disabled_at"     timestamp with time zone,
    "created_at"      timestamp with time zone DEFAULT now()    NOT NULL,
    "updated_at"      timestamp with time zone DEFAULT now()    NOT NULL,
    CONSTRAINT "organization_members_organization_id_user_id_pk" PRIMARY KEY ("organization_id", "user_id")
);
--> statement-breakpoint
CREATE TABLE "organization_role_grants"
(
    "organization_id" uuid                                   NOT NULL,
    "user_id"         text                                   NOT NULL,
    "rule_id"         uuid                                   NOT NULL,
    "role"            "org_role"                             NOT NULL,
    "verified_at"     timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT "organization_role_grants_organization_id_user_id_rule_id_pk" PRIMARY KEY ("organization_id", "user_id", "rule_id")
);
--> statement-breakpoint
CREATE TABLE "organizations"
(
    "id"             uuid PRIMARY KEY         DEFAULT gen_random_uuid() NOT NULL,
    "slug"           text                                               NOT NULL,
    "name"           text                                               NOT NULL,
    "policy_version" integer                  DEFAULT 1                 NOT NULL,
    "created_at"     timestamp with time zone DEFAULT now()             NOT NULL,
    "updated_at"     timestamp with time zone DEFAULT now()             NOT NULL,
    CONSTRAINT "organizations_slug_format" CHECK ("organizations"."slug"
        ~ '^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$'
)
    );
--> statement-breakpoint
CREATE TABLE "account"
(
    "id"                       text PRIMARY KEY                       NOT NULL,
    "account_id"               text                                   NOT NULL,
    "provider_id"              text                                   NOT NULL,
    "user_id"                  text                                   NOT NULL,
    "access_token"             text,
    "refresh_token"            text,
    "id_token"                 text,
    "access_token_expires_at"  timestamp with time zone,
    "refresh_token_expires_at" timestamp with time zone,
    "scope"                    text,
    "password"                 text,
    "created_at"               timestamp with time zone DEFAULT now() NOT NULL,
    "updated_at"               timestamp with time zone               NOT NULL
);
--> statement-breakpoint
CREATE TABLE "session"
(
    "id"         text PRIMARY KEY                       NOT NULL,
    "expires_at" timestamp with time zone               NOT NULL,
    "token"      text                                   NOT NULL,
    "created_at" timestamp with time zone DEFAULT now() NOT NULL,
    "updated_at" timestamp with time zone               NOT NULL,
    "ip_address" text,
    "user_agent" text,
    "user_id"    text                                   NOT NULL,
    CONSTRAINT "session_token_unique" UNIQUE ("token")
);
--> statement-breakpoint
CREATE TABLE "user"
(
    "id"             text PRIMARY KEY                       NOT NULL,
    "name"           text                                   NOT NULL,
    "email"          text                                   NOT NULL,
    "email_verified" boolean                  DEFAULT false NOT NULL,
    "image"          text,
    "created_at"     timestamp with time zone DEFAULT now() NOT NULL,
    "updated_at"     timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT "user_email_unique" UNIQUE ("email")
);
--> statement-breakpoint
CREATE TABLE "verification"
(
    "id"         text PRIMARY KEY                       NOT NULL,
    "identifier" text                                   NOT NULL,
    "value"      text                                   NOT NULL,
    "expires_at" timestamp with time zone               NOT NULL,
    "created_at" timestamp with time zone DEFAULT now() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "lobby_services"
(
    "id"                  uuid PRIMARY KEY         DEFAULT gen_random_uuid() NOT NULL,
    "organization_id"     uuid                                               NOT NULL,
    "project_id"          uuid                                               NOT NULL,
    "slug"                text                                               NOT NULL,
    "name"                text                                               NOT NULL,
    "critical"            boolean                  DEFAULT false             NOT NULL,
    "maintenance"         boolean                  DEFAULT false             NOT NULL,
    "stale_after_seconds" integer                  DEFAULT 90                NOT NULL,
    "created_at"          timestamp with time zone DEFAULT now()             NOT NULL,
    "updated_at"          timestamp with time zone DEFAULT now()             NOT NULL,
    CONSTRAINT "lobby_services_tenant_id_unique" UNIQUE ("organization_id", "project_id", "id"),
    CONSTRAINT "lobby_services_slug_format" CHECK ("lobby_services"."slug"
        ~ '^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$'
) ,
	CONSTRAINT "lobby_services_stale_positive" CHECK ("lobby_services"."stale_after_seconds"
        > 0)
);
--> statement-breakpoint
CREATE TABLE "service_credentials"
(
    "id"              uuid PRIMARY KEY         DEFAULT gen_random_uuid() NOT NULL,
    "organization_id" uuid                                               NOT NULL,
    "project_id"      uuid                                               NOT NULL,
    "service_id"      uuid                                               NOT NULL,
    "token_hash"      text                                               NOT NULL,
    "token_prefix"    text                                               NOT NULL,
    "allowed_actions" text[] DEFAULT ARRAY
            ['heartbeat']::text[] NOT NULL,
    "expires_at"      timestamp with time zone,
    "revoked_at"      timestamp with time zone,
    "last_used_at"    timestamp with time zone,
    "created_at"      timestamp with time zone DEFAULT now()             NOT NULL
);
--> statement-breakpoint
CREATE TABLE "channels"
(
    "id"              uuid PRIMARY KEY         DEFAULT gen_random_uuid() NOT NULL,
    "organization_id" uuid                                               NOT NULL,
    "project_id"      uuid                                               NOT NULL,
    "slug"            text                                               NOT NULL,
    "name"            text                                               NOT NULL,
    "revision"        integer                  DEFAULT 0                 NOT NULL,
    "created_at"      timestamp with time zone DEFAULT now()             NOT NULL,
    "updated_at"      timestamp with time zone DEFAULT now()             NOT NULL,
    CONSTRAINT "channels_organization_id_unique" UNIQUE ("organization_id", "id"),
    CONSTRAINT "channels_slug_format" CHECK ("channels"."slug"
        ~ '^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$'
) ,
	CONSTRAINT "channels_revision_nonnegative" CHECK ("channels"."revision"
        >= 0)
);
--> statement-breakpoint
CREATE TABLE "project_targets"
(
    "id"              uuid PRIMARY KEY         DEFAULT gen_random_uuid() NOT NULL,
    "organization_id" uuid                                               NOT NULL,
    "project_id"      uuid                                               NOT NULL,
    "platform"        "platform"                                         NOT NULL,
    "arch"            "arch"                                             NOT NULL,
    "package"         text                                               NOT NULL,
    "delivery"        "delivery"               DEFAULT 'direct'          NOT NULL,
    "label"           text,
    "created_at"      timestamp with time zone DEFAULT now()             NOT NULL,
    CONSTRAINT "project_targets_package_format" CHECK ("project_targets"."package"
        ~ '^[a-z0-9][a-z0-9-]{0,31}$'
)
    );
--> statement-breakpoint
CREATE TABLE "projects"
(
    "id"                uuid PRIMARY KEY         DEFAULT gen_random_uuid() NOT NULL,
    "organization_id"   uuid                                               NOT NULL,
    "slug"              text                                               NOT NULL,
    "name"              text                                               NOT NULL,
    "visibility"        text                     DEFAULT 'public'          NOT NULL,
    "default_locale"    text                     DEFAULT 'zh-CN'           NOT NULL,
    "supported_locales" text[] DEFAULT ARRAY
            ['zh-CN']::text[] NOT NULL,
    "features"          jsonb                    DEFAULT '{}'::jsonb NOT NULL,
    "created_at"        timestamp with time zone DEFAULT now()             NOT NULL,
    "updated_at"        timestamp with time zone DEFAULT now()             NOT NULL,
    CONSTRAINT "projects_organization_id_unique" UNIQUE ("organization_id", "id"),
    CONSTRAINT "projects_slug_format" CHECK ("projects"."slug"
        ~ '^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$'
) ,
	CONSTRAINT "projects_visibility_public" CHECK ("projects"."visibility"
        = 'public'),
	CONSTRAINT "projects_default_locale_supported" CHECK ("projects"."default_locale"
            = ANY(
            "projects"."supported_locales"
            )),
	CONSTRAINT "projects_supported_locales_not_empty" CHECK (cardinality
        (
        "projects"."supported_locales"
        )
        >
        0)
);
--> statement-breakpoint
CREATE TABLE "release_notes"
(
    "release_id"     uuid                                   NOT NULL,
    "locale"         text                                   NOT NULL,
    "notes_markdown" text                                   NOT NULL,
    "updated_by"     text,
    "created_at"     timestamp with time zone DEFAULT now() NOT NULL,
    "updated_at"     timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT "release_notes_release_id_locale_pk" PRIMARY KEY ("release_id", "locale")
);
--> statement-breakpoint
CREATE TABLE "signing_keys"
(
    "id"               uuid PRIMARY KEY         DEFAULT gen_random_uuid() NOT NULL,
    "organization_id"  uuid                                               NOT NULL,
    "project_id"       uuid                                               NOT NULL,
    "usage"            "signing_key_usage"                                NOT NULL,
    "scheme"           text                                               NOT NULL,
    "key_id"           text                                               NOT NULL,
    "public_key_der"   text                                               NOT NULL,
    "public_key_armor" text,
    "fingerprint"      text                                               NOT NULL,
    "state"            "signing_key_state"      DEFAULT 'active'          NOT NULL,
    "valid_from"       timestamp with time zone DEFAULT now()             NOT NULL,
    "valid_to"         timestamp with time zone,
    "revoked_at"       timestamp with time zone,
    "created_by"       text,
    "created_at"       timestamp with time zone DEFAULT now()             NOT NULL,
    "updated_at"       timestamp with time zone DEFAULT now()             NOT NULL,
    CONSTRAINT "signing_keys_usage_scheme_shape" CHECK ((
                                                            "signing_keys"."usage" = 'sparkle_feed'
                                                                AND "signing_keys"."scheme" IN
                                                                    ('ml-dsa-87', 'rsa-4096')
                                                                AND "signing_keys"."key_id" ~ '^[0-9a-f]{64}$'
                    AND "signing_keys"."fingerprint" ~ '^[0-9a-f]{64}$'
                    AND "signing_keys"."public_key_armor" IS NULL)
        OR (
                                                            "signing_keys"."usage"
                                                                IN
                                                            (
                                                             'apt_repo',
                                                             'rpm_repo',
                                                             'rpm_package'
                                                                )
                                                                AND
                                                            "signing_keys"."scheme"
                                                                IN
                                                            (
                                                             'openpgp-rsa4096',
                                                             'openpgp-pqc-mldsa87'
                                                                )
                                                                AND
                                                            "signing_keys"."key_id" ~
                '^(?:[0-9a-f]{40}|[0-9a-f]{64})$'
                AND
                "signing_keys"."fingerprint"
                =
                "signing_keys"."key_id"
                AND
                "signing_keys"."public_key_armor"
                IS
                NOT
                NULL
                                                            )),
    CONSTRAINT "signing_keys_state" CHECK ("signing_keys"."state"
        IN ('active', 'retired', 'revoked'))
);
--> statement-breakpoint
CREATE TABLE "channel_repo_memberships"
(
    "id"              uuid PRIMARY KEY         DEFAULT gen_random_uuid() NOT NULL,
    "organization_id" uuid                                               NOT NULL,
    "project_id"      uuid                                               NOT NULL,
    "channel_id"      uuid                                               NOT NULL,
    "format"          "repo_format"                                      NOT NULL,
    "repo_package_id" uuid                                               NOT NULL,
    "added_by"        text,
    "added_at"        timestamp with time zone DEFAULT now()             NOT NULL,
    "removed_at"      timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "channel_repo_pointers"
(
    "channel_id"     uuid                                   NOT NULL,
    "format"         "repo_format"                          NOT NULL,
    "repo_arch_key"  text                                   NOT NULL,
    "publication_id" uuid                                   NOT NULL,
    "revision"       integer                  DEFAULT 1     NOT NULL,
    "updated_at"     timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT "channel_repo_pointers_channel_id_format_repo_arch_key_pk" PRIMARY KEY ("channel_id", "format", "repo_arch_key"),
    CONSTRAINT "channel_repo_pointers_arch_key" CHECK (("channel_repo_pointers"."format" = 'apt' AND
                                                        "channel_repo_pointers"."repo_arch_key" =
                                                        '__all__')
        OR (
                                                           "channel_repo_pointers"."format"
                                                               =
                                                           'rpm'
                                                               AND
                                                           "channel_repo_pointers"."repo_arch_key"
                                                               IN
                                                           (
                                                            'x86_64',
                                                            'aarch64'
                                                               )
                                                           )),
    CONSTRAINT "channel_repo_pointers_revision_positive" CHECK ("channel_repo_pointers"."revision"
        > 0)
);
--> statement-breakpoint
CREATE TABLE "project_repo_configs"
(
    "id"                       uuid PRIMARY KEY         DEFAULT gen_random_uuid() NOT NULL,
    "organization_id"          uuid                                               NOT NULL,
    "project_id"               uuid                                               NOT NULL,
    "format"                   "repo_format"                                      NOT NULL,
    "enabled"                  boolean                  DEFAULT false             NOT NULL,
    "allowed_package_names"    text[] NOT NULL,
    "apt_origin"               text                     DEFAULT ''                NOT NULL,
    "apt_label"                text                     DEFAULT ''                NOT NULL,
    "apt_component"            text                     DEFAULT 'main'            NOT NULL,
    "apt_valid_until_days"     integer                  DEFAULT 14                NOT NULL,
    "rpm_require_package_sig"  boolean                  DEFAULT true              NOT NULL,
    "retention_days"           integer                  DEFAULT 30                NOT NULL,
    "max_versions_per_channel" integer                  DEFAULT 5                 NOT NULL,
    "created_at"               timestamp with time zone DEFAULT now()             NOT NULL,
    "updated_at"               timestamp with time zone DEFAULT now()             NOT NULL,
    CONSTRAINT "project_repo_configs_allowed_packages_nonempty" CHECK (cardinality
                                                                       (
                                                                               "project_repo_configs"."allowed_package_names"
                                                                       )
        >
                                                                       0),
    CONSTRAINT "project_repo_configs_apt_component_format" CHECK ("project_repo_configs"."apt_component"
        ~ '^[a-z0-9][a-z0-9-]{0,31}$'
) ,
	CONSTRAINT "project_repo_configs_apt_valid_days_range" CHECK ("project_repo_configs"."apt_valid_until_days"
            BETWEEN 1 AND 90),
	CONSTRAINT "project_repo_configs_retention_days_range" CHECK ("project_repo_configs"."retention_days"
            BETWEEN 1 AND 365),
	CONSTRAINT "project_repo_configs_max_versions_range" CHECK ("project_repo_configs"."max_versions_per_channel"
            BETWEEN 1 AND 50)
);
--> statement-breakpoint
CREATE TABLE "repo_keyrings"
(
    "project_id"   uuid          NOT NULL,
    "format"       "repo_format" NOT NULL,
    "sha256"       text          NOT NULL,
    "bytes_base64" text          NOT NULL,
    CONSTRAINT "repo_keyrings_project_id_format_sha256_pk" PRIMARY KEY ("project_id", "format", "sha256")
);
--> statement-breakpoint
CREATE TABLE "repo_packages"
(
    "id"                   uuid PRIMARY KEY         DEFAULT gen_random_uuid() NOT NULL,
    "organization_id"      uuid                                               NOT NULL,
    "project_id"           uuid                                               NOT NULL,
    "release_id"           uuid                                               NOT NULL,
    "target_id"            uuid                                               NOT NULL,
    "format"               "repo_format"                                      NOT NULL,
    "package_name"         text,
    "package_version"      text,
    "epoch"                text,
    "release_tag"          text,
    "repo_arch"            text                                               NOT NULL,
    "file_name"            text                                               NOT NULL,
    "object_key"           text,
    "declared_sha256"      text                                               NOT NULL,
    "verified_sha256"      text,
    "declared_size"        bigint                                             NOT NULL,
    "verified_size"        bigint,
    "control_metadata"     jsonb,
    "rpm_sig_fingerprints" text[] DEFAULT ARRAY
            []::text[] NOT NULL,
    "state"                text                     DEFAULT 'verifying'       NOT NULL,
    "error_code"           text,
    "delete_after_at"      timestamp with time zone,
    "created_by"           text,
    "verified_at"          timestamp with time zone,
    "created_at"           timestamp with time zone DEFAULT now()             NOT NULL,
    "updated_at"           timestamp with time zone DEFAULT now()             NOT NULL,
    CONSTRAINT "repo_packages_repo_arch" CHECK ("repo_packages"."repo_arch"
        IN ('amd64', 'arm64', 'x86_64', 'aarch64')),
    CONSTRAINT "repo_packages_state" CHECK ("repo_packages"."state"
        IN ('verifying', 'verified', 'rejected', 'retired')),
    CONSTRAINT "repo_packages_declared_sha256_format" CHECK ("repo_packages"."declared_sha256"
        ~ '^[0-9a-f]{64}$'
) ,
	CONSTRAINT "repo_packages_verified_sha256_format" CHECK ("repo_packages"."verified_sha256"
            IS NULL OR
            "repo_packages"."verified_sha256"
            ~
            '^[0-9a-f]{64}$'),
	CONSTRAINT "repo_packages_declared_size_range" CHECK ("repo_packages"."declared_size"
            > 0 AND
            "repo_packages"."declared_size"
            <=
            2147483648),
	CONSTRAINT "repo_packages_verified_size_range" CHECK ("repo_packages"."verified_size"
            IS NULL OR (
            "repo_packages"."verified_size"
            >
            0
            AND
            "repo_packages"."verified_size"
            <=
            2147483648
            ))
);
--> statement-breakpoint
CREATE TABLE "repo_publication_files"
(
    "publication_id" uuid                 NOT NULL,
    "logical_path"   text                 NOT NULL,
    "object_key"     text                 NOT NULL,
    "sha256"         text                 NOT NULL,
    "size"           bigint               NOT NULL,
    "content_type"   text                 NOT NULL,
    "is_immutable"   boolean DEFAULT true NOT NULL,
    CONSTRAINT "repo_publication_files_publication_id_logical_path_pk" PRIMARY KEY ("publication_id", "logical_path"),
    CONSTRAINT "repo_publication_files_sha256" CHECK ("repo_publication_files"."sha256"
        ~ '^[0-9a-f]{64}$'
) ,
	CONSTRAINT "repo_publication_files_size_nonnegative" CHECK ("repo_publication_files"."size"
        >= 0)
);
--> statement-breakpoint
CREATE TABLE "repo_publications"
(
    "id"                    uuid PRIMARY KEY         DEFAULT gen_random_uuid() NOT NULL,
    "organization_id"       uuid                                               NOT NULL,
    "project_id"            uuid                                               NOT NULL,
    "channel_id"            uuid                                               NOT NULL,
    "format"                "repo_format"                                      NOT NULL,
    "repo_arch"             text,
    "publication_sequence"  integer                                            NOT NULL,
    "source"                text                                               NOT NULL,
    "state"                 text                     DEFAULT 'building'        NOT NULL,
    "unsigned_entry_key"    text,
    "unsigned_entry_sha256" text,
    "signed_entry_key"      text,
    "detached_sig_key"      text,
    "signing_key_id"        text,
    "valid_until"           timestamp with time zone,
    "package_count"         integer                  DEFAULT 0                 NOT NULL,
    "error_code"            text,
    "error_message"         text,
    "delete_after_at"       timestamp with time zone,
    "created_by"            text,
    "created_at"            timestamp with time zone DEFAULT now()             NOT NULL,
    "verified_at"           timestamp with time zone,
    "published_at"          timestamp with time zone,
    CONSTRAINT "repo_publications_sequence_positive" CHECK ("repo_publications"."publication_sequence"
        > 0),
    CONSTRAINT "repo_publications_source" CHECK ("repo_publications"."source"
        IN ('release', 'withdrawal', 'renewal', 'rebuild')),
    CONSTRAINT "repo_publications_state" CHECK ("repo_publications"."state"
        IN ('building', 'awaiting_signature', 'verified', 'rejected', 'superseded')),
    CONSTRAINT "repo_publications_arch_shape" CHECK (("repo_publications"."format" = 'apt' AND
                                                      "repo_publications"."repo_arch" IS NULL)
        OR (
                                                         "repo_publications"."format"
                                                             =
                                                         'rpm'
                                                             AND
                                                         "repo_publications"."repo_arch"
                                                             IN
                                                         (
                                                          'x86_64',
                                                          'aarch64'
                                                             )
                                                         )),
    CONSTRAINT "repo_publications_unsigned_sha256" CHECK ("repo_publications"."unsigned_entry_sha256" IS NULL OR
                                                          "repo_publications"."unsigned_entry_sha256"
        ~
        '^[0-9a-f]{64}$'
) ,
	CONSTRAINT "repo_publications_package_count_nonnegative" CHECK ("repo_publications"."package_count"
        >= 0)
);
--> statement-breakpoint
CREATE TABLE "channel_sparkle_pointers"
(
    "channel_id"     uuid                                   NOT NULL,
    "target_id"      uuid                                   NOT NULL,
    "publication_id" uuid                                   NOT NULL,
    "updated_at"     timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT "channel_sparkle_pointers_channel_id_target_id_pk" PRIMARY KEY ("channel_id", "target_id")
);
--> statement-breakpoint
CREATE TABLE "project_sparkle_configs"
(
    "project_id"                uuid PRIMARY KEY                                   NOT NULL,
    "organization_id"           uuid                                               NOT NULL,
    "enabled"                   boolean                  DEFAULT false             NOT NULL,
    "bundle_identifier"         text                                               NOT NULL,
    "feed_title"                text                                               NOT NULL,
    "feed_description"          text                     DEFAULT ''                NOT NULL,
    "default_min_macos_version" text                     DEFAULT '13.0.0'          NOT NULL,
    "notes_mode"                text                     DEFAULT 'inline_markdown' NOT NULL,
    "enclosure_base_url"        text,
    "include_mirrors_extension" boolean                  DEFAULT true              NOT NULL,
    "created_at"                timestamp with time zone DEFAULT now()             NOT NULL,
    "updated_at"                timestamp with time zone DEFAULT now()             NOT NULL,
    CONSTRAINT "project_sparkle_configs_bundle_id_format" CHECK ("project_sparkle_configs"."bundle_identifier"
        ~ '^[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$'
) ,
	CONSTRAINT "project_sparkle_configs_min_macos_format" CHECK ("project_sparkle_configs"."default_min_macos_version"
            ~ '^\d+\.\d+(?:\.\d+)?$'),
	CONSTRAINT "project_sparkle_configs_notes_mode" CHECK ("project_sparkle_configs"."notes_mode"
            IN ('inline_markdown', 'external_html')),
	CONSTRAINT "project_sparkle_configs_enclosure_url_https" CHECK ("project_sparkle_configs"."enclosure_base_url"
            IS NULL OR
            "project_sparkle_configs"."enclosure_base_url"
            ~
            '^https://[^/\s]+(?:/[^\s]*)?$')
);
--> statement-breakpoint
CREATE TABLE "sparkle_artifact_metadata"
(
    "artifact_id"                     uuid PRIMARY KEY                               NOT NULL,
    "organization_id"                 uuid                                           NOT NULL,
    "project_id"                      uuid                                           NOT NULL,
    "sparkle_version"                 text                                           NOT NULL,
    "short_version_string"            text                                           NOT NULL,
    "min_macos_version"               text,
    "max_macos_version"               text,
    "installation_type"               text                     DEFAULT 'application' NOT NULL,
    "critical_update"                 boolean                  DEFAULT false         NOT NULL,
    "phased_rollout_interval_seconds" integer,
    "apple_team_id"                   text,
    "created_at"                      timestamp with time zone DEFAULT now()         NOT NULL,
    "updated_at"                      timestamp with time zone DEFAULT now()         NOT NULL,
    CONSTRAINT "sparkle_artifact_metadata_min_macos_format" CHECK ("sparkle_artifact_metadata"."min_macos_version" IS NULL OR
                                                                   "sparkle_artifact_metadata"."min_macos_version"
        ~
        '^\d+\.\d+(?:\.\d+)?$'
) ,
	CONSTRAINT "sparkle_artifact_metadata_max_macos_format" CHECK ("sparkle_artifact_metadata"."max_macos_version"
            IS NULL OR
            "sparkle_artifact_metadata"."max_macos_version"
            ~
            '^\d+\.\d+(?:\.\d+)?$'),
	CONSTRAINT "sparkle_artifact_metadata_installation_type" CHECK ("sparkle_artifact_metadata"."installation_type"
            IN ('application', 'package')),
	CONSTRAINT "sparkle_artifact_metadata_phased_rollout_positive" CHECK ("sparkle_artifact_metadata"."phased_rollout_interval_seconds"
            IS NULL OR
            "sparkle_artifact_metadata"."phased_rollout_interval_seconds"
            >
            0),
	CONSTRAINT "sparkle_artifact_metadata_team_id_format" CHECK ("sparkle_artifact_metadata"."apple_team_id"
            IS NULL OR
            "sparkle_artifact_metadata"."apple_team_id"
            ~
            '^[A-Z0-9]{10}$')
);
--> statement-breakpoint
CREATE TABLE "sparkle_publications"
(
    "id"                        uuid PRIMARY KEY         DEFAULT gen_random_uuid()    NOT NULL,
    "organization_id"           uuid                                                  NOT NULL,
    "project_id"                uuid                                                  NOT NULL,
    "channel_id"                uuid                                                  NOT NULL,
    "target_id"                 uuid                                                  NOT NULL,
    "release_id"                uuid,
    "kind"                      "publication_kind"       DEFAULT 'release'            NOT NULL,
    "deployment_sequence"       integer                                               NOT NULL,
    "publication_sequence"      integer                                               NOT NULL,
    "object_key"                text                                                  NOT NULL,
    "sha256"                    text                                                  NOT NULL,
    "signature_policy_snapshot" jsonb                                                 NOT NULL,
    "expires_at"                timestamp with time zone                              NOT NULL,
    "state"                     "publication_state"      DEFAULT 'awaiting_signature' NOT NULL,
    "renewed_from_id"           uuid,
    "created_by"                text,
    "created_at"                timestamp with time zone DEFAULT now()                NOT NULL,
    "verified_at"               timestamp with time zone,
    "published_at"              timestamp with time zone,
    CONSTRAINT "sparkle_publications_deployment_sequence_positive" CHECK ("sparkle_publications"."deployment_sequence"
        > 0),
    CONSTRAINT "sparkle_publications_sequence_positive" CHECK ("sparkle_publications"."publication_sequence"
        > 0),
    CONSTRAINT "sparkle_publications_sha256" CHECK ("sparkle_publications"."sha256"
        ~ '^[0-9a-f]{64}$'
)
    );
--> statement-breakpoint
CREATE TABLE "sparkle_signatures"
(
    "id"               uuid PRIMARY KEY         DEFAULT gen_random_uuid() NOT NULL,
    "organization_id"  uuid                                               NOT NULL,
    "project_id"       uuid                                               NOT NULL,
    "publication_id"   uuid                                               NOT NULL,
    "scheme"           text                                               NOT NULL,
    "key_id"           text                                               NOT NULL,
    "signature_base64" text                                               NOT NULL,
    "verified_at"      timestamp with time zone DEFAULT now()             NOT NULL,
    "created_at"       timestamp with time zone DEFAULT now()             NOT NULL,
    CONSTRAINT "sparkle_signatures_scheme" CHECK ("sparkle_signatures"."scheme"
        IN ('ml-dsa-87', 'rsa-4096')),
    CONSTRAINT "sparkle_signatures_key_id_format" CHECK ("sparkle_signatures"."key_id"
        ~ '^[0-9a-f]{64}$'
)
    );
--> statement-breakpoint
CREATE TABLE "automation_pending_objects"
(
    "id"         uuid PRIMARY KEY         DEFAULT gen_random_uuid() NOT NULL,
    "project_id" uuid                                               NOT NULL,
    "object_key" text                                               NOT NULL,
    "size"       bigint                                             NOT NULL,
    "check_at"   timestamp with time zone DEFAULT now()             NOT NULL,
    CONSTRAINT "automation_pending_objects_positive_size" CHECK ("automation_pending_objects"."size" > 0)
);
--> statement-breakpoint
CREATE TABLE "object_mirror_states"
(
    "object_key"      text                                       NOT NULL,
    "mirror_id"       uuid                                       NOT NULL,
    "organization_id" uuid                                       NOT NULL,
    "project_id"      uuid                                       NOT NULL,
    "object_size"     bigint                                     NOT NULL,
    "object_sha256"   text                                       NOT NULL,
    "state"           "object_mirror_state"    DEFAULT 'pending' NOT NULL,
    "remote_path"     text,
    "remote_size"     bigint,
    "remote_sha256"   text,
    "verified_at"     timestamp with time zone,
    "error_code"      text,
    "attempts"        integer                  DEFAULT 0         NOT NULL,
    "job_id"          uuid,
    "generation"      integer,
    "next_retry_at"   timestamp with time zone,
    "updated_at"      timestamp with time zone DEFAULT now()     NOT NULL,
    CONSTRAINT "object_mirror_states_object_key_mirror_id_pk" PRIMARY KEY ("object_key", "mirror_id"),
    CONSTRAINT "object_mirror_states_sha256_format" CHECK ("object_mirror_states"."object_sha256"
        ~ '^[0-9a-f]{64}$'
) ,
	CONSTRAINT "object_mirror_states_size_positive" CHECK ("object_mirror_states"."object_size"
        > 0),
	CONSTRAINT "object_mirror_states_attempts_nonnegative" CHECK ("object_mirror_states"."attempts"
        >= 0)
);
--> statement-breakpoint
CREATE TABLE "storage_mirrors"
(
    "id"                             uuid PRIMARY KEY         DEFAULT gen_random_uuid() NOT NULL,
    "organization_id"                uuid                                               NOT NULL,
    "project_id"                     uuid                                               NOT NULL,
    "name"                           text                                               NOT NULL,
    "kind"                           "mirror_kind"                                      NOT NULL,
    "endpoint"                       text,
    "endpoint_credentials_encrypted" text,
    "public_base_url"                text                                               NOT NULL,
    "group_name"                     text                                               NOT NULL,
    "priority"                       integer                  DEFAULT 100               NOT NULL,
    "required"                       boolean                  DEFAULT false             NOT NULL,
    "enabled"                        boolean                  DEFAULT true              NOT NULL,
    "created_at"                     timestamp with time zone DEFAULT now()             NOT NULL,
    "updated_at"                     timestamp with time zone DEFAULT now()             NOT NULL,
    CONSTRAINT "storage_mirrors_https" CHECK ("storage_mirrors"."public_base_url"
        ~ '^https://'
) ,
	CONSTRAINT "storage_mirrors_ftp_endpoint" CHECK ("storage_mirrors"."kind"
            <> 'ftp' OR (
            "storage_mirrors"."endpoint"
            IS
            NOT
            NULL
            AND
            (
            "storage_mirrors"."endpoint"
            ~
            '^ftps://'
            OR
            "storage_mirrors"."endpoint"
            ~
            '^sftp://'
            )
            )),
	CONSTRAINT "storage_mirrors_group_format" CHECK ("storage_mirrors"."group_name"
        ~ '^[a-z0-9][a-z0-9-]{0,31}$'),
	CONSTRAINT "storage_mirrors_priority_nonnegative" CHECK ("storage_mirrors"."priority"
        >= 0)
);
--> statement-breakpoint
CREATE TABLE "automation_channels"
(
    "channel_id"     uuid PRIMARY KEY                       NOT NULL,
    "settings"       jsonb                                  NOT NULL,
    "live_settings"  jsonb,
    "revision"       integer                  DEFAULT 1     NOT NULL,
    "sequence"       integer                  DEFAULT 0     NOT NULL,
    "next_check"     timestamp with time zone,
    "last_error"     text,
    "paused"         boolean                  DEFAULT false NOT NULL,
    "current_id"     uuid,
    "last_commit"    text,
    "delegation_sha" text,
    "signed_head"    jsonb,
    "renew_at"       timestamp with time zone,
    "updated_at"     timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT "automation_channel_counters" CHECK ("automation_channels"."revision" > 0 and
                                                    "automation_channels"."sequence" >= 0)
);
--> statement-breakpoint
CREATE TABLE "automation_files"
(
    "plan_id"    uuid                  NOT NULL,
    "name"       text                  NOT NULL,
    "size"       bigint                NOT NULL,
    "metadata"   text                  NOT NULL,
    "token"      text                  NOT NULL,
    "derived"    boolean DEFAULT false NOT NULL,
    "object_key" text                  NOT NULL,
    "target_id"  uuid,
    CONSTRAINT "automation_files_plan_id_name_pk" PRIMARY KEY ("plan_id", "name"),
    CONSTRAINT "automation_file_positive_size" CHECK ("automation_files"."size" > 0)
);
--> statement-breakpoint
CREATE TABLE "automation_history"
(
    "id"           uuid PRIMARY KEY         DEFAULT gen_random_uuid() NOT NULL,
    "plan_id"      uuid                                               NOT NULL,
    "state"        text                                               NOT NULL,
    "build_number" integer                                            NOT NULL,
    "run_id"       bigint,
    "head"         text,
    "signatures"   jsonb                                              NOT NULL,
    "error"        text,
    "recorded_at"  timestamp with time zone DEFAULT now()             NOT NULL
);
--> statement-breakpoint
CREATE TABLE "automation_plans"
(
    "id"                  uuid PRIMARY KEY                       NOT NULL,
    "channel_id"          uuid                                   NOT NULL,
    "revision"            integer                                NOT NULL,
    "state"               text                                   NOT NULL,
    "approved_by"         text,
    "approval"            text                                   NOT NULL,
    "approval_key"        text,
    "approval_sig"        text,
    "scheduled_commit"    text,
    "build_number"        integer                  DEFAULT 1     NOT NULL,
    "past_runs"           jsonb                    DEFAULT '[]'::jsonb NOT NULL,
    "github_published_at" timestamp with time zone,
    "run_id"              bigint,
    "run_attempt"         integer                  DEFAULT 1     NOT NULL,
    "preparation"         jsonb,
    "index_bytes"         text,
    "index_sha"           text,
    "head"                text,
    "signatures"          jsonb                    DEFAULT '[]'::jsonb NOT NULL,
    "published_at"        timestamp with time zone,
    "external_id"         bigint,
    "follow_ups"          jsonb                    DEFAULT '[]'::jsonb NOT NULL,
    "follow_up_at"        timestamp with time zone,
    "next_tick"           timestamp with time zone DEFAULT now() NOT NULL,
    "attempts"            integer                  DEFAULT 0     NOT NULL,
    "error"               text,
    "created_at"          timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT "automation_channel_plan" UNIQUE ("channel_id", "id"),
    CONSTRAINT "automation_plan_counters" CHECK ("automation_plans"."revision" > 0 and
                                                 "automation_plans"."build_number" > 0 and
                                                 "automation_plans"."run_attempt" > 0 and
                                                 "automation_plans"."attempts" >= 0)
);
--> statement-breakpoint
CREATE TABLE "build_profiles"
(
    "project_id" uuid PRIMARY KEY NOT NULL,
    "profile"    jsonb            NOT NULL
);
--> statement-breakpoint
CREATE TABLE "platform_counters"
(
    "project_id" uuid PRIMARY KEY NOT NULL,
    "mac_build"  integer          NOT NULL
);
--> statement-breakpoint
CREATE TABLE "project_delegations"
(
    "project_id" uuid                     NOT NULL,
    "revision"   integer                  NOT NULL,
    "digest"     text                     NOT NULL,
    "bundle"     text                     NOT NULL,
    "expires_at" timestamp with time zone NOT NULL,
    CONSTRAINT "project_delegations_project_id_revision_pk" PRIMARY KEY ("project_id", "revision"),
    CONSTRAINT "delegation_digest" UNIQUE ("project_id", "digest")
);
--> statement-breakpoint
CREATE TABLE "unsigned_nightly_receipts"
(
    "id"         uuid PRIMARY KEY NOT NULL,
    "channel_id" uuid             NOT NULL,
    "digest"     text             NOT NULL,
    "commit"     text             NOT NULL
);
--> statement-breakpoint
CREATE TABLE "release_drafts"
(
    "id"           uuid PRIMARY KEY         DEFAULT gen_random_uuid() NOT NULL,
    "project_id"   uuid                                               NOT NULL,
    "channel_id"   uuid                                               NOT NULL,
    "version"      text                                               NOT NULL,
    "translations" jsonb                                              NOT NULL,
    "revision"     integer                  DEFAULT 1                 NOT NULL,
    "created_at"   timestamp with time zone DEFAULT now()             NOT NULL,
    "updated_at"   timestamp with time zone DEFAULT now()             NOT NULL
);
--> statement-breakpoint
CREATE TABLE "distribution_jobs"
(
    "plan_id"                uuid                                       NOT NULL,
    "destination"            text                                       NOT NULL,
    "arch"                   text                     DEFAULT 'all'     NOT NULL,
    "state"                  text                     DEFAULT 'pending' NOT NULL,
    "withdrawn"              boolean                  DEFAULT false     NOT NULL,
    "error"                  text,
    "publication_id"         uuid,
    "pending_publication_id" uuid,
    "pending_hash"           text,
    "retry_at"               timestamp with time zone,
    "previous_id"            uuid,
    "package_ids"            jsonb                    DEFAULT '[]'::jsonb NOT NULL,
    "config_hash"            text,
    "updated_at"             timestamp with time zone DEFAULT now()     NOT NULL,
    CONSTRAINT "distribution_jobs_plan_id_destination_arch_pk" PRIMARY KEY ("plan_id", "destination", "arch")
);
--> statement-breakpoint
ALTER TABLE "announcement_translations"
    ADD CONSTRAINT "announcement_translations_announcement_id_announcements_id_fk" FOREIGN KEY ("announcement_id") REFERENCES "public"."announcements" ("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repo_keyrings"
    ADD CONSTRAINT "repo_keyrings_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects" ("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "announcement_translations"
    ADD CONSTRAINT "announcement_translations_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user" ("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "announcements"
    ADD CONSTRAINT "announcements_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user" ("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "announcements"
    ADD CONSTRAINT "announcements_project_fk" FOREIGN KEY ("organization_id", "project_id") REFERENCES "public"."projects" ("organization_id", "id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_attempts"
    ADD CONSTRAINT "job_attempts_job_id_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."jobs" ("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_dispatches"
    ADD CONSTRAINT "job_dispatches_job_id_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."jobs" ("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jobs"
    ADD CONSTRAINT "jobs_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations" ("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jobs"
    ADD CONSTRAINT "jobs_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects" ("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jobs"
    ADD CONSTRAINT "jobs_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user" ("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "artifacts"
    ADD CONSTRAINT "artifacts_release_id_releases_id_fk" FOREIGN KEY ("release_id") REFERENCES "public"."releases" ("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "artifacts"
    ADD CONSTRAINT "artifacts_target_id_project_targets_id_fk" FOREIGN KEY ("target_id") REFERENCES "public"."project_targets" ("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "artifacts"
    ADD CONSTRAINT "artifacts_project_fk" FOREIGN KEY ("organization_id", "project_id") REFERENCES "public"."projects" ("organization_id", "id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "releases"
    ADD CONSTRAINT "releases_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user" ("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "releases"
    ADD CONSTRAINT "releases_project_fk" FOREIGN KEY ("organization_id", "project_id") REFERENCES "public"."projects" ("organization_id", "id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "access_rules"
    ADD CONSTRAINT "access_rules_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations" ("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_logs"
    ADD CONSTRAINT "audit_logs_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations" ("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_logs"
    ADD CONSTRAINT "audit_logs_actor_user_id_user_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."user" ("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "organization_members"
    ADD CONSTRAINT "organization_members_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations" ("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "organization_members"
    ADD CONSTRAINT "organization_members_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user" ("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "organization_role_grants"
    ADD CONSTRAINT "organization_role_grants_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations" ("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "organization_role_grants"
    ADD CONSTRAINT "organization_role_grants_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user" ("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "organization_role_grants"
    ADD CONSTRAINT "organization_role_grants_rule_id_access_rules_id_fk" FOREIGN KEY ("rule_id") REFERENCES "public"."access_rules" ("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "account"
    ADD CONSTRAINT "account_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user" ("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "session"
    ADD CONSTRAINT "session_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user" ("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lobby_services"
    ADD CONSTRAINT "lobby_services_project_fk" FOREIGN KEY ("organization_id", "project_id") REFERENCES "public"."projects" ("organization_id", "id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_credentials"
    ADD CONSTRAINT "service_credentials_service_fk" FOREIGN KEY ("organization_id", "project_id", "service_id") REFERENCES "public"."lobby_services" ("organization_id", "project_id", "id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channels"
    ADD CONSTRAINT "channels_project_fk" FOREIGN KEY ("organization_id", "project_id") REFERENCES "public"."projects" ("organization_id", "id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_targets"
    ADD CONSTRAINT "project_targets_project_fk" FOREIGN KEY ("organization_id", "project_id") REFERENCES "public"."projects" ("organization_id", "id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "projects"
    ADD CONSTRAINT "projects_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations" ("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "release_notes"
    ADD CONSTRAINT "release_notes_release_id_releases_id_fk" FOREIGN KEY ("release_id") REFERENCES "public"."releases" ("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "release_notes"
    ADD CONSTRAINT "release_notes_updated_by_user_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."user" ("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "signing_keys"
    ADD CONSTRAINT "signing_keys_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user" ("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "signing_keys"
    ADD CONSTRAINT "signing_keys_project_fk" FOREIGN KEY ("organization_id", "project_id") REFERENCES "public"."projects" ("organization_id", "id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_repo_memberships"
    ADD CONSTRAINT "channel_repo_memberships_channel_id_channels_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channels" ("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_repo_memberships"
    ADD CONSTRAINT "channel_repo_memberships_repo_package_id_repo_packages_id_fk" FOREIGN KEY ("repo_package_id") REFERENCES "public"."repo_packages" ("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_repo_memberships"
    ADD CONSTRAINT "channel_repo_memberships_added_by_user_id_fk" FOREIGN KEY ("added_by") REFERENCES "public"."user" ("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_repo_memberships"
    ADD CONSTRAINT "channel_repo_memberships_project_fk" FOREIGN KEY ("organization_id", "project_id") REFERENCES "public"."projects" ("organization_id", "id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_repo_memberships"
    ADD CONSTRAINT "channel_repo_memberships_channel_fk" FOREIGN KEY ("organization_id", "channel_id") REFERENCES "public"."channels" ("organization_id", "id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_repo_pointers"
    ADD CONSTRAINT "channel_repo_pointers_channel_id_channels_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channels" ("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_repo_pointers"
    ADD CONSTRAINT "channel_repo_pointers_publication_id_repo_publications_id_fk" FOREIGN KEY ("publication_id") REFERENCES "public"."repo_publications" ("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_repo_configs"
    ADD CONSTRAINT "project_repo_configs_project_fk" FOREIGN KEY ("organization_id", "project_id") REFERENCES "public"."projects" ("organization_id", "id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repo_packages"
    ADD CONSTRAINT "repo_packages_release_id_releases_id_fk" FOREIGN KEY ("release_id") REFERENCES "public"."releases" ("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repo_packages"
    ADD CONSTRAINT "repo_packages_target_id_project_targets_id_fk" FOREIGN KEY ("target_id") REFERENCES "public"."project_targets" ("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repo_packages"
    ADD CONSTRAINT "repo_packages_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user" ("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repo_packages"
    ADD CONSTRAINT "repo_packages_project_fk" FOREIGN KEY ("organization_id", "project_id") REFERENCES "public"."projects" ("organization_id", "id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repo_publication_files"
    ADD CONSTRAINT "repo_publication_files_publication_id_repo_publications_id_fk" FOREIGN KEY ("publication_id") REFERENCES "public"."repo_publications" ("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repo_publications"
    ADD CONSTRAINT "repo_publications_channel_id_channels_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channels" ("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repo_publications"
    ADD CONSTRAINT "repo_publications_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user" ("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repo_publications"
    ADD CONSTRAINT "repo_publications_project_fk" FOREIGN KEY ("organization_id", "project_id") REFERENCES "public"."projects" ("organization_id", "id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repo_publications"
    ADD CONSTRAINT "repo_publications_channel_fk" FOREIGN KEY ("organization_id", "channel_id") REFERENCES "public"."channels" ("organization_id", "id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_sparkle_pointers"
    ADD CONSTRAINT "channel_sparkle_pointers_channel_id_channels_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channels" ("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_sparkle_pointers"
    ADD CONSTRAINT "channel_sparkle_pointers_target_id_project_targets_id_fk" FOREIGN KEY ("target_id") REFERENCES "public"."project_targets" ("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_sparkle_pointers"
    ADD CONSTRAINT "channel_sparkle_pointers_publication_id_sparkle_publications_id_fk" FOREIGN KEY ("publication_id") REFERENCES "public"."sparkle_publications" ("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_sparkle_configs"
    ADD CONSTRAINT "project_sparkle_configs_project_fk" FOREIGN KEY ("organization_id", "project_id") REFERENCES "public"."projects" ("organization_id", "id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sparkle_artifact_metadata"
    ADD CONSTRAINT "sparkle_artifact_metadata_artifact_id_artifacts_id_fk" FOREIGN KEY ("artifact_id") REFERENCES "public"."artifacts" ("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sparkle_artifact_metadata"
    ADD CONSTRAINT "sparkle_artifact_metadata_project_fk" FOREIGN KEY ("organization_id", "project_id") REFERENCES "public"."projects" ("organization_id", "id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sparkle_publications"
    ADD CONSTRAINT "sparkle_publications_channel_id_channels_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channels" ("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sparkle_publications"
    ADD CONSTRAINT "sparkle_publications_target_id_project_targets_id_fk" FOREIGN KEY ("target_id") REFERENCES "public"."project_targets" ("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sparkle_publications"
    ADD CONSTRAINT "sparkle_publications_release_id_automation_plans_id_fk" FOREIGN KEY ("release_id") REFERENCES "public"."automation_plans" ("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sparkle_publications"
    ADD CONSTRAINT "sparkle_publications_renewed_from_id_sparkle_publications_id_fk" FOREIGN KEY ("renewed_from_id") REFERENCES "public"."sparkle_publications" ("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sparkle_publications"
    ADD CONSTRAINT "sparkle_publications_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user" ("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sparkle_publications"
    ADD CONSTRAINT "sparkle_publications_project_fk" FOREIGN KEY ("organization_id", "project_id") REFERENCES "public"."projects" ("organization_id", "id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sparkle_publications"
    ADD CONSTRAINT "sparkle_publications_channel_fk" FOREIGN KEY ("organization_id", "channel_id") REFERENCES "public"."channels" ("organization_id", "id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sparkle_signatures"
    ADD CONSTRAINT "sparkle_signatures_publication_id_sparkle_publications_id_fk" FOREIGN KEY ("publication_id") REFERENCES "public"."sparkle_publications" ("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sparkle_signatures"
    ADD CONSTRAINT "sparkle_signatures_project_fk" FOREIGN KEY ("organization_id", "project_id") REFERENCES "public"."projects" ("organization_id", "id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "automation_pending_objects"
    ADD CONSTRAINT "automation_pending_objects_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects" ("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "object_mirror_states"
    ADD CONSTRAINT "object_mirror_states_mirror_id_storage_mirrors_id_fk" FOREIGN KEY ("mirror_id") REFERENCES "public"."storage_mirrors" ("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "storage_mirrors"
    ADD CONSTRAINT "storage_mirrors_project_fk" FOREIGN KEY ("organization_id", "project_id") REFERENCES "public"."projects" ("organization_id", "id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "automation_channels"
    ADD CONSTRAINT "automation_channels_channel_id_channels_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channels" ("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "automation_channels"
    ADD CONSTRAINT "automation_channels_current_plan_fk" FOREIGN KEY ("channel_id", "current_id") REFERENCES "public"."automation_plans" ("channel_id", "id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "unsigned_nightly_receipts"
    ADD CONSTRAINT "unsigned_nightly_receipts_channel_id_channels_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channels" ("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "automation_files"
    ADD CONSTRAINT "automation_files_plan_id_automation_plans_id_fk" FOREIGN KEY ("plan_id") REFERENCES "public"."automation_plans" ("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "automation_files"
    ADD CONSTRAINT "automation_files_target_id_project_targets_id_fk" FOREIGN KEY ("target_id") REFERENCES "public"."project_targets" ("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "automation_history"
    ADD CONSTRAINT "automation_history_plan_id_automation_plans_id_fk" FOREIGN KEY ("plan_id") REFERENCES "public"."automation_plans" ("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "automation_plans"
    ADD CONSTRAINT "automation_plans_id_releases_id_fk" FOREIGN KEY ("id") REFERENCES "public"."releases" ("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "automation_plans"
    ADD CONSTRAINT "automation_plans_channel_id_automation_channels_channel_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."automation_channels" ("channel_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "build_profiles"
    ADD CONSTRAINT "build_profiles_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects" ("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "platform_counters"
    ADD CONSTRAINT "platform_counters_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects" ("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_delegations"
    ADD CONSTRAINT "project_delegations_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects" ("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "release_drafts"
    ADD CONSTRAINT "release_drafts_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects" ("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "release_drafts"
    ADD CONSTRAINT "release_drafts_channel_id_channels_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channels" ("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "distribution_jobs"
    ADD CONSTRAINT "distribution_jobs_plan_id_automation_plans_id_fk" FOREIGN KEY ("plan_id") REFERENCES "public"."automation_plans" ("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "announcement_translations_locale_idx" ON "announcement_translations" USING btree ("locale");--> statement-breakpoint
CREATE INDEX "announcements_project_state_idx" ON "announcements" USING btree ("project_id","state","published_at");--> statement-breakpoint
CREATE INDEX "job_attempts_generation_idx" ON "job_attempts" USING btree ("job_id","dispatch_generation");--> statement-breakpoint
CREATE INDEX "job_dispatches_due_idx" ON "job_dispatches" USING btree ("next_dispatch_at");--> statement-breakpoint
CREATE INDEX "job_dispatches_pending_idx" ON "job_dispatches" USING btree ("next_dispatch_at","job_id") WHERE "job_dispatches"."dispatched_at"
    IS NULL;--> statement-breakpoint
CREATE INDEX "job_dispatches_job_dispatched_idx" ON "job_dispatches" USING btree ("job_id","dispatched_at");--> statement-breakpoint
CREATE INDEX "jobs_project_created_idx" ON "jobs" USING btree ("project_id","created_at","id");--> statement-breakpoint
CREATE INDEX "jobs_state_idx" ON "jobs" USING btree ("state");--> statement-breakpoint
CREATE INDEX "jobs_lease_idx" ON "jobs" USING btree ("state","lease_expires_at");--> statement-breakpoint
CREATE UNIQUE INDEX "artifacts_release_target_idx" ON "artifacts" USING btree ("release_id","target_id");--> statement-breakpoint
CREATE INDEX "artifacts_project_idx" ON "artifacts" USING btree ("project_id");--> statement-breakpoint
CREATE UNIQUE INDEX "releases_project_version_idx" ON "releases" USING btree ("project_id","version") WHERE "releases"."version_commit"
    is null and "releases"."reserved";--> statement-breakpoint
CREATE UNIQUE INDEX "releases_project_version_code_idx" ON "releases" USING btree ("project_id","version_code") WHERE "releases"."version_commit"
    is null;--> statement-breakpoint
CREATE INDEX "releases_project_created_idx" ON "releases" USING btree ("project_id","created_at","id");--> statement-breakpoint
CREATE INDEX "access_rules_enabled_idx" ON "access_rules" USING btree ("enabled");--> statement-breakpoint
CREATE INDEX "access_rules_organization_id_idx" ON "access_rules" USING btree ("organization_id");--> statement-breakpoint
CREATE INDEX "audit_logs_organization_created_idx" ON "audit_logs" USING btree ("organization_id","created_at","id");--> statement-breakpoint
CREATE INDEX "audit_logs_actor_created_idx" ON "audit_logs" USING btree ("actor_user_id","created_at");--> statement-breakpoint
CREATE INDEX "organization_members_user_id_idx" ON "organization_members" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "organization_role_grants_user_id_idx" ON "organization_role_grants" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "organizations_slug_idx" ON "organizations" USING btree ("slug");--> statement-breakpoint
CREATE INDEX "account_user_id_idx" ON "account" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "account_provider_account_idx" ON "account" USING btree ("provider_id","account_id");--> statement-breakpoint
CREATE INDEX "session_user_id_idx" ON "session" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "verification_identifier_idx" ON "verification" USING btree ("identifier");--> statement-breakpoint
CREATE UNIQUE INDEX "lobby_services_project_slug_idx" ON "lobby_services" USING btree ("project_id","slug");--> statement-breakpoint
CREATE INDEX "lobby_services_project_idx" ON "lobby_services" USING btree ("project_id");--> statement-breakpoint
CREATE UNIQUE INDEX "service_credentials_token_hash_idx" ON "service_credentials" USING btree ("token_hash");--> statement-breakpoint
CREATE INDEX "service_credentials_service_idx" ON "service_credentials" USING btree ("service_id");--> statement-breakpoint
CREATE INDEX "service_credentials_project_idx" ON "service_credentials" USING btree ("project_id");--> statement-breakpoint
CREATE UNIQUE INDEX "channels_project_slug_idx" ON "channels" USING btree ("project_id","slug");--> statement-breakpoint
CREATE INDEX "channels_project_idx" ON "channels" USING btree ("project_id");--> statement-breakpoint
CREATE UNIQUE INDEX "project_targets_unique_idx" ON "project_targets" USING btree ("project_id","platform","arch","package","delivery");--> statement-breakpoint
CREATE INDEX "project_targets_project_idx" ON "project_targets" USING btree ("project_id");--> statement-breakpoint
CREATE UNIQUE INDEX "projects_organization_slug_idx" ON "projects" USING btree ("organization_id","slug");--> statement-breakpoint
CREATE INDEX "projects_organization_id_idx" ON "projects" USING btree ("organization_id");--> statement-breakpoint
CREATE UNIQUE INDEX "signing_keys_project_usage_scheme_key_idx" ON "signing_keys" USING btree ("project_id","usage","scheme","key_id");--> statement-breakpoint
CREATE INDEX "signing_keys_project_state_idx" ON "signing_keys" USING btree ("project_id","usage","state");--> statement-breakpoint
CREATE UNIQUE INDEX "channel_repo_memberships_active_idx" ON "channel_repo_memberships" USING btree ("channel_id","format","repo_package_id") WHERE "channel_repo_memberships"."removed_at"
    IS NULL;--> statement-breakpoint
CREATE INDEX "channel_repo_memberships_channel_idx" ON "channel_repo_memberships" USING btree ("channel_id","format");--> statement-breakpoint
CREATE INDEX "channel_repo_memberships_package_idx" ON "channel_repo_memberships" USING btree ("repo_package_id");--> statement-breakpoint
CREATE INDEX "channel_repo_pointers_publication_idx" ON "channel_repo_pointers" USING btree ("publication_id");--> statement-breakpoint
CREATE UNIQUE INDEX "project_repo_configs_project_format_idx" ON "project_repo_configs" USING btree ("project_id","format");--> statement-breakpoint
CREATE UNIQUE INDEX "repo_packages_release_target_idx" ON "repo_packages" USING btree ("release_id","target_id");--> statement-breakpoint
CREATE UNIQUE INDEX "repo_packages_verified_nevra_idx" ON "repo_packages" USING btree ("project_id","format","package_name","package_version","repo_arch") WHERE "repo_packages"."state"
    IN ('verified', 'retired');--> statement-breakpoint
CREATE INDEX "repo_packages_project_state_idx" ON "repo_packages" USING btree ("project_id","format","state");--> statement-breakpoint
CREATE INDEX "repo_packages_delete_after_idx" ON "repo_packages" USING btree ("state","delete_after_at") WHERE "repo_packages"."delete_after_at"
    IS NOT NULL;--> statement-breakpoint
CREATE INDEX "repo_publication_files_sha_idx" ON "repo_publication_files" USING btree ("publication_id","sha256");--> statement-breakpoint
CREATE UNIQUE INDEX "repo_publications_sequence_idx" ON "repo_publications" USING btree ("channel_id","format", COALESCE (
    "repo_arch",
    '__all__'
    ),"publication_sequence");--> statement-breakpoint
CREATE INDEX "repo_publications_project_state_idx" ON "repo_publications" USING btree ("project_id","format","state");--> statement-breakpoint
CREATE INDEX "repo_publications_valid_until_idx" ON "repo_publications" USING btree ("state","valid_until") WHERE "repo_publications"."valid_until"
    IS NOT NULL;--> statement-breakpoint
CREATE INDEX "repo_publications_delete_after_idx" ON "repo_publications" USING btree ("state","delete_after_at") WHERE "repo_publications"."delete_after_at"
    IS NOT NULL;--> statement-breakpoint
CREATE INDEX "channel_sparkle_pointers_publication_idx" ON "channel_sparkle_pointers" USING btree ("publication_id");--> statement-breakpoint
CREATE INDEX "sparkle_artifact_metadata_project_idx" ON "sparkle_artifact_metadata" USING btree ("project_id");--> statement-breakpoint
CREATE UNIQUE INDEX "sparkle_publications_sequence_idx" ON "sparkle_publications" USING btree ("channel_id","target_id","publication_sequence");--> statement-breakpoint
CREATE INDEX "sparkle_publications_sha_idx" ON "sparkle_publications" USING btree ("sha256");--> statement-breakpoint
CREATE INDEX "sparkle_publications_project_state_idx" ON "sparkle_publications" USING btree ("project_id","state");--> statement-breakpoint
CREATE INDEX "sparkle_publications_expires_idx" ON "sparkle_publications" USING btree ("state","expires_at");--> statement-breakpoint
CREATE UNIQUE INDEX "sparkle_signatures_publication_scheme_key_idx" ON "sparkle_signatures" USING btree ("publication_id","scheme","key_id");--> statement-breakpoint
CREATE INDEX "automation_pending_objects_check_idx" ON "automation_pending_objects" USING btree ("check_at");--> statement-breakpoint
CREATE INDEX "automation_pending_objects_project_key_idx" ON "automation_pending_objects" USING btree ("project_id","object_key");--> statement-breakpoint
CREATE INDEX "object_mirror_states_state_idx" ON "object_mirror_states" USING btree ("state","next_retry_at");--> statement-breakpoint
CREATE INDEX "object_mirror_states_project_idx" ON "object_mirror_states" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX "object_mirror_states_project_key_idx" ON "object_mirror_states" USING btree ("project_id","object_key");--> statement-breakpoint
CREATE INDEX "object_mirror_states_mirror_idx" ON "object_mirror_states" USING btree ("mirror_id");--> statement-breakpoint
CREATE INDEX "object_mirror_states_job_idx" ON "object_mirror_states" USING btree ("job_id");--> statement-breakpoint
CREATE UNIQUE INDEX "storage_mirrors_project_name_idx" ON "storage_mirrors" USING btree ("project_id","name");--> statement-breakpoint
CREATE INDEX "storage_mirrors_project_idx" ON "storage_mirrors" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX "storage_mirrors_group_idx" ON "storage_mirrors" USING btree ("project_id","group_name");--> statement-breakpoint
CREATE UNIQUE INDEX "automation_files_target" ON "automation_files" USING btree ("plan_id","target_id");--> statement-breakpoint
CREATE INDEX "automation_history_plan_idx" ON "automation_history" USING btree ("plan_id","recorded_at");--> statement-breakpoint
CREATE UNIQUE INDEX "automation_open_plan" ON "automation_plans" USING btree ("channel_id") WHERE "automation_plans"."state"
    not in ('published','failed','cancelled');--> statement-breakpoint
CREATE UNIQUE INDEX "automation_scheduled_commit" ON "automation_plans" USING btree ("channel_id","scheduled_commit");--> statement-breakpoint
CREATE INDEX "automation_plans_tick" ON "automation_plans" USING btree ("next_tick","state");--> statement-breakpoint
CREATE INDEX "automation_follow_up_tick" ON "automation_plans" USING btree ("follow_up_at") WHERE "automation_plans"."follow_up_at" is not null;--> statement-breakpoint
CREATE INDEX "automation_plans_index" ON "automation_plans" USING btree ("index_sha");--> statement-breakpoint
CREATE INDEX "release_drafts_project" ON "release_drafts" USING btree ("project_id","updated_at");
--> statement-breakpoint
CREATE FUNCTION record_automation_history() RETURNS trigger
    LANGUAGE plpgsql AS $$
BEGIN
    IF
TG_OP = 'INSERT' OR
        (OLD.state,OLD.run_id,OLD.head,OLD.signatures,OLD.error,OLD.build_number) IS DISTINCT FROM
        (NEW.state,NEW.run_id,NEW.head,NEW.signatures,NEW.error,NEW.build_number) THEN
        INSERT INTO automation_history(plan_id,state,build_number,run_id,head,signatures,error)
        VALUES(NEW.id,NEW.state,NEW.build_number,NEW.run_id,NEW.head,NEW.signatures,NEW.error);
END IF;
RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER automation_history_after_change
    AFTER INSERT OR
UPDATE ON automation_plans
    FOR EACH ROW EXECUTE FUNCTION record_automation_history();
