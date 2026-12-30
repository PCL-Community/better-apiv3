ALTER TABLE organizations
ADD COLUMN created_at timestamptz NOT NULL DEFAULT STATEMENT_TIMESTAMP(),
ADD COLUMN updated_at timestamptz NOT NULL DEFAULT STATEMENT_TIMESTAMP();

ALTER TABLE projects
ADD COLUMN created_at timestamptz NOT NULL DEFAULT STATEMENT_TIMESTAMP(),
ADD COLUMN updated_at timestamptz NOT NULL DEFAULT STATEMENT_TIMESTAMP();

ALTER TABLE channels
ADD COLUMN updated_at timestamptz NOT NULL DEFAULT STATEMENT_TIMESTAMP();

ALTER TABLE identities
ADD COLUMN display_name text,
ADD COLUMN email text,
ADD COLUMN avatar text;

ALTER TABLE memberships
ADD COLUMN created_at timestamptz NOT NULL DEFAULT STATEMENT_TIMESTAMP(),
ADD COLUMN disabled_at timestamptz;

CREATE FUNCTION mark_edited () RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    NEW.updated_at
= clock_timestamp();
RETURN NEW;
END $$;

CREATE TRIGGER organization_edit
BEFORE UPDATE OF name,
policy_version ON organizations FOR EACH ROW
EXECUTE FUNCTION mark_edited ();

CREATE TRIGGER project_edit
BEFORE UPDATE OF name,
settings_revision ON projects FOR EACH ROW
EXECUTE FUNCTION mark_edited ();

CREATE TRIGGER channel_edit
BEFORE UPDATE OF name ON channels FOR EACH ROW
EXECUTE FUNCTION mark_edited ();

CREATE FUNCTION membership_disabled () RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    NEW.disabled_at
= CASE WHEN NEW.disabled THEN coalesce(NEW.disabled_at,clock_timestamp())
END;
RETURN NEW;
END $$;

CREATE TRIGGER membership_disable
BEFORE INSERT OR UPDATE OF disabled ON memberships FOR EACH ROW
EXECUTE FUNCTION membership_disabled ();

ALTER TABLE audit_events
ADD COLUMN target_type text GENERATED ALWAYS AS (
    CASE
        WHEN target_id IS NULL THEN NULL
        WHEN action LIKE 'project.channel_%' THEN 'channel'
        WHEN action LIKE 'project.target_%' THEN 'target'
        WHEN action LIKE 'automation.%' THEN 'release'
        WHEN action LIKE 'organization.member_%' THEN 'member'
        WHEN action LIKE 'organization.rule_%' THEN 'access_rule'
        ELSE SPLIT_PART(action, '.', 1)
    END
) STORED;

CREATE INDEX audit_by_target ON audit_events (organization_id, target_type, created_at DESC, id DESC);

ALTER TABLE channel_policies
ADD COLUMN version_rule text NOT NULL DEFAULT 'custom' CHECK (version_rule IN ('semver', 'beta', 'custom'));

CREATE INDEX plans_by_release ON release_plans (release_id, created_at DESC, id DESC);

CREATE INDEX plans_by_project ON release_plans (project_id, created_at DESC, id DESC)
WHERE
    action = 'publish';

ALTER TABLE distribution_settings
ADD COLUMN created_at timestamptz NOT NULL DEFAULT STATEMENT_TIMESTAMP(),
ADD COLUMN updated_at timestamptz NOT NULL DEFAULT STATEMENT_TIMESTAMP();

CREATE TRIGGER distribution_edit
BEFORE UPDATE ON distribution_settings FOR EACH ROW
EXECUTE FUNCTION mark_edited ();

ALTER TABLE repository_snapshots
ADD COLUMN created_at timestamptz NOT NULL DEFAULT STATEMENT_TIMESTAMP();

ALTER TABLE sparkle_publications
ADD COLUMN created_at timestamptz NOT NULL DEFAULT STATEMENT_TIMESTAMP();
