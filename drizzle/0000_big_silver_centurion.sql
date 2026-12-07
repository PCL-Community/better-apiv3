CREATE TYPE "public"."announcement_state" AS ENUM('draft', 'published', 'archived');--> statement-breakpoint
CREATE TYPE "public"."job_kind" AS ENUM('verify_artifact', 'verify_delta', 'mirror_object', 'cleanup_upload_sessions', 'prepare_manifest');--> statement-breakpoint
CREATE TYPE "public"."job_state" AS ENUM('queued', 'running', 'succeeded', 'failed', 'cancelled');--> statement-breakpoint
CREATE TYPE "public"."artifact_format" AS ENUM('single_file', 'zip', 'tar_gz');--> statement-breakpoint
CREATE TYPE "public"."artifact_state" AS ENUM('pending_upload', 'verifying', 'verified', 'rejected', 'skipped');--> statement-breakpoint
CREATE TYPE "public"."release_state" AS ENUM('draft', 'processing', 'ready', 'failed');--> statement-breakpoint
CREATE TYPE "public"."access_rule_kind" AS ENUM('github_user', 'github_org', 'github_team');--> statement-breakpoint
CREATE TYPE "public"."org_role" AS ENUM('viewer', 'editor', 'maintainer', 'owner');--> statement-breakpoint
CREATE TYPE "public"."arch" AS ENUM('x64', 'arm64', 'universal');--> statement-breakpoint
CREATE TYPE "public"."delivery" AS ENUM('direct', 'package_repo');--> statement-breakpoint
CREATE TYPE "public"."platform" AS ENUM('windows', 'linux', 'macos');--> statement-breakpoint
CREATE TYPE "public"."signature_scheme" AS ENUM('ml-dsa-87', 'rsa-4096');--> statement-breakpoint
CREATE TYPE "public"."deployment_kind" AS ENUM('release', 'pause');--> statement-breakpoint
CREATE TYPE "public"."preparation_kind" AS ENUM('release', 'pause');--> statement-breakpoint
CREATE TYPE "public"."preparation_state" AS ENUM('processing', 'awaiting_signature', 'ready', 'failed', 'stale', 'deployed');--> statement-breakpoint
CREATE TYPE "public"."publication_kind" AS ENUM('release', 'pause', 'renewal');--> statement-breakpoint
CREATE TYPE "public"."publication_source" AS ENUM('prepared', 'pause', 'renewal');--> statement-breakpoint
CREATE TYPE "public"."publication_state" AS ENUM('draft', 'awaiting_signature', 'verified', 'rejected', 'superseded');--> statement-breakpoint
CREATE TYPE "public"."signing_key_state" AS ENUM('active', 'retired', 'revoked');--> statement-breakpoint
CREATE TYPE "public"."mirror_kind" AS ENUM('ftp', 'http');--> statement-breakpoint
CREATE TYPE "public"."object_mirror_state" AS ENUM('pending', 'syncing', 'ready', 'failed');--> statement-breakpoint
CREATE TYPE "public"."upload_purpose" AS ENUM('artifact', 'patch');--> statement-breakpoint
CREATE TYPE "public"."upload_session_state" AS ENUM('created', 'uploading', 'completing', 'completed', 'aborted', 'expired', 'failed');--> statement-breakpoint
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
CREATE TABLE "idempotency_records"
(
    "id"              uuid PRIMARY KEY         DEFAULT gen_random_uuid() NOT NULL,
    "organization_id" uuid                                               NOT NULL,
    "actor_user_id"   text                                               NOT NULL,
    "method"          text                                               NOT NULL,
    "path"            text                                               NOT NULL,
    "key"             text                                               NOT NULL,
    "request_hash"    text                                               NOT NULL,
    "status"          text                     DEFAULT 'processing'      NOT NULL,
    "resource_type"   text,
    "resource_id"     text,
    "response_status" integer,
    "response_body"   jsonb,
    "created_at"      timestamp with time zone DEFAULT now()             NOT NULL,
    "expires_at"      timestamp with time zone                           NOT NULL,
    CONSTRAINT "idempotency_records_status" CHECK ("idempotency_records"."status" IN
                                                   ('processing', 'completed')),
    CONSTRAINT "idempotency_records_request_hash_format" CHECK ("idempotency_records"."request_hash" ~ '^[0-9a-f]{64}$'
)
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
    CONSTRAINT "job_attempts_attempt_positive" CHECK ("job_attempts"."attempt" > 0)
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
    CONSTRAINT "job_dispatches_generation_positive" CHECK ("job_dispatches"."dispatch_generation" > 0)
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
    CONSTRAINT "jobs_attempt_nonnegative" CHECK ("jobs"."attempt" >= 0),
    CONSTRAINT "jobs_max_attempts_positive" CHECK ("jobs"."max_attempts" > 0),
    CONSTRAINT "jobs_progress_range" CHECK ("jobs"."progress" IS NULL OR
                                            ("jobs"."progress" >= 0 AND "jobs"."progress" <= 100)),
    CONSTRAINT "jobs_revision_positive" CHECK ("jobs"."revision" > 0)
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
    "staging_key"     text,
    "object_key"      text,
    "declared_sha256" text                                               NOT NULL,
    "verified_sha256" text,
    "declared_size"   bigint                                             NOT NULL,
    "verified_size"   bigint,
    "format"          "artifact_format"                                  NOT NULL,
    "state"           "artifact_state"         DEFAULT 'pending_upload'  NOT NULL,
    "error_code"      text,
    "created_by"      text,
    "verified_at"     timestamp with time zone,
    "created_at"      timestamp with time zone DEFAULT now()             NOT NULL,
    "updated_at"      timestamp with time zone DEFAULT now()             NOT NULL,
    CONSTRAINT "artifacts_declared_sha256_format" CHECK ("artifacts"."declared_sha256" ~ '^[0-9a-f]{64}$'
) ,
	CONSTRAINT "artifacts_verified_sha256_format" CHECK ("artifacts"."verified_sha256" IS NULL OR "artifacts"."verified_sha256" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "artifacts_declared_size_range" CHECK ("artifacts"."declared_size" > 0 AND "artifacts"."declared_size" <= 2147483648),
	CONSTRAINT "artifacts_verified_size_range" CHECK ("artifacts"."verified_size" IS NULL OR ("artifacts"."verified_size" > 0 AND "artifacts"."verified_size" <= 2147483648))
);
--> statement-breakpoint
CREATE TABLE "delta_patches"
(
    "id"                 uuid PRIMARY KEY         DEFAULT gen_random_uuid() NOT NULL,
    "organization_id"    uuid                                               NOT NULL,
    "project_id"         uuid                                               NOT NULL,
    "base_artifact_id"   uuid                                               NOT NULL,
    "target_artifact_id" uuid                                               NOT NULL,
    "algorithm"          text                     DEFAULT 'bsdiff'          NOT NULL,
    "format_version"     text                     DEFAULT 'BSDIFF40'        NOT NULL,
    "file_name"          text                                               NOT NULL,
    "staging_key"        text,
    "object_key"         text,
    "declared_sha256"    text                                               NOT NULL,
    "verified_sha256"    text,
    "size"               bigint                                             NOT NULL,
    "source"             text                     DEFAULT 'upload'          NOT NULL,
    "state"              "artifact_state"         DEFAULT 'pending_upload'  NOT NULL,
    "error_code"         text,
    "created_by"         text,
    "verified_at"        timestamp with time zone,
    "created_at"         timestamp with time zone DEFAULT now()             NOT NULL,
    "updated_at"         timestamp with time zone DEFAULT now()             NOT NULL,
    CONSTRAINT "delta_patches_algorithm" CHECK ("delta_patches"."algorithm" = 'bsdiff'),
    CONSTRAINT "delta_patches_format" CHECK ("delta_patches"."format_version" = 'BSDIFF40'),
    CONSTRAINT "delta_patches_file_name_format" CHECK ("delta_patches"."file_name" ~ '^[0-9a-f]{64}_[0-9a-f]{64}\.patch$'
) ,
	CONSTRAINT "delta_patches_declared_sha256_format" CHECK ("delta_patches"."declared_sha256" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "delta_patches_verified_sha256_format" CHECK ("delta_patches"."verified_sha256" IS NULL OR "delta_patches"."verified_sha256" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "delta_patches_size_range" CHECK (("delta_patches"."size" > 0 AND "delta_patches"."size" <= 268435456) OR ("delta_patches"."state" IN ('skipped', 'rejected') AND "delta_patches"."size" = 0))
);
--> statement-breakpoint
CREATE TABLE "releases"
(
    "id"              uuid PRIMARY KEY         DEFAULT gen_random_uuid() NOT NULL,
    "organization_id" uuid                                               NOT NULL,
    "project_id"      uuid                                               NOT NULL,
    "version"         text                                               NOT NULL,
    "version_code"    integer                                            NOT NULL,
    "notes"           text                     DEFAULT ''                NOT NULL,
    "state"           "release_state"          DEFAULT 'draft'           NOT NULL,
    "row_version"     integer                  DEFAULT 1                 NOT NULL,
    "created_by"      text,
    "created_at"      timestamp with time zone DEFAULT now()             NOT NULL,
    "updated_at"      timestamp with time zone DEFAULT now()             NOT NULL,
    CONSTRAINT "releases_version_format" CHECK ("releases"."version" ~ '^[0-9A-Za-z][0-9A-Za-z._+-]{0,63}$'
) ,
	CONSTRAINT "releases_version_code_range" CHECK ("releases"."version_code" > 0 AND "releases"."version_code" <= 2147483647),
	CONSTRAINT "releases_row_version_positive" CHECK ("releases"."row_version" > 0)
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
CREATE TABLE "channel_signature_requirements"
(
    "channel_id"    uuid                                   NOT NULL,
    "scheme"        "signature_scheme"                     NOT NULL,
    "required"      boolean                  DEFAULT true  NOT NULL,
    "min_key_count" integer                  DEFAULT 1     NOT NULL,
    "created_at"    timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT "channel_signature_requirements_channel_id_scheme_pk" PRIMARY KEY ("channel_id", "scheme"),
    CONSTRAINT "channel_signature_requirements_min_keys" CHECK ("channel_signature_requirements"."min_key_count"
        > 0)
);
--> statement-breakpoint
CREATE TABLE "channels"
(
    "id"                    uuid PRIMARY KEY         DEFAULT gen_random_uuid() NOT NULL,
    "organization_id"       uuid                                               NOT NULL,
    "project_id"            uuid                                               NOT NULL,
    "slug"                  text                                               NOT NULL,
    "name"                  text                                               NOT NULL,
    "current_deployment_id" uuid,
    "revision"              integer                  DEFAULT 0                 NOT NULL,
    "signature_policy"      text                     DEFAULT 'manifest'        NOT NULL,
    "created_at"            timestamp with time zone DEFAULT now()             NOT NULL,
    "updated_at"            timestamp with time zone DEFAULT now()             NOT NULL,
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
    "patch_supported" boolean                  DEFAULT true              NOT NULL,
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
CREATE TABLE "channel_manifest_pointers"
(
    "channel_id"     uuid                                   NOT NULL,
    "target_id"      uuid                                   NOT NULL,
    "publication_id" uuid                                   NOT NULL,
    "updated_at"     timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT "channel_manifest_pointers_channel_id_target_id_pk" PRIMARY KEY ("channel_id", "target_id")
);
--> statement-breakpoint
CREATE TABLE "deployments"
(
    "id"              uuid PRIMARY KEY                           NOT NULL,
    "organization_id" uuid                                       NOT NULL,
    "project_id"      uuid                                       NOT NULL,
    "channel_id"      uuid                                       NOT NULL,
    "release_id"      uuid,
    "preparation_id"  uuid                                       NOT NULL,
    "kind"            "deployment_kind"        DEFAULT 'release' NOT NULL,
    "sequence"        integer                                    NOT NULL,
    "created_by"      text,
    "created_at"      timestamp with time zone DEFAULT now()     NOT NULL,
    CONSTRAINT "deployments_sequence_positive" CHECK ("deployments"."sequence"
        > 0),
    CONSTRAINT "deployments_release_shape" CHECK (("deployments"."kind" = 'pause' AND
                                                   "deployments"."release_id" IS NULL)
        OR (
                                                      "deployments"."kind"
                                                          =
                                                      'release'
                                                          AND
                                                      "deployments"."release_id" IS NOT NULL
                                                      ))
);
--> statement-breakpoint
CREATE TABLE "manifest_publications"
(
    "id"                        uuid PRIMARY KEY         DEFAULT gen_random_uuid()    NOT NULL,
    "organization_id"           uuid                                                  NOT NULL,
    "project_id"                uuid                                                  NOT NULL,
    "channel_id"                uuid                                                  NOT NULL,
    "target_id"                 uuid                                                  NOT NULL,
    "release_id"                uuid,
    "preparation_id"            uuid                                                  NOT NULL,
    "deployment_id"             uuid,
    "kind"                      "publication_kind"       DEFAULT 'release'            NOT NULL,
    "schema_version"            integer                  DEFAULT 1                    NOT NULL,
    "publication_sequence"      integer                                               NOT NULL,
    "object_key"                text                                                  NOT NULL,
    "sha256"                    text                                                  NOT NULL,
    "signature_policy_snapshot" jsonb                                                 NOT NULL,
    "expires_at"                timestamp with time zone                              NOT NULL,
    "state"                     "publication_state"      DEFAULT 'awaiting_signature' NOT NULL,
    "source"                    "publication_source"     DEFAULT 'prepared'           NOT NULL,
    "renewed_from_id"           uuid,
    "created_by"                text,
    "created_at"                timestamp with time zone DEFAULT now()                NOT NULL,
    "verified_at"               timestamp with time zone,
    "published_at"              timestamp with time zone,
    CONSTRAINT "manifest_publications_sequence_positive" CHECK ("manifest_publications"."publication_sequence"
        > 0),
    CONSTRAINT "manifest_publications_schema_version" CHECK ("manifest_publications"."schema_version"
        = 1),
    CONSTRAINT "manifest_publications_sha256" CHECK ("manifest_publications"."sha256"
        ~ '^[0-9a-f]{64}$'
)
    );
--> statement-breakpoint
CREATE TABLE "object_signatures"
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
    CONSTRAINT "object_signatures_scheme" CHECK ("object_signatures"."scheme"
        IN ('ml-dsa-87', 'rsa-4096')),
    CONSTRAINT "object_signatures_key_id_format" CHECK ("object_signatures"."key_id"
        ~ '^[0-9a-f]{64}$'
)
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
CREATE TABLE "release_preparations"
(
    "id"                     uuid PRIMARY KEY         DEFAULT gen_random_uuid() NOT NULL,
    "organization_id"        uuid                                               NOT NULL,
    "project_id"             uuid                                               NOT NULL,
    "release_id"             uuid,
    "channel_id"             uuid                                               NOT NULL,
    "kind"                   "preparation_kind"       DEFAULT 'release'         NOT NULL,
    "deployment_id"          uuid                                               NOT NULL,
    "deployment_sequence"    integer                                            NOT NULL,
    "channel_revision"       integer                                            NOT NULL,
    "pause_of_deployment_id" uuid,
    "state"                  "preparation_state"      DEFAULT 'processing'      NOT NULL,
    "target_count"           integer                  DEFAULT 0                 NOT NULL,
    "ready_count"            integer                  DEFAULT 0                 NOT NULL,
    "error_code"             text,
    "error_message"          text,
    "created_by"             text,
    "created_at"             timestamp with time zone DEFAULT now()             NOT NULL,
    "updated_at"             timestamp with time zone DEFAULT now()             NOT NULL,
    CONSTRAINT "release_preparations_sequence_positive" CHECK ("release_preparations"."deployment_sequence"
        > 0),
    CONSTRAINT "release_preparations_channel_revision_nonnegative" CHECK ("release_preparations"."channel_revision"
        >= 0),
    CONSTRAINT "release_preparations_target_count_nonnegative" CHECK ("release_preparations"."target_count"
        >= 0),
    CONSTRAINT "release_preparations_ready_count_nonnegative" CHECK ("release_preparations"."ready_count"
        >= 0)
);
--> statement-breakpoint
CREATE TABLE "signing_keys"
(
    "id"              uuid PRIMARY KEY         DEFAULT gen_random_uuid() NOT NULL,
    "organization_id" uuid                                               NOT NULL,
    "project_id"      uuid                                               NOT NULL,
    "scheme"          text                                               NOT NULL,
    "key_id"          text                                               NOT NULL,
    "public_key_der"  text                                               NOT NULL,
    "fingerprint"     text                                               NOT NULL,
    "state"           "signing_key_state"      DEFAULT 'active'          NOT NULL,
    "valid_from"      timestamp with time zone DEFAULT now()             NOT NULL,
    "valid_to"        timestamp with time zone,
    "revoked_at"      timestamp with time zone,
    "created_by"      text,
    "created_at"      timestamp with time zone DEFAULT now()             NOT NULL,
    "updated_at"      timestamp with time zone DEFAULT now()             NOT NULL,
    CONSTRAINT "signing_keys_scheme" CHECK ("signing_keys"."scheme"
        IN ('ml-dsa-87', 'rsa-4096')),
    CONSTRAINT "signing_keys_key_id_format" CHECK ("signing_keys"."key_id"
        ~ '^[0-9a-f]{64}$'
) ,
	CONSTRAINT "signing_keys_fingerprint_format" CHECK ("signing_keys"."fingerprint"
    ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "signing_keys_state" CHECK ("signing_keys"."state"
            IN ('active', 'retired', 'revoked'))
);
--> statement-breakpoint
CREATE TABLE "withdrawals"
(
    "id"                        uuid PRIMARY KEY         DEFAULT gen_random_uuid() NOT NULL,
    "organization_id"           uuid                                               NOT NULL,
    "project_id"                uuid                                               NOT NULL,
    "channel_id"                uuid                                               NOT NULL,
    "deployment_id"             uuid                                               NOT NULL,
    "replacement_deployment_id" uuid,
    "pause_preparation_id"      uuid,
    "reason"                    text                                               NOT NULL,
    "created_by"                text,
    "created_at"                timestamp with time zone DEFAULT now()             NOT NULL,
    CONSTRAINT "withdrawals_target" CHECK ("withdrawals"."replacement_deployment_id" IS NOT NULL OR
                                           "withdrawals"."pause_preparation_id" IS NOT NULL)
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
    "next_retry_at"   timestamp with time zone,
    "updated_at"      timestamp with time zone DEFAULT now()     NOT NULL,
    CONSTRAINT "object_mirror_states_object_key_mirror_id_pk" PRIMARY KEY ("object_key", "mirror_id"),
    CONSTRAINT "object_mirror_states_sha256_format" CHECK ("object_mirror_states"."object_sha256" ~ '^[0-9a-f]{64}$'
) ,
	CONSTRAINT "object_mirror_states_size_positive" CHECK ("object_mirror_states"."object_size" > 0),
	CONSTRAINT "object_mirror_states_attempts_nonnegative" CHECK ("object_mirror_states"."attempts" >= 0)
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
CREATE TABLE "upload_sessions"
(
    "id"                  uuid PRIMARY KEY         DEFAULT gen_random_uuid()          NOT NULL,
    "organization_id"     uuid                                                        NOT NULL,
    "project_id"          uuid                                                        NOT NULL,
    "purpose"             "upload_purpose"                                            NOT NULL,
    "artifact_id"         uuid,
    "patch_id"            uuid,
    "file_name"           text                                                        NOT NULL,
    "content_type"        text                     DEFAULT 'application/octet-stream' NOT NULL,
    "declared_size"       bigint                                                      NOT NULL,
    "declared_sha256"     text                                                        NOT NULL,
    "staging_bucket"      text                                                        NOT NULL,
    "staging_key"         text                                                        NOT NULL,
    "multipart_upload_id" text,
    "part_size"           integer                                                     NOT NULL,
    "part_count"          integer                                                     NOT NULL,
    "state"               "upload_session_state"   DEFAULT 'created'                  NOT NULL,
    "expires_at"          timestamp with time zone                                    NOT NULL,
    "completed_at"        timestamp with time zone,
    "aborted_at"          timestamp with time zone,
    "error_code"          text,
    "created_by"          text,
    "created_at"          timestamp with time zone DEFAULT now()                      NOT NULL,
    "updated_at"          timestamp with time zone DEFAULT now()                      NOT NULL,
    CONSTRAINT "upload_sessions_one_target" CHECK (num_nonnulls("upload_sessions"."artifact_id",
                                                                "upload_sessions"."patch_id") = 1),
    CONSTRAINT "upload_sessions_purpose_matches_target" CHECK ((
                                                                   "upload_sessions"."purpose" =
                                                                   'artifact' AND
                                                                   "upload_sessions"."artifact_id" IS NOT NULL
                                                                   ) OR (
                                                                   "upload_sessions"."purpose" =
                                                                   'patch' AND
                                                                   "upload_sessions"."patch_id" IS NOT NULL
                                                                   )),
    CONSTRAINT "upload_sessions_declared_sha256_format" CHECK ("upload_sessions"."declared_sha256" ~ '^[0-9a-f]{64}$'
) ,
	CONSTRAINT "upload_sessions_size_range" CHECK ("upload_sessions"."declared_size" > 0 AND "upload_sessions"."declared_size" <= 2147483648),
	CONSTRAINT "upload_sessions_part_range" CHECK ("upload_sessions"."part_size" >= 5242880 AND "upload_sessions"."part_count" > 0 AND "upload_sessions"."part_count" <= 64)
);
--> statement-breakpoint
ALTER TABLE "announcement_translations"
    ADD CONSTRAINT "announcement_translations_announcement_id_announcements_id_fk" FOREIGN KEY ("announcement_id") REFERENCES "public"."announcements" ("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "announcement_translations"
    ADD CONSTRAINT "announcement_translations_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user" ("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "announcements"
    ADD CONSTRAINT "announcements_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user" ("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "announcements"
    ADD CONSTRAINT "announcements_project_fk" FOREIGN KEY ("organization_id", "project_id") REFERENCES "public"."projects" ("organization_id", "id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "idempotency_records"
    ADD CONSTRAINT "idempotency_records_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations" ("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "idempotency_records"
    ADD CONSTRAINT "idempotency_records_actor_user_id_user_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."user" ("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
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
    ADD CONSTRAINT "artifacts_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user" ("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "artifacts"
    ADD CONSTRAINT "artifacts_project_fk" FOREIGN KEY ("organization_id", "project_id") REFERENCES "public"."projects" ("organization_id", "id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "delta_patches"
    ADD CONSTRAINT "delta_patches_base_artifact_id_artifacts_id_fk" FOREIGN KEY ("base_artifact_id") REFERENCES "public"."artifacts" ("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "delta_patches"
    ADD CONSTRAINT "delta_patches_target_artifact_id_artifacts_id_fk" FOREIGN KEY ("target_artifact_id") REFERENCES "public"."artifacts" ("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "delta_patches"
    ADD CONSTRAINT "delta_patches_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user" ("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "delta_patches"
    ADD CONSTRAINT "delta_patches_project_fk" FOREIGN KEY ("organization_id", "project_id") REFERENCES "public"."projects" ("organization_id", "id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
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
ALTER TABLE "channel_signature_requirements"
    ADD CONSTRAINT "channel_signature_requirements_channel_id_channels_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channels" ("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channels"
    ADD CONSTRAINT "channels_current_deployment_id_deployments_id_fk" FOREIGN KEY ("current_deployment_id") REFERENCES "public"."deployments" ("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channels"
    ADD CONSTRAINT "channels_project_fk" FOREIGN KEY ("organization_id", "project_id") REFERENCES "public"."projects" ("organization_id", "id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_targets"
    ADD CONSTRAINT "project_targets_project_fk" FOREIGN KEY ("organization_id", "project_id") REFERENCES "public"."projects" ("organization_id", "id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "projects"
    ADD CONSTRAINT "projects_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations" ("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_manifest_pointers"
    ADD CONSTRAINT "channel_manifest_pointers_channel_id_channels_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channels" ("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_manifest_pointers"
    ADD CONSTRAINT "channel_manifest_pointers_target_id_project_targets_id_fk" FOREIGN KEY ("target_id") REFERENCES "public"."project_targets" ("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_manifest_pointers"
    ADD CONSTRAINT "channel_manifest_pointers_publication_id_manifest_publications_id_fk" FOREIGN KEY ("publication_id") REFERENCES "public"."manifest_publications" ("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deployments"
    ADD CONSTRAINT "deployments_channel_id_channels_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channels" ("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deployments"
    ADD CONSTRAINT "deployments_release_id_releases_id_fk" FOREIGN KEY ("release_id") REFERENCES "public"."releases" ("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deployments"
    ADD CONSTRAINT "deployments_preparation_id_release_preparations_id_fk" FOREIGN KEY ("preparation_id") REFERENCES "public"."release_preparations" ("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deployments"
    ADD CONSTRAINT "deployments_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user" ("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deployments"
    ADD CONSTRAINT "deployments_project_fk" FOREIGN KEY ("organization_id", "project_id") REFERENCES "public"."projects" ("organization_id", "id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deployments"
    ADD CONSTRAINT "deployments_channel_fk" FOREIGN KEY ("organization_id", "channel_id") REFERENCES "public"."channels" ("organization_id", "id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "manifest_publications"
    ADD CONSTRAINT "manifest_publications_channel_id_channels_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channels" ("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "manifest_publications"
    ADD CONSTRAINT "manifest_publications_target_id_project_targets_id_fk" FOREIGN KEY ("target_id") REFERENCES "public"."project_targets" ("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "manifest_publications"
    ADD CONSTRAINT "manifest_publications_release_id_releases_id_fk" FOREIGN KEY ("release_id") REFERENCES "public"."releases" ("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "manifest_publications"
    ADD CONSTRAINT "manifest_publications_preparation_id_release_preparations_id_fk" FOREIGN KEY ("preparation_id") REFERENCES "public"."release_preparations" ("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "manifest_publications"
    ADD CONSTRAINT "manifest_publications_deployment_id_deployments_id_fk" FOREIGN KEY ("deployment_id") REFERENCES "public"."deployments" ("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "manifest_publications"
    ADD CONSTRAINT "manifest_publications_renewed_from_id_manifest_publications_id_fk" FOREIGN KEY ("renewed_from_id") REFERENCES "public"."manifest_publications" ("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "manifest_publications"
    ADD CONSTRAINT "manifest_publications_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user" ("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "manifest_publications"
    ADD CONSTRAINT "manifest_publications_project_fk" FOREIGN KEY ("organization_id", "project_id") REFERENCES "public"."projects" ("organization_id", "id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "manifest_publications"
    ADD CONSTRAINT "manifest_publications_channel_fk" FOREIGN KEY ("organization_id", "channel_id") REFERENCES "public"."channels" ("organization_id", "id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "object_signatures"
    ADD CONSTRAINT "object_signatures_publication_id_manifest_publications_id_fk" FOREIGN KEY ("publication_id") REFERENCES "public"."manifest_publications" ("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "object_signatures"
    ADD CONSTRAINT "object_signatures_project_fk" FOREIGN KEY ("organization_id", "project_id") REFERENCES "public"."projects" ("organization_id", "id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "release_notes"
    ADD CONSTRAINT "release_notes_release_id_releases_id_fk" FOREIGN KEY ("release_id") REFERENCES "public"."releases" ("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "release_notes"
    ADD CONSTRAINT "release_notes_updated_by_user_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."user" ("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "release_preparations"
    ADD CONSTRAINT "release_preparations_release_id_releases_id_fk" FOREIGN KEY ("release_id") REFERENCES "public"."releases" ("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "release_preparations"
    ADD CONSTRAINT "release_preparations_channel_id_channels_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channels" ("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "release_preparations"
    ADD CONSTRAINT "release_preparations_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user" ("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "release_preparations"
    ADD CONSTRAINT "release_preparations_project_fk" FOREIGN KEY ("organization_id", "project_id") REFERENCES "public"."projects" ("organization_id", "id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "release_preparations"
    ADD CONSTRAINT "release_preparations_channel_fk" FOREIGN KEY ("organization_id", "channel_id") REFERENCES "public"."channels" ("organization_id", "id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "signing_keys"
    ADD CONSTRAINT "signing_keys_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user" ("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "signing_keys"
    ADD CONSTRAINT "signing_keys_project_fk" FOREIGN KEY ("organization_id", "project_id") REFERENCES "public"."projects" ("organization_id", "id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "withdrawals"
    ADD CONSTRAINT "withdrawals_channel_id_channels_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channels" ("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "withdrawals"
    ADD CONSTRAINT "withdrawals_deployment_id_deployments_id_fk" FOREIGN KEY ("deployment_id") REFERENCES "public"."deployments" ("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "withdrawals"
    ADD CONSTRAINT "withdrawals_replacement_deployment_id_deployments_id_fk" FOREIGN KEY ("replacement_deployment_id") REFERENCES "public"."deployments" ("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "withdrawals"
    ADD CONSTRAINT "withdrawals_pause_preparation_id_release_preparations_id_fk" FOREIGN KEY ("pause_preparation_id") REFERENCES "public"."release_preparations" ("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "withdrawals"
    ADD CONSTRAINT "withdrawals_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user" ("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "withdrawals"
    ADD CONSTRAINT "withdrawals_project_fk" FOREIGN KEY ("organization_id", "project_id") REFERENCES "public"."projects" ("organization_id", "id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "withdrawals"
    ADD CONSTRAINT "withdrawals_channel_fk" FOREIGN KEY ("organization_id", "channel_id") REFERENCES "public"."channels" ("organization_id", "id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "object_mirror_states"
    ADD CONSTRAINT "object_mirror_states_mirror_id_storage_mirrors_id_fk" FOREIGN KEY ("mirror_id") REFERENCES "public"."storage_mirrors" ("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "storage_mirrors"
    ADD CONSTRAINT "storage_mirrors_project_fk" FOREIGN KEY ("organization_id", "project_id") REFERENCES "public"."projects" ("organization_id", "id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "upload_sessions"
    ADD CONSTRAINT "upload_sessions_artifact_id_artifacts_id_fk" FOREIGN KEY ("artifact_id") REFERENCES "public"."artifacts" ("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "upload_sessions"
    ADD CONSTRAINT "upload_sessions_patch_id_delta_patches_id_fk" FOREIGN KEY ("patch_id") REFERENCES "public"."delta_patches" ("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "upload_sessions"
    ADD CONSTRAINT "upload_sessions_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user" ("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "upload_sessions"
    ADD CONSTRAINT "upload_sessions_project_fk" FOREIGN KEY ("organization_id", "project_id") REFERENCES "public"."projects" ("organization_id", "id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "announcement_translations_locale_idx" ON "announcement_translations" USING btree ("locale");--> statement-breakpoint
CREATE INDEX "announcements_project_state_idx" ON "announcements" USING btree ("project_id","state","published_at");--> statement-breakpoint
CREATE UNIQUE INDEX "idempotency_records_scope_key_idx" ON "idempotency_records" USING btree ("organization_id","actor_user_id","method","path","key");--> statement-breakpoint
CREATE INDEX "idempotency_records_expires_idx" ON "idempotency_records" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "job_attempts_generation_idx" ON "job_attempts" USING btree ("job_id","dispatch_generation");--> statement-breakpoint
CREATE INDEX "job_dispatches_due_idx" ON "job_dispatches" USING btree ("next_dispatch_at");--> statement-breakpoint
CREATE INDEX "job_dispatches_pending_idx" ON "job_dispatches" USING btree ("next_dispatch_at","job_id") WHERE "job_dispatches"."dispatched_at" IS NULL;--> statement-breakpoint
CREATE INDEX "job_dispatches_job_dispatched_idx" ON "job_dispatches" USING btree ("job_id","dispatched_at");--> statement-breakpoint
CREATE INDEX "jobs_project_created_idx" ON "jobs" USING btree ("project_id","created_at","id");--> statement-breakpoint
CREATE INDEX "jobs_state_idx" ON "jobs" USING btree ("state");--> statement-breakpoint
CREATE INDEX "jobs_lease_idx" ON "jobs" USING btree ("state","lease_expires_at");--> statement-breakpoint
CREATE UNIQUE INDEX "artifacts_release_target_idx" ON "artifacts" USING btree ("release_id","target_id");--> statement-breakpoint
CREATE INDEX "artifacts_project_state_idx" ON "artifacts" USING btree ("project_id","state");--> statement-breakpoint
CREATE UNIQUE INDEX "delta_patches_pair_idx" ON "delta_patches" USING btree ("base_artifact_id","target_artifact_id","algorithm","format_version");--> statement-breakpoint
CREATE INDEX "delta_patches_project_state_idx" ON "delta_patches" USING btree ("project_id","state");--> statement-breakpoint
CREATE INDEX "delta_patches_target_idx" ON "delta_patches" USING btree ("target_artifact_id");--> statement-breakpoint
CREATE UNIQUE INDEX "releases_project_version_idx" ON "releases" USING btree ("project_id","version");--> statement-breakpoint
CREATE UNIQUE INDEX "releases_project_version_code_idx" ON "releases" USING btree ("project_id","version_code");--> statement-breakpoint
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
CREATE INDEX "channel_manifest_pointers_publication_idx" ON "channel_manifest_pointers" USING btree ("publication_id");--> statement-breakpoint
CREATE UNIQUE INDEX "deployments_channel_sequence_idx" ON "deployments" USING btree ("channel_id","sequence");--> statement-breakpoint
CREATE UNIQUE INDEX "deployments_preparation_idx" ON "deployments" USING btree ("preparation_id");--> statement-breakpoint
CREATE UNIQUE INDEX "deployments_channel_release_idx" ON "deployments" USING btree ("channel_id","release_id") WHERE "deployments"."release_id"
    IS NOT NULL;--> statement-breakpoint
CREATE INDEX "deployments_project_created_idx" ON "deployments" USING btree ("project_id","created_at","id");--> statement-breakpoint
CREATE INDEX "deployments_release_idx" ON "deployments" USING btree ("release_id");--> statement-breakpoint
CREATE UNIQUE INDEX "manifest_publications_sequence_idx" ON "manifest_publications" USING btree ("channel_id","target_id","publication_sequence");--> statement-breakpoint
CREATE INDEX "manifest_publications_sha_idx" ON "manifest_publications" USING btree ("sha256");--> statement-breakpoint
CREATE INDEX "manifest_publications_project_state_idx" ON "manifest_publications" USING btree ("project_id","state");--> statement-breakpoint
CREATE INDEX "manifest_publications_preparation_idx" ON "manifest_publications" USING btree ("preparation_id");--> statement-breakpoint
CREATE INDEX "manifest_publications_deployment_idx" ON "manifest_publications" USING btree ("deployment_id");--> statement-breakpoint
CREATE INDEX "manifest_publications_expires_idx" ON "manifest_publications" USING btree ("state","expires_at");--> statement-breakpoint
CREATE UNIQUE INDEX "object_signatures_publication_scheme_key_idx" ON "object_signatures" USING btree ("publication_id","scheme","key_id");--> statement-breakpoint
CREATE UNIQUE INDEX "release_preparations_channel_sequence_idx" ON "release_preparations" USING btree ("channel_id","deployment_sequence");--> statement-breakpoint
CREATE UNIQUE INDEX "release_preparations_release_channel_idx" ON "release_preparations" USING btree ("release_id","channel_id") WHERE "release_preparations"."release_id"
    IS NOT NULL AND
    "release_preparations"."state"
    <>
    'deployed';--> statement-breakpoint
CREATE INDEX "release_preparations_project_state_idx" ON "release_preparations" USING btree ("project_id","state");--> statement-breakpoint
CREATE INDEX "release_preparations_channel_created_idx" ON "release_preparations" USING btree ("channel_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "signing_keys_project_scheme_key_idx" ON "signing_keys" USING btree ("project_id","scheme","key_id");--> statement-breakpoint
CREATE INDEX "signing_keys_project_state_idx" ON "signing_keys" USING btree ("project_id","state");--> statement-breakpoint
CREATE INDEX "withdrawals_channel_created_idx" ON "withdrawals" USING btree ("channel_id","created_at");--> statement-breakpoint
CREATE INDEX "object_mirror_states_state_idx" ON "object_mirror_states" USING btree ("state","next_retry_at");--> statement-breakpoint
CREATE INDEX "object_mirror_states_project_idx" ON "object_mirror_states" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX "object_mirror_states_project_key_idx" ON "object_mirror_states" USING btree ("project_id","object_key");--> statement-breakpoint
CREATE INDEX "object_mirror_states_mirror_idx" ON "object_mirror_states" USING btree ("mirror_id");--> statement-breakpoint
CREATE UNIQUE INDEX "storage_mirrors_project_name_idx" ON "storage_mirrors" USING btree ("project_id","name");--> statement-breakpoint
CREATE INDEX "storage_mirrors_project_idx" ON "storage_mirrors" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX "storage_mirrors_group_idx" ON "storage_mirrors" USING btree ("project_id","group_name");--> statement-breakpoint
CREATE UNIQUE INDEX "upload_sessions_artifact_active_idx" ON "upload_sessions" USING btree ("artifact_id") WHERE state IN ('created', 'uploading', 'completing');--> statement-breakpoint
CREATE UNIQUE INDEX "upload_sessions_patch_active_idx" ON "upload_sessions" USING btree ("patch_id") WHERE state IN ('created', 'uploading', 'completing');--> statement-breakpoint
CREATE INDEX "upload_sessions_project_state_idx" ON "upload_sessions" USING btree ("project_id","state","expires_at");--> statement-breakpoint
CREATE INDEX "upload_sessions_state_expires_idx" ON "upload_sessions" USING btree ("state","expires_at");