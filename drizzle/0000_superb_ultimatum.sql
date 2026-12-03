CREATE TYPE "public"."access_rule_kind" AS ENUM('github_user', 'github_org', 'github_team');--> statement-breakpoint
CREATE TYPE "public"."org_role" AS ENUM('viewer', 'editor', 'maintainer', 'owner');--> statement-breakpoint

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
        ("access_rules"."kind" = 'github_user' AND "access_rules"."github_user_id" IS NOT NULL)
            OR
        ("access_rules"."kind" = 'github_org' AND "access_rules"."github_org_slug" IS NOT NULL)
            OR (
            "access_rules"."kind" = 'github_team'
                AND "access_rules"."github_org_slug" IS NOT NULL
                AND "access_rules"."github_team_slug" IS NOT NULL
            )
        ),
    CONSTRAINT "access_rules_role_required_for_organization" CHECK ("access_rules"."organization_id" IS NULL OR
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
    "metadata"        jsonb                    DEFAULT '{}'::jsonb       NOT NULL,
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
    CONSTRAINT "organizations_slug_format" CHECK ("organizations"."slug" ~ '^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$')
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
CREATE INDEX "verification_identifier_idx" ON "verification" USING btree ("identifier");