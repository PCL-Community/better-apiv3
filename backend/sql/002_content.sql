ALTER TABLE projects
ADD COLUMN content_revision bigint NOT NULL DEFAULT 0;

CREATE TABLE announcements (
    id uuid PRIMARY KEY DEFAULT GEN_RANDOM_UUID(),
    project_id uuid NOT NULL REFERENCES projects ON DELETE CASCADE,
    state text NOT NULL DEFAULT 'draft' CHECK (state IN ('draft', 'published', 'archived')),
    pinned boolean NOT NULL DEFAULT FALSE,
    starts_at timestamptz(3),
    ends_at timestamptz(3),
    published_at timestamptz(3),
    scope_channels TEXT[] NOT NULL DEFAULT '{}',
    scope_platforms TEXT[] NOT NULL DEFAULT '{}',
    scope_packages TEXT[] NOT NULL DEFAULT '{}',
    revision bigint NOT NULL DEFAULT 1 CHECK (revision > 0),
    source_revision bigint NOT NULL DEFAULT 1 CHECK (source_revision > 0),
    created_at timestamptz(3) NOT NULL DEFAULT NOW(),
    updated_at timestamptz(3) NOT NULL DEFAULT NOW(),
    CHECK (ends_at > starts_at),
    CHECK (
        state <> 'published'
        OR published_at IS NOT NULL
    )
);

CREATE INDEX announcements_page ON announcements (project_id, pinned DESC, published_at DESC, id DESC)
WHERE
    STATE = 'published';

CREATE INDEX announcements_start ON announcements (project_id, starts_at)
WHERE
    STATE = 'published';

CREATE INDEX announcements_end ON announcements (project_id, ends_at)
WHERE
    STATE = 'published';

CREATE TABLE announcement_translations (
    announcement_id uuid NOT NULL REFERENCES announcements ON DELETE CASCADE,
    locale text NOT NULL,
    title text NOT NULL CHECK (LENGTH(title) BETWEEN 1 AND 120),
    body_markdown text NOT NULL CHECK (LENGTH(body_markdown) BETWEEN 1 AND 20000),
    actions jsonb NOT NULL DEFAULT '[]' CHECK (
        JSONB_TYPEOF(actions) = 'array'
        AND JSONB_ARRAY_LENGTH(actions) <= 3
    ),
    source_revision bigint NOT NULL DEFAULT 1 CHECK (source_revision > 0),
    reviewed_at timestamptz(3),
    created_at timestamptz(3) NOT NULL DEFAULT NOW(),
    updated_at timestamptz(3) NOT NULL DEFAULT NOW(),
    PRIMARY KEY (announcement_id, locale)
);

CREATE TABLE release_descriptions (
    id uuid PRIMARY KEY,
    project_id uuid NOT NULL REFERENCES projects ON DELETE CASCADE,
    version text NOT NULL,
    version_code integer NOT NULL CHECK (version_code >= 0),
    published_at timestamptz(3),
    github_published_at timestamptz(3),
    UNIQUE (project_id, id)
);

CREATE TABLE release_notes (
    release_id uuid NOT NULL REFERENCES release_descriptions ON DELETE CASCADE,
    locale text NOT NULL,
    markdown text NOT NULL,
    PRIMARY KEY (release_id, locale)
);

CREATE FUNCTION invalidate_project_content () RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF
TG_TABLE_NAME = 'announcement_translations' THEN

UPDATE projects
SET
    content_revision = content_revision + 1
    WHERE id IN
          (SELECT project_id
               FROM announcements
               WHERE id IN (OLD.announcement_id, NEW.announcement_id));

ELSIF
TG_TABLE_NAME = 'release_notes' THEN

UPDATE projects
SET
    content_revision = content_revision + 1
    WHERE id IN
          (SELECT project_id
               FROM release_descriptions
               WHERE id IN (OLD.release_id, NEW.release_id));

ELSE

UPDATE projects
SET
    content_revision = content_revision + 1
    WHERE id IN (OLD.project_id, NEW.project_id);

END IF;

RETURN NULL;

END;
$$;

CREATE TRIGGER announcements_changed
AFTER INSERT OR UPDATE OR DELETE ON announcements FOR EACH ROW
EXECUTE FUNCTION invalidate_project_content ();

CREATE TRIGGER translations_changed
AFTER INSERT OR UPDATE OR DELETE ON announcement_translations FOR EACH ROW
EXECUTE FUNCTION invalidate_project_content ();

CREATE TRIGGER releases_changed
AFTER INSERT OR UPDATE OR DELETE ON release_descriptions FOR EACH ROW
EXECUTE FUNCTION invalidate_project_content ();

CREATE TRIGGER notes_changed
AFTER INSERT OR UPDATE OR DELETE ON release_notes FOR EACH ROW
EXECUTE FUNCTION invalidate_project_content ();

CREATE TABLE lobby_services (
    id uuid PRIMARY KEY DEFAULT GEN_RANDOM_UUID(),
    project_id uuid NOT NULL REFERENCES projects ON DELETE CASCADE,
    slug text NOT NULL,
    name text NOT NULL CHECK (LENGTH(name) BETWEEN 1 AND 80),
    critical boolean NOT NULL DEFAULT FALSE,
    maintenance boolean NOT NULL DEFAULT FALSE,
    stale_after_seconds integer NOT NULL DEFAULT 90 CHECK (stale_after_seconds BETWEEN 10 AND 3600),
    created_at timestamptz(3) NOT NULL DEFAULT NOW(),
    UNIQUE (project_id, slug)
);

CREATE TABLE lobby_credentials (
    id uuid PRIMARY KEY DEFAULT GEN_RANDOM_UUID(),
    service_id uuid NOT NULL REFERENCES lobby_services ON DELETE CASCADE,
    token_prefix text NOT NULL,
    token_digest bytea NOT NULL UNIQUE CHECK (OCTET_LENGTH(token_digest) = 32),
    expires_at timestamptz(3),
    revoked_at timestamptz(3),
    last_used_at timestamptz(3),
    created_at timestamptz(3) NOT NULL DEFAULT NOW()
);

CREATE INDEX lobby_credentials_service ON lobby_credentials (service_id);

CREATE TABLE lobby_observations (
    service_id uuid PRIMARY KEY REFERENCES lobby_services ON DELETE CASCADE,
    observed_at timestamptz(3) NOT NULL,
    status text NOT NULL CHECK (status IN ('operational', 'degraded', 'unavailable')),
    reason text CHECK (LENGTH(reason) <= 200)
);
