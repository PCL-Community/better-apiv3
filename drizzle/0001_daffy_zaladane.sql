CREATE TYPE "public"."announcement_state" AS ENUM('draft', 'published', 'archived');--> statement-breakpoint
CREATE TYPE "public"."arch" AS ENUM('x64', 'arm64', 'universal');--> statement-breakpoint
CREATE TYPE "public"."platform" AS ENUM('windows', 'linux', 'macos');--> statement-breakpoint
CREATE TYPE "public"."mirror_kind" AS ENUM('s3', 'ftp', 'http');--> statement-breakpoint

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
    "scope_channels"  text[] DEFAULT ARRAY[]::text[] NOT NULL,
    "scope_platforms" text[] DEFAULT ARRAY[]::text[] NOT NULL,
    "scope_packages"  text[] DEFAULT ARRAY[]::text[] NOT NULL,
    "source_version"  integer                  DEFAULT 1                 NOT NULL,
    "row_version"     integer                  DEFAULT 1                 NOT NULL,
    "created_by"      text,
    "created_at"      timestamp with time zone DEFAULT now()             NOT NULL,
    "updated_at"      timestamp with time zone DEFAULT now()             NOT NULL,
    CONSTRAINT "announcements_source_version_positive" CHECK ("announcements"."source_version" > 0),
    CONSTRAINT "announcements_row_version_positive" CHECK ("announcements"."row_version" > 0),
    CONSTRAINT "announcements_time_window" CHECK ("announcements"."starts_at" IS NULL OR
                                                  "announcements"."ends_at" IS NULL OR
                                                  "announcements"."ends_at" >
                                                  "announcements"."starts_at")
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
    CONSTRAINT "lobby_services_slug_format" CHECK ("lobby_services"."slug" ~ '^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$'
) ,
	CONSTRAINT "lobby_services_stale_positive" CHECK ("lobby_services"."stale_after_seconds" > 0)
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
    "allowed_actions" text[] DEFAULT ARRAY['heartbeat']::text[] NOT NULL,
    "expires_at"      timestamp with time zone,
    "revoked_at"      timestamp with time zone,
    "last_used_at"    timestamp with time zone,
    "created_at"      timestamp with time zone DEFAULT now()             NOT NULL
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
    "signature_scheme"      text                     DEFAULT 'minisign'        NOT NULL,
    "created_at"            timestamp with time zone DEFAULT now()             NOT NULL,
    "updated_at"            timestamp with time zone DEFAULT now()             NOT NULL,
    CONSTRAINT "channels_slug_format" CHECK ("channels"."slug" ~ '^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$'
) ,
	CONSTRAINT "channels_revision_nonnegative" CHECK ("channels"."revision" >= 0)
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
    "label"           text,
    "created_at"      timestamp with time zone DEFAULT now()             NOT NULL,
    CONSTRAINT "project_targets_package_format" CHECK ("project_targets"."package" ~ '^[a-z0-9][a-z0-9-]{0,31}$'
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
    "supported_locales" text[] DEFAULT ARRAY['zh-CN']::text[] NOT NULL,
    "features"          jsonb                    DEFAULT '{}'::jsonb NOT NULL,
    "created_at"        timestamp with time zone DEFAULT now()             NOT NULL,
    "updated_at"        timestamp with time zone DEFAULT now()             NOT NULL,
    CONSTRAINT "projects_slug_format" CHECK ("projects"."slug" ~ '^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$'
) ,
	CONSTRAINT "projects_visibility_public" CHECK ("projects"."visibility" = 'public'),
	CONSTRAINT "projects_default_locale_supported" CHECK ("projects"."default_locale" = ANY("projects"."supported_locales")),
	CONSTRAINT "projects_supported_locales_not_empty" CHECK (cardinality("projects"."supported_locales") > 0)
);

--> statement-breakpoint

CREATE TABLE "storage_mirrors"
(
    "id"              uuid PRIMARY KEY         DEFAULT gen_random_uuid() NOT NULL,
    "organization_id" uuid                                               NOT NULL,
    "project_id"      uuid                                               NOT NULL,
    "name"            text                                               NOT NULL,
    "kind"            "mirror_kind"                                      NOT NULL,
    "endpoint"        text,
    "public_base_url" text                                               NOT NULL,
    "group_name"      text                                               NOT NULL,
    "priority"        integer                  DEFAULT 100               NOT NULL,
    "required"        boolean                  DEFAULT false             NOT NULL,
    "enabled"         boolean                  DEFAULT true              NOT NULL,
    "created_at"      timestamp with time zone DEFAULT now()             NOT NULL,
    "updated_at"      timestamp with time zone DEFAULT now()             NOT NULL,
    CONSTRAINT "storage_mirrors_https" CHECK ("storage_mirrors"."public_base_url" ~ '^https://'
) ,
	CONSTRAINT "storage_mirrors_ftp_endpoint" CHECK ("storage_mirrors"."kind" <> 'ftp' OR ("storage_mirrors"."endpoint" IS NOT NULL AND ("storage_mirrors"."endpoint" ~ '^ftps://' OR "storage_mirrors"."endpoint" ~ '^sftp://'))),
	CONSTRAINT "storage_mirrors_group_format" CHECK ("storage_mirrors"."group_name" ~ '^[a-z0-9][a-z0-9-]{0,31}$'),
	CONSTRAINT "storage_mirrors_priority_nonnegative" CHECK ("storage_mirrors"."priority" >= 0)
);

