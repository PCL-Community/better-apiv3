CREATE TABLE organizations (
    id uuid PRIMARY KEY DEFAULT GEN_RANDOM_UUID(),
    slug text NOT NULL UNIQUE CHECK (LENGTH(slug) BETWEEN 1 AND 63),
    name text NOT NULL DEFAULT ''
);

CREATE TABLE projects (
    id uuid PRIMARY KEY DEFAULT GEN_RANDOM_UUID(),
    organization_id uuid NOT NULL REFERENCES organizations (id),
    slug text NOT NULL CHECK (LENGTH(slug) BETWEEN 1 AND 63),
    name text NOT NULL DEFAULT '',
    visibility text NOT NULL DEFAULT 'public' CHECK (visibility IN ('public', 'private')),
    default_locale text NOT NULL DEFAULT 'en-US',
    locales TEXT[] NOT NULL DEFAULT ARRAY['en-US'],
    CHECK (
        ARRAY_POSITION(locales, NULL) IS NULL
        AND default_locale = ANY (locales)
    ),
    UNIQUE (organization_id, slug)
);

CREATE TABLE channels (
    id uuid PRIMARY KEY DEFAULT GEN_RANDOM_UUID(),
    project_id uuid NOT NULL REFERENCES projects (id),
    slug text NOT NULL CHECK (LENGTH(slug) BETWEEN 1 AND 63),
    name text NOT NULL DEFAULT '',
    UNIQUE (project_id, slug),
    UNIQUE (project_id, id)
);

CREATE TABLE delegations (
    project_id uuid NOT NULL REFERENCES projects (id),
    revision integer NOT NULL CHECK (revision > 0),
    bundle bytea NOT NULL CHECK (OCTET_LENGTH(bundle) BETWEEN 1 AND 524288),
    digest text GENERATED ALWAYS AS (ENCODE(SHA256(bundle), 'hex')) STORED,
    expires_at timestamptz NOT NULL,
    PRIMARY KEY (project_id, digest),
    UNIQUE (project_id, revision)
);

CREATE TABLE release_indexes (
    project_id uuid NOT NULL,
    channel_id uuid NOT NULL,
    release_id uuid NOT NULL,
    body bytea NOT NULL CHECK (OCTET_LENGTH(body) BETWEEN 1 AND 16777216),
    digest text GENERATED ALWAYS AS (ENCODE(SHA256(body), 'hex')) STORED,
    published_at timestamptz,
    PRIMARY KEY (project_id, digest),
    UNIQUE (channel_id, release_id, digest),
    FOREIGN KEY (project_id, channel_id) REFERENCES channels (project_id, id)
);

CREATE TABLE signed_heads (
    project_id uuid NOT NULL,
    channel_id uuid NOT NULL,
    epoch bigint NOT NULL CHECK (epoch > 0),
    sequence bigint NOT NULL CHECK (sequence > 0),
    policy_version bigint NOT NULL CHECK (policy_version > 0),
    action text NOT NULL CHECK (ACTION IN ('publish', 'renew', 'pause')),
    release_id uuid NOT NULL,
    index_digest text NOT NULL,
    envelope bytea NOT NULL CHECK (OCTET_LENGTH(envelope) BETWEEN 1 AND 131072),
    PRIMARY KEY (channel_id, epoch, SEQUENCE),
    FOREIGN KEY (project_id, channel_id) REFERENCES channels (project_id, id),
    FOREIGN KEY (channel_id, release_id, index_digest) REFERENCES release_indexes (channel_id, release_id, digest)
);

CREATE TABLE active_heads (
    channel_id uuid PRIMARY KEY,
    project_id uuid NOT NULL,
    epoch bigint NOT NULL,
    sequence bigint NOT NULL,
    delegation_digest text,
    FOREIGN KEY (project_id, channel_id) REFERENCES channels (project_id, id),
    FOREIGN KEY (channel_id, epoch, sequence) REFERENCES signed_heads (channel_id, epoch, sequence),
    FOREIGN KEY (project_id, delegation_digest) REFERENCES delegations (project_id, digest)
);

CREATE VIEW channel_heads AS
SELECT
    h.*,
    a.delegation_digest
FROM
    signed_heads h
    JOIN active_heads a USING (channel_id, epoch, sequence);
