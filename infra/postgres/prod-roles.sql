-- Production least-privilege PostgreSQL roles for better-apiv3.
-- Run as a database superuser after creating the database and running migrations
-- as `apiv3_migrator`, or re-run after applying new migrations.
--
-- Replace the placeholder passwords before executing in production!

DO
$$
BEGIN
    IF
NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'apiv3_migrator') THEN
CREATE ROLE apiv3_migrator LOGIN PASSWORD 'CHANGE_ME_MIGRATOR_PASSWORD';
END IF;
    IF
NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'apiv3_app') THEN
CREATE ROLE apiv3_app LOGIN PASSWORD 'CHANGE_ME_APP_PASSWORD';
END IF;
END
$$;

-- Restrict public schema creation to the migrator role only and allow creating the drizzle schema
DO
$$
BEGIN
EXECUTE format('GRANT CREATE ON DATABASE %I TO apiv3_migrator', current_database());
END
$$;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT
USAGE,
CREATE
ON SCHEMA public TO apiv3_migrator;
GRANT USAGE ON SCHEMA
public TO apiv3_app;

-- Application role gets DML on application tables
GRANT
SELECT,
INSERT
,
UPDATE,
DELETE
ON ALL TABLES IN SCHEMA public TO apiv3_app;
GRANT
USAGE,
SELECT
ON ALL SEQUENCES IN SCHEMA public TO apiv3_app;

-- Default privileges for tables created by future migrations
ALTER
DEFAULT PRIVILEGES FOR ROLE apiv3_migrator IN SCHEMA public
    GRANT
SELECT,
INSERT
,
UPDATE,
DELETE
ON TABLES TO apiv3_app;
ALTER
DEFAULT PRIVILEGES FOR ROLE apiv3_migrator IN SCHEMA public
    GRANT USAGE,
SELECT
ON SEQUENCES TO apiv3_app;

-- Enforce append-only semantics on audit_logs for the runtime application role (safe to run before or after migrations)
DO
$$
BEGIN
    IF
to_regclass('public.audit_logs') IS NOT NULL THEN
        REVOKE
UPDATE,
DELETE
, TRUNCATE
ON TABLE public.audit_logs
FROM apiv3_app;
GRANT SELECT, INSERT ON TABLE public.audit_logs TO apiv3_app;
END IF;
END
$$;

-- Prevent application role from altering schema or truncating any table
REVOKE TRUNCATE ON ALL TABLES IN SCHEMA public FROM apiv3_app;