--> statement-breakpoint

ALTER TABLE "access_rules" DROP CONSTRAINT "access_rules_target_shape";--> statement-breakpoint
ALTER TABLE "access_rules" DROP CONSTRAINT "access_rules_role_required_for_organization";--> statement-breakpoint
ALTER TABLE "organizations" DROP CONSTRAINT "organizations_slug_format";--> statement-breakpoint
CREATE UNIQUE INDEX "projects_organization_id_unique_idx" ON "projects" USING btree ("organization_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "lobby_services_tenant_id_idx" ON "lobby_services" USING btree ("organization_id","project_id","id");--> statement-breakpoint
ALTER TABLE "announcement_translations"
    ADD CONSTRAINT "announcement_translations_announcement_id_announcements_id_fk" FOREIGN KEY ("announcement_id") REFERENCES "public"."announcements" ("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "announcement_translations"
    ADD CONSTRAINT "announcement_translations_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user" ("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "announcements"
    ADD CONSTRAINT "announcements_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user" ("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "announcements"
    ADD CONSTRAINT "announcements_project_fk" FOREIGN KEY ("organization_id", "project_id") REFERENCES "public"."projects" ("organization_id", "id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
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
ALTER TABLE "storage_mirrors"
    ADD CONSTRAINT "storage_mirrors_project_fk" FOREIGN KEY ("organization_id", "project_id") REFERENCES "public"."projects" ("organization_id", "id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "announcement_translations_locale_idx" ON "announcement_translations" USING btree ("locale");--> statement-breakpoint
CREATE INDEX "announcements_project_state_idx" ON "announcements" USING btree ("project_id","state","published_at");--> statement-breakpoint
CREATE UNIQUE INDEX "lobby_services_project_slug_idx" ON "lobby_services" USING btree ("project_id","slug");--> statement-breakpoint
CREATE INDEX "lobby_services_project_idx" ON "lobby_services" USING btree ("project_id");--> statement-breakpoint
CREATE UNIQUE INDEX "service_credentials_token_hash_idx" ON "service_credentials" USING btree ("token_hash");--> statement-breakpoint
CREATE INDEX "service_credentials_service_idx" ON "service_credentials" USING btree ("service_id");--> statement-breakpoint
CREATE INDEX "service_credentials_project_idx" ON "service_credentials" USING btree ("project_id");--> statement-breakpoint
CREATE UNIQUE INDEX "channels_project_slug_idx" ON "channels" USING btree ("project_id","slug");--> statement-breakpoint
CREATE INDEX "channels_project_idx" ON "channels" USING btree ("project_id");--> statement-breakpoint
CREATE UNIQUE INDEX "project_targets_unique_idx" ON "project_targets" USING btree ("project_id","platform","arch","package");--> statement-breakpoint
CREATE INDEX "project_targets_project_idx" ON "project_targets" USING btree ("project_id");--> statement-breakpoint
CREATE UNIQUE INDEX "projects_organization_slug_idx" ON "projects" USING btree ("organization_id","slug");--> statement-breakpoint
CREATE INDEX "projects_organization_id_idx" ON "projects" USING btree ("organization_id");--> statement-breakpoint
CREATE INDEX "storage_mirrors_project_idx" ON "storage_mirrors" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX "storage_mirrors_group_idx" ON "storage_mirrors" USING btree ("project_id","group_name");--> statement-breakpoint
ALTER TABLE "access_rules"
    ADD CONSTRAINT "access_rules_target_shape" CHECK (
        ("access_rules"."kind" = 'github_user' AND "access_rules"."github_user_id" IS NOT NULL)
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
    ADD CONSTRAINT "access_rules_role_required_for_organization" CHECK ("access_rules"."organization_id" IS NULL OR
                                                                        "access_rules"."role" IS NOT NULL);--> statement-breakpoint
ALTER TABLE "organizations"
    ADD CONSTRAINT "organizations_slug_format" CHECK ("organizations"."slug"
    ~ '^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$');