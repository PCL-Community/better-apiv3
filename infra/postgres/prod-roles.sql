\set ON_ERROR_STOP on

BEGIN;
DO $roles$
BEGIN
    IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'apiv3_migrator') THEN
        CREATE ROLE apiv3_migrator LOGIN;
    END IF;

    IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'apiv3_app') THEN
        CREATE ROLE apiv3_app LOGIN;
    END IF;

    EXECUTE format('GRANT CONNECT, CREATE ON DATABASE %I TO apiv3_migrator', current_database());
    EXECUTE format('GRANT CONNECT ON DATABASE %I TO apiv3_app', current_database());
END
$roles$;

REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT USAGE, CREATE ON SCHEMA public TO apiv3_migrator;
GRANT USAGE ON SCHEMA public TO apiv3_app;

GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO apiv3_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO apiv3_app;
REVOKE TRUNCATE ON ALL TABLES IN SCHEMA public FROM apiv3_app;

DO $permissions$
BEGIN
    IF to_regclass('public.apiv3_schema') IS NOT NULL THEN
        REVOKE INSERT, UPDATE, DELETE ON public.apiv3_schema FROM apiv3_app;
    END IF;

    IF to_regclass('public.audit_events') IS NOT NULL THEN
        REVOKE UPDATE, DELETE ON public.audit_events FROM apiv3_app;
    END IF;

    IF to_regclass('public.plan_events') IS NOT NULL THEN
        REVOKE UPDATE, DELETE ON public.plan_events FROM apiv3_app;
    END IF;
END
$permissions$;

COMMIT;
