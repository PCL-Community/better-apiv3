CREATE TABLE "organization_access_versions"
(
    "organization_id"            uuid              NOT NULL,
    "user_id"                    text              NOT NULL,
    "version"                    integer DEFAULT 1 NOT NULL,
    "publish_revoked_at_version" integer DEFAULT 0 NOT NULL,
    CONSTRAINT "organization_access_versions_organization_id_user_id_pk" PRIMARY KEY ("organization_id", "user_id")
);
--> statement-breakpoint
CREATE TABLE "passkey_challenges"
(
    "session_id" text                     NOT NULL,
    "purpose"    text                     NOT NULL,
    "challenge"  text                     NOT NULL,
    "binding"    text                     NOT NULL,
    "expires_at" timestamp with time zone NOT NULL,
    CONSTRAINT "passkey_challenges_session_id_purpose_pk" PRIMARY KEY ("session_id", "purpose")
);
--> statement-breakpoint
CREATE TABLE "passkey_enrollments"
(
    "user_id"    text PRIMARY KEY         NOT NULL,
    "code_hash"  text                     NOT NULL,
    "expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "passkeys"
(
    "id"            uuid PRIMARY KEY         DEFAULT gen_random_uuid() NOT NULL,
    "user_id"       text                                               NOT NULL,
    "label"         text                                               NOT NULL,
    "credential_id" text                                               NOT NULL,
    "public_key"    text                                               NOT NULL,
    "counter"       bigint                                             NOT NULL,
    "created_at"    timestamp with time zone DEFAULT now()             NOT NULL,
    "used_at"       timestamp with time zone,
    CONSTRAINT "passkeys_credential_id_unique" UNIQUE ("credential_id")
);
--> statement-breakpoint
ALTER TABLE "automation_plans"
    ADD COLUMN "approved_access_version" integer;--> statement-breakpoint
ALTER TABLE "automation_plans"
    ADD COLUMN "approved_policy_version" integer;--> statement-breakpoint
ALTER TABLE "organization_access_versions"
    ADD CONSTRAINT "organization_access_versions_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations" ("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "organization_access_versions"
    ADD CONSTRAINT "organization_access_versions_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user" ("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "passkey_challenges"
    ADD CONSTRAINT "passkey_challenges_session_id_session_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."session" ("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "passkey_enrollments"
    ADD CONSTRAINT "passkey_enrollments_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user" ("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "passkeys"
    ADD CONSTRAINT "passkeys_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user" ("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "passkeys_user_idx" ON "passkeys" USING btree ("user_id");