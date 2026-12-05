CREATE TYPE "public"."job_kind" AS ENUM('verify_artifact', 'verify_delta', 'mirror_object', 'cleanup_upload_sessions');--> statement-breakpoint
CREATE TYPE "public"."job_state" AS ENUM('queued', 'running', 'succeeded', 'failed', 'cancelled');--> statement-breakpoint
CREATE TYPE "public"."artifact_format" AS ENUM('single_file', 'zip_single_file', 'tar_gz');--> statement-breakpoint
CREATE TYPE "public"."artifact_state" AS ENUM('pending_upload', 'verifying', 'verified', 'rejected');--> statement-breakpoint
CREATE TYPE "public"."release_state" AS ENUM('draft', 'processing', 'ready', 'failed');--> statement-breakpoint
CREATE TYPE "public"."delivery" AS ENUM('direct', 'package_repo');--> statement-breakpoint
CREATE TYPE "public"."signature_scheme" AS ENUM('ml-dsa-87', 'rsa-4096');--> statement-breakpoint
CREATE TYPE "public"."object_mirror_state" AS ENUM('pending', 'syncing', 'ready', 'failed');--> statement-breakpoint
CREATE TYPE "public"."upload_purpose" AS ENUM('artifact', 'patch');--> statement-breakpoint
CREATE TYPE "public"."upload_session_state" AS ENUM('created', 'uploading', 'completing', 'completed', 'aborted', 'expired', 'failed');--> statement-breakpoint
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
	CONSTRAINT "delta_patches_size_range" CHECK ("delta_patches"."size" > 0 AND "delta_patches"."size" <= 268435456)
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
ALTER TABLE "announcements" DROP CONSTRAINT "announcements_source_version_positive";--> statement-breakpoint
ALTER TABLE "announcements" DROP CONSTRAINT "announcements_row_version_positive";--> statement-breakpoint
ALTER TABLE "announcements" DROP CONSTRAINT "announcements_time_window";--> statement-breakpoint
ALTER TABLE "access_rules" DROP CONSTRAINT "access_rules_target_shape";--> statement-breakpoint
ALTER TABLE "access_rules" DROP CONSTRAINT "access_rules_role_required_for_organization";--> statement-breakpoint
ALTER TABLE "lobby_services" DROP CONSTRAINT "lobby_services_slug_format";--> statement-breakpoint
ALTER TABLE "lobby_services" DROP CONSTRAINT "lobby_services_stale_positive";--> statement-breakpoint
ALTER TABLE "channels" DROP CONSTRAINT "channels_slug_format";--> statement-breakpoint
ALTER TABLE "channels" DROP CONSTRAINT "channels_revision_nonnegative";--> statement-breakpoint
ALTER TABLE "project_targets" DROP CONSTRAINT "project_targets_package_format";--> statement-breakpoint
ALTER TABLE "projects" DROP CONSTRAINT "projects_slug_format";--> statement-breakpoint
ALTER TABLE "projects" DROP CONSTRAINT "projects_visibility_public";--> statement-breakpoint
ALTER TABLE "projects" DROP CONSTRAINT "projects_default_locale_supported";--> statement-breakpoint
ALTER TABLE "projects" DROP CONSTRAINT "projects_supported_locales_not_empty";--> statement-breakpoint
ALTER TABLE "storage_mirrors" DROP CONSTRAINT "storage_mirrors_https";--> statement-breakpoint
ALTER TABLE "storage_mirrors" DROP CONSTRAINT "storage_mirrors_ftp_endpoint";--> statement-breakpoint
ALTER TABLE "storage_mirrors" DROP CONSTRAINT "storage_mirrors_group_format";--> statement-breakpoint
ALTER TABLE "storage_mirrors" DROP CONSTRAINT "storage_mirrors_priority_nonnegative";--> statement-breakpoint
UPDATE "storage_mirrors"
SET "enabled" = false
WHERE "kind" = 's3';--> statement-breakpoint
UPDATE "storage_mirrors"
SET "kind" = 'http'
WHERE "kind" = 's3';--> statement-breakpoint
ALTER TABLE "storage_mirrors"
    ALTER COLUMN "kind" SET DATA TYPE text;--> statement-breakpoint
DROP TYPE "public"."mirror_kind";--> statement-breakpoint
CREATE TYPE "public"."mirror_kind" AS ENUM('ftp', 'http');--> statement-breakpoint
ALTER TABLE "storage_mirrors"
    ALTER COLUMN "kind" SET DATA TYPE "public"."mirror_kind" USING "kind"::"public"."mirror_kind";--> statement-breakpoint
DROP INDEX "project_targets_unique_idx";--> statement-breakpoint
ALTER TABLE "announcements"
    ALTER COLUMN "scope_channels" SET DEFAULT ARRAY
        []::text[];--> statement-breakpoint
ALTER TABLE "announcements"
    ALTER COLUMN "scope_platforms" SET DEFAULT ARRAY
        []::text[];--> statement-breakpoint
ALTER TABLE "announcements"
    ALTER COLUMN "scope_packages" SET DEFAULT ARRAY
        []::text[];--> statement-breakpoint
