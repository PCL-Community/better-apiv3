CREATE TYPE "public"."deployment_kind" AS ENUM('release', 'pause');--> statement-breakpoint
CREATE TYPE "public"."manifest_import_state" AS ENUM('validated', 'rejected');--> statement-breakpoint
CREATE TYPE "public"."preparation_kind" AS ENUM('release', 'pause');--> statement-breakpoint
CREATE TYPE "public"."preparation_state" AS ENUM('processing', 'awaiting_signature', 'ready', 'failed', 'stale', 'deployed');--> statement-breakpoint
CREATE TYPE "public"."publication_kind" AS ENUM('release', 'pause', 'renewal');--> statement-breakpoint
CREATE TYPE "public"."publication_source" AS ENUM('prepared', 'imported', 'pause', 'renewal');--> statement-breakpoint
CREATE TYPE "public"."publication_state" AS ENUM('draft', 'awaiting_signature', 'verified', 'rejected', 'superseded');--> statement-breakpoint
CREATE TYPE "public"."signing_key_state" AS ENUM('active', 'retired', 'revoked');--> statement-breakpoint
ALTER TYPE "public"."job_kind" ADD VALUE 'prepare_manifest';--> statement-breakpoint
ALTER TYPE "public"."artifact_state" ADD VALUE 'skipped';--> statement-breakpoint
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
    CONSTRAINT "deployments_sequence_positive" CHECK ("deployments"."sequence" > 0),
    CONSTRAINT "deployments_release_shape" CHECK (("deployments"."kind" = 'pause' AND
                                                   "deployments"."release_id" IS NULL) OR
                                                  ("deployments"."kind" = 'release' AND
                                                   "deployments"."release_id" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "manifest_imports"
(
    "id"              uuid PRIMARY KEY         DEFAULT gen_random_uuid() NOT NULL,
    "organization_id" uuid                                               NOT NULL,
    "project_id"      uuid                                               NOT NULL,
    "channel_id"      uuid,
    "target_id"       uuid,
    "sha256"          text                                               NOT NULL,
    "object_key"      text                                               NOT NULL,
    "state"           "manifest_import_state"                            NOT NULL,
    "errors"          jsonb                    DEFAULT '[]'::jsonb NOT NULL,
    "created_by"      text,
    "created_at"      timestamp with time zone DEFAULT now()             NOT NULL,
    CONSTRAINT "manifest_imports_sha256" CHECK ("manifest_imports"."sha256" ~ '^[0-9a-f]{64}$'
)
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
    "schema_version"            integer                  DEFAULT 2                    NOT NULL,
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
    CONSTRAINT "manifest_publications_sequence_positive" CHECK ("manifest_publications"."publication_sequence" > 0),
    CONSTRAINT "manifest_publications_schema_version" CHECK ("manifest_publications"."schema_version" = 2),
    CONSTRAINT "manifest_publications_sha256" CHECK ("manifest_publications"."sha256" ~ '^[0-9a-f]{64}$'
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
    CONSTRAINT "object_signatures_scheme" CHECK ("object_signatures"."scheme" IN ('ml-dsa-87', 'rsa-4096')),
    CONSTRAINT "object_signatures_key_id_format" CHECK ("object_signatures"."key_id" ~ '^[0-9a-f]{64}$'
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
    CONSTRAINT "release_preparations_sequence_positive" CHECK ("release_preparations"."deployment_sequence" > 0),
    CONSTRAINT "release_preparations_channel_revision_nonnegative" CHECK ("release_preparations"."channel_revision" >= 0),
    CONSTRAINT "release_preparations_target_count_nonnegative" CHECK ("release_preparations"."target_count" >= 0),
    CONSTRAINT "release_preparations_ready_count_nonnegative" CHECK ("release_preparations"."ready_count" >= 0)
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
    CONSTRAINT "signing_keys_scheme" CHECK ("signing_keys"."scheme" IN ('ml-dsa-87', 'rsa-4096')),
    CONSTRAINT "signing_keys_key_id_format" CHECK ("signing_keys"."key_id" ~ '^[0-9a-f]{64}$'
) ,
	CONSTRAINT "signing_keys_fingerprint_format" CHECK ("signing_keys"."fingerprint" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "signing_keys_state" CHECK ("signing_keys"."state" IN ('active', 'retired', 'revoked'))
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
CREATE UNIQUE INDEX "channels_organization_id_unique_idx" ON "channels" USING btree ("organization_id","id");--> statement-breakpoint
ALTER TABLE "channel_manifest_pointers"
    ADD CONSTRAINT "channel_manifest_pointers_channel_id_channels_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channels" ("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_manifest_pointers"
    ADD CONSTRAINT "channel_manifest_pointers_target_id_project_targets_id_fk" FOREIGN KEY ("target_id") REFERENCES "public"."project_targets" ("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_manifest_pointers"
    ADD CONSTRAINT "channel_manifest_pointers_publication_id_manifest_publications_id_fk" FOREIGN KEY ("publication_id") REFERENCES "public"."manifest_publications" ("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deployments"
    ADD CONSTRAINT "deployments_channel_id_channels_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channels" ("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deployments"
    ADD CONSTRAINT "deployments_release_id_releases_id_fk" FOREIGN KEY ("release_id") REFERENCES "public"."releases" ("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deployments"
    ADD CONSTRAINT "deployments_preparation_id_release_preparations_id_fk" FOREIGN KEY ("preparation_id") REFERENCES "public"."release_preparations" ("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deployments"
    ADD CONSTRAINT "deployments_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user" ("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deployments"
    ADD CONSTRAINT "deployments_project_fk" FOREIGN KEY ("organization_id", "project_id") REFERENCES "public"."projects" ("organization_id", "id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deployments"
    ADD CONSTRAINT "deployments_channel_fk" FOREIGN KEY ("organization_id", "channel_id") REFERENCES "public"."channels" ("organization_id", "id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "manifest_imports"
    ADD CONSTRAINT "manifest_imports_channel_id_channels_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channels" ("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "manifest_imports"
    ADD CONSTRAINT "manifest_imports_target_id_project_targets_id_fk" FOREIGN KEY ("target_id") REFERENCES "public"."project_targets" ("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "manifest_imports"
    ADD CONSTRAINT "manifest_imports_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user" ("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "manifest_imports"
    ADD CONSTRAINT "manifest_imports_project_fk" FOREIGN KEY ("organization_id", "project_id") REFERENCES "public"."projects" ("organization_id", "id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "manifest_publications"
    ADD CONSTRAINT "manifest_publications_channel_id_channels_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channels" ("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "manifest_publications"
    ADD CONSTRAINT "manifest_publications_target_id_project_targets_id_fk" FOREIGN KEY ("target_id") REFERENCES "public"."project_targets" ("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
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
    ADD CONSTRAINT "withdrawals_replacement_deployment_id_deployments_id_fk" FOREIGN KEY ("replacement_deployment_id") REFERENCES "public"."deployments" ("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "withdrawals"
    ADD CONSTRAINT "withdrawals_pause_preparation_id_release_preparations_id_fk" FOREIGN KEY ("pause_preparation_id") REFERENCES "public"."release_preparations" ("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "withdrawals"
    ADD CONSTRAINT "withdrawals_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user" ("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "withdrawals"
    ADD CONSTRAINT "withdrawals_project_fk" FOREIGN KEY ("organization_id", "project_id") REFERENCES "public"."projects" ("organization_id", "id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "withdrawals"
    ADD CONSTRAINT "withdrawals_channel_fk" FOREIGN KEY ("organization_id", "channel_id") REFERENCES "public"."channels" ("organization_id", "id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "channel_manifest_pointers_publication_idx" ON "channel_manifest_pointers" USING btree ("publication_id");--> statement-breakpoint
CREATE UNIQUE INDEX "deployments_channel_sequence_idx" ON "deployments" USING btree ("channel_id","sequence");--> statement-breakpoint
CREATE UNIQUE INDEX "deployments_preparation_idx" ON "deployments" USING btree ("preparation_id");--> statement-breakpoint
CREATE UNIQUE INDEX "deployments_channel_release_idx" ON "deployments" USING btree ("channel_id","release_id") WHERE "deployments"."release_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "deployments_project_created_idx" ON "deployments" USING btree ("project_id","created_at","id");--> statement-breakpoint
CREATE UNIQUE INDEX "manifest_imports_project_sha_idx" ON "manifest_imports" USING btree ("project_id","sha256");--> statement-breakpoint
CREATE UNIQUE INDEX "manifest_publications_sequence_idx" ON "manifest_publications" USING btree ("channel_id","target_id","publication_sequence");--> statement-breakpoint
CREATE INDEX "manifest_publications_sha_idx" ON "manifest_publications" USING btree ("sha256");--> statement-breakpoint
CREATE INDEX "manifest_publications_project_state_idx" ON "manifest_publications" USING btree ("project_id","state");--> statement-breakpoint
CREATE UNIQUE INDEX "object_signatures_publication_scheme_key_idx" ON "object_signatures" USING btree ("publication_id","scheme","key_id");--> statement-breakpoint
CREATE UNIQUE INDEX "release_preparations_channel_sequence_idx" ON "release_preparations" USING btree ("channel_id","deployment_sequence");--> statement-breakpoint
CREATE UNIQUE INDEX "release_preparations_release_channel_idx" ON "release_preparations" USING btree ("release_id","channel_id") WHERE "release_preparations"."release_id" IS NOT NULL AND "release_preparations"."state" <> 'deployed';--> statement-breakpoint
CREATE INDEX "release_preparations_project_state_idx" ON "release_preparations" USING btree ("project_id","state");--> statement-breakpoint
CREATE UNIQUE INDEX "signing_keys_project_scheme_key_idx" ON "signing_keys" USING btree ("project_id","scheme","key_id");--> statement-breakpoint
CREATE INDEX "signing_keys_project_state_idx" ON "signing_keys" USING btree ("project_id","state");--> statement-breakpoint
CREATE INDEX "withdrawals_channel_created_idx" ON "withdrawals" USING btree ("channel_id","created_at");
--> statement-breakpoint
ALTER TABLE "channels"
    ADD CONSTRAINT "channels_current_deployment_id_deployments_id_fk" FOREIGN KEY ("current_deployment_id") REFERENCES "public"."deployments" ("id") ON DELETE SET NULL ON UPDATE no action;--> statement-breakpoint
INSERT INTO "release_notes" ("release_id", "locale", "notes_markdown")
SELECT r."id", p."default_locale", r."notes"
FROM "releases" r
         JOIN "projects" p ON p."id" = r."project_id"
WHERE r."notes" <> '' ON CONFLICT DO NOTHING;--> statement-breakpoint