ALTER TABLE "service_credentials"
    ALTER COLUMN "allowed_actions" SET DEFAULT ARRAY
        ['heartbeat']::text[];--> statement-breakpoint
ALTER TABLE "projects"
    ALTER COLUMN "supported_locales" SET DEFAULT ARRAY
        ['zh-CN']::text[];--> statement-breakpoint
ALTER TABLE "project_targets"
    ADD COLUMN "delivery" "delivery" DEFAULT 'direct' NOT NULL;--> statement-breakpoint
ALTER TABLE "project_targets"
    ADD COLUMN "patch_supported" boolean DEFAULT true NOT NULL;--> statement-breakpoint
UPDATE "project_targets"
SET "delivery" = 'package_repo'
WHERE "package" IN ('deb', 'rpm');--> statement-breakpoint
ALTER TABLE "idempotency_records"
    ADD CONSTRAINT "idempotency_records_actor_user_id_user_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."user" ("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_attempts"
    ADD CONSTRAINT "job_attempts_job_id_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."jobs" ("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_dispatches"
    ADD CONSTRAINT "job_dispatches_job_id_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."jobs" ("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jobs"
    ADD CONSTRAINT "jobs_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user" ("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "artifacts"
    ADD CONSTRAINT "artifacts_release_id_releases_id_fk" FOREIGN KEY ("release_id") REFERENCES "public"."releases" ("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "artifacts"
    ADD CONSTRAINT "artifacts_target_id_project_targets_id_fk" FOREIGN KEY ("target_id") REFERENCES "public"."project_targets" ("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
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
ALTER TABLE "channel_signature_requirements"
    ADD CONSTRAINT "channel_signature_requirements_channel_id_channels_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channels" ("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "object_mirror_states"
    ADD CONSTRAINT "object_mirror_states_mirror_id_storage_mirrors_id_fk" FOREIGN KEY ("mirror_id") REFERENCES "public"."storage_mirrors" ("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "upload_sessions"
    ADD CONSTRAINT "upload_sessions_artifact_id_artifacts_id_fk" FOREIGN KEY ("artifact_id") REFERENCES "public"."artifacts" ("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "upload_sessions"
    ADD CONSTRAINT "upload_sessions_patch_id_delta_patches_id_fk" FOREIGN KEY ("patch_id") REFERENCES "public"."delta_patches" ("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "upload_sessions"
    ADD CONSTRAINT "upload_sessions_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user" ("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "upload_sessions"
    ADD CONSTRAINT "upload_sessions_project_fk" FOREIGN KEY ("organization_id", "project_id") REFERENCES "public"."projects" ("organization_id", "id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "idempotency_records_scope_key_idx" ON "idempotency_records" USING btree ("organization_id","actor_user_id","method","path","key");--> statement-breakpoint
CREATE INDEX "idempotency_records_expires_idx" ON "idempotency_records" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "job_attempts_generation_idx" ON "job_attempts" USING btree ("job_id","dispatch_generation");--> statement-breakpoint
CREATE INDEX "job_dispatches_due_idx" ON "job_dispatches" USING btree ("next_dispatch_at");--> statement-breakpoint
CREATE INDEX "jobs_project_created_idx" ON "jobs" USING btree ("project_id","created_at","id");--> statement-breakpoint
CREATE INDEX "jobs_state_idx" ON "jobs" USING btree ("state");--> statement-breakpoint
CREATE INDEX "jobs_lease_idx" ON "jobs" USING btree ("state","lease_expires_at");--> statement-breakpoint
CREATE UNIQUE INDEX "artifacts_release_target_idx" ON "artifacts" USING btree ("release_id","target_id");--> statement-breakpoint
CREATE INDEX "artifacts_project_state_idx" ON "artifacts" USING btree ("project_id","state");--> statement-breakpoint
CREATE UNIQUE INDEX "delta_patches_pair_idx" ON "delta_patches" USING btree ("base_artifact_id","target_artifact_id","algorithm","format_version");--> statement-breakpoint
CREATE INDEX "delta_patches_project_state_idx" ON "delta_patches" USING btree ("project_id","state");--> statement-breakpoint
CREATE UNIQUE INDEX "releases_project_version_idx" ON "releases" USING btree ("project_id","version");--> statement-breakpoint
CREATE UNIQUE INDEX "releases_project_version_code_idx" ON "releases" USING btree ("project_id","version_code");--> statement-breakpoint
CREATE INDEX "releases_project_created_idx" ON "releases" USING btree ("project_id","created_at","id");--> statement-breakpoint
CREATE INDEX "object_mirror_states_state_idx" ON "object_mirror_states" USING btree ("state","next_retry_at");--> statement-breakpoint
CREATE INDEX "object_mirror_states_project_idx" ON "object_mirror_states" USING btree ("project_id");--> statement-breakpoint
CREATE UNIQUE INDEX "upload_sessions_artifact_active_idx" ON "upload_sessions" USING btree ("artifact_id") WHERE state IN ('created', 'uploading', 'completing');--> statement-breakpoint
CREATE UNIQUE INDEX "upload_sessions_patch_active_idx" ON "upload_sessions" USING btree ("patch_id") WHERE state IN ('created', 'uploading', 'completing');--> statement-breakpoint
CREATE INDEX "upload_sessions_project_state_idx" ON "upload_sessions" USING btree ("project_id","state","expires_at");--> statement-breakpoint
CREATE UNIQUE INDEX "project_targets_unique_idx" ON "project_targets" USING btree ("project_id","platform","arch","package","delivery");--> statement-breakpoint
INSERT INTO "channel_signature_requirements" ("channel_id", "scheme", "required", "min_key_count")
SELECT "id", 'ml-dsa-87', true, 1
FROM "channels" ON CONFLICT DO NOTHING;--> statement-breakpoint
INSERT INTO "channel_signature_requirements" ("channel_id", "scheme", "required", "min_key_count")
SELECT "id", 'rsa-4096', true, 1
FROM "channels" ON CONFLICT DO NOTHING;--> statement-breakpoint
ALTER TABLE "channels" DROP COLUMN "signature_scheme";--> statement-breakpoint
ALTER TABLE "announcements"
    ADD CONSTRAINT "announcements_source_version_positive" CHECK ("announcements"."source_version"
        > 0);--> statement-breakpoint
ALTER TABLE "announcements"
    ADD CONSTRAINT "announcements_row_version_positive" CHECK ("announcements"."row_version"
        > 0);--> statement-breakpoint
ALTER TABLE "announcements"
    ADD CONSTRAINT "announcements_time_window" CHECK ("announcements"."starts_at" IS NULL OR
                                                      "announcements"."ends_at" IS NULL
        OR
                                                      "announcements"."ends_at"
                                                          >
                                                      "announcements"."starts_at");--> statement-breakpoint
ALTER TABLE "access_rules"
    ADD CONSTRAINT "access_rules_target_shape" CHECK (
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
        );--> statement-breakpoint
ALTER TABLE "access_rules"
    ADD CONSTRAINT "access_rules_role_required_for_organization" CHECK (
        "access_rules"."organization_id" IS NULL
            OR
        "access_rules"."role" IS NOT NULL);--> statement-breakpoint
ALTER TABLE "lobby_services"
    ADD CONSTRAINT "lobby_services_slug_format" CHECK ("lobby_services"."slug"
    ~ '^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$');--> statement-breakpoint
ALTER TABLE "lobby_services"
    ADD CONSTRAINT "lobby_services_stale_positive" CHECK ("lobby_services"."stale_after_seconds"
        > 0);--> statement-breakpoint
ALTER TABLE "channels"
    ADD CONSTRAINT "channels_slug_format" CHECK ("channels"."slug"
    ~ '^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$');--> statement-breakpoint
ALTER TABLE "channels"
    ADD CONSTRAINT "channels_revision_nonnegative" CHECK ("channels"."revision"
        >= 0);--> statement-breakpoint
ALTER TABLE "project_targets"
    ADD CONSTRAINT "project_targets_package_format" CHECK ("project_targets"."package"
    ~ '^[a-z0-9][a-z0-9-]{0,31}$');--> statement-breakpoint
ALTER TABLE "projects"
    ADD CONSTRAINT "projects_slug_format" CHECK ("projects"."slug"
    ~ '^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$');--> statement-breakpoint
ALTER TABLE "projects"
    ADD CONSTRAINT "projects_visibility_public" CHECK ("projects"."visibility"
        = 'public');--> statement-breakpoint
ALTER TABLE "projects"
    ADD CONSTRAINT "projects_default_locale_supported" CHECK ("projects"."default_locale"
        = ANY (
                                                                  "projects"."supported_locales"
                                                                  ));--> statement-breakpoint
ALTER TABLE "projects"
    ADD CONSTRAINT "projects_supported_locales_not_empty" CHECK (cardinality
                                                                 (
                                                                     "projects"."supported_locales"
                                                                 )
        >
                                                                 0);--> statement-breakpoint
ALTER TABLE "storage_mirrors"
    ADD CONSTRAINT "storage_mirrors_https" CHECK ("storage_mirrors"."public_base_url"
    ~ '^https://');--> statement-breakpoint
ALTER TABLE "storage_mirrors"
    ADD CONSTRAINT "storage_mirrors_ftp_endpoint" CHECK ("storage_mirrors"."kind"
                                                             <> 'ftp' OR (
                                                             "storage_mirrors"."endpoint" IS NOT NULL
                                                                 AND
                                                             (
                                                                 "storage_mirrors"."endpoint" ~
            '^ftps://'
            OR
            "storage_mirrors"."endpoint"
            ~
            '^sftp://'
                                                                 )
                                                             ));--> statement-breakpoint
ALTER TABLE "storage_mirrors"
    ADD CONSTRAINT "storage_mirrors_group_format" CHECK ("storage_mirrors"."group_name"
    ~ '^[a-z0-9][a-z0-9-]{0,31}$');--> statement-breakpoint
ALTER TABLE "storage_mirrors"
    ADD CONSTRAINT "storage_mirrors_priority_nonnegative" CHECK ("storage_mirrors"."priority"
        >= 0);