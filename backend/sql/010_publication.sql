CREATE INDEX release_current_job ON release_plans (job_id);

CREATE INDEX release_by_version ON release_plans (release_id, action);

CREATE TABLE distribution_settings (
    project_id uuid PRIMARY KEY REFERENCES projects,
    revision bigint NOT NULL DEFAULT 1,
    settings jsonb NOT NULL
);

CREATE TABLE distribution_keys (
    project_id uuid NOT NULL REFERENCES projects,
    usage text NOT NULL CHECK (usage IN ('sparkle', 'archive', 'apt', 'rpm', 'rpm-package')),
    algorithm text NOT NULL CHECK (algorithm IN ('ml-dsa-87', 'rsa-4096-pss-sha512', 'ed25519', 'openpgp')),
    key_id text PRIMARY KEY CHECK (key_id ~ '^[a-f0-9]{64}$'),
    material text NOT NULL,
    fingerprint text,
    token_digest text NOT NULL UNIQUE CHECK (token_digest ~ '^[a-f0-9]{64}$'),
    created_at timestamptz NOT NULL DEFAULT CLOCK_TIMESTAMP(),
    scheme text NOT NULL,
    retired_at timestamptz,
    revoked_at timestamptz,
    UNIQUE (project_id, key_id)
);

CREATE UNIQUE INDEX current_distribution_key ON distribution_keys (project_id, usage, algorithm)
WHERE
    revoked_at IS NULL
    AND retired_at IS NULL;

CREATE TABLE publication_material (
    plan_id uuid PRIMARY KEY REFERENCES release_plans,
    project_id uuid NOT NULL REFERENCES projects,
    channel_id uuid NOT NULL,
    release_id uuid NOT NULL,
    delegation_digest text NOT NULL,
    index_digest text NOT NULL,
    distribution_revision bigint NOT NULL,
    previous bytea,
    created_at timestamptz NOT NULL DEFAULT CLOCK_TIMESTAMP(),
    FOREIGN KEY (project_id, plan_id) REFERENCES release_plans (project_id, id),
    FOREIGN KEY (project_id, delegation_digest) REFERENCES delegations (project_id, digest),
    FOREIGN KEY (channel_id, release_id, index_digest) REFERENCES release_indexes (channel_id, release_id, digest)
);

CREATE TABLE release_patches (
    project_id uuid NOT NULL,
    plan_id uuid NOT NULL,
    name text NOT NULL,
    object_id uuid NOT NULL,
    base_release uuid NOT NULL,
    PRIMARY KEY (plan_id, name),
    FOREIGN KEY (project_id, plan_id) REFERENCES release_plans (project_id, id),
    FOREIGN KEY (project_id, object_id) REFERENCES storage_objects (project_id, id)
);

CREATE TABLE signing_rounds (
    id uuid PRIMARY KEY DEFAULT GEN_RANDOM_UUID(),
    plan_id uuid NOT NULL REFERENCES publication_material (plan_id),
    purpose text NOT NULL CHECK (purpose IN ('prepare', 'publish', 'renew', 'pause', 'apt', 'rpm', 'sparkle')),
    name text NOT NULL,
    channel_id uuid NOT NULL REFERENCES channels,
    epoch bigint NOT NULL,
    sequence bigint NOT NULL CHECK (sequence > 0),
    body bytea NOT NULL CHECK (OCTET_LENGTH(body) BETWEEN 1 AND 2097152),
    digest text GENERATED ALWAYS AS (ENCODE(SHA256(body), 'hex')) STORED,
    context jsonb NOT NULL DEFAULT '{}',
    expires_at timestamptz NOT NULL,
    completed_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT CLOCK_TIMESTAMP(),
    UNIQUE (plan_id, name),
    UNIQUE (channel_id, epoch, name, sequence)
);

CREATE UNIQUE INDEX channel_round_sequence ON signing_rounds (channel_id, epoch, sequence)
WHERE
    purpose IN ('prepare', 'publish', 'renew', 'pause');

CREATE TABLE signing_assignments (
    round_id uuid NOT NULL REFERENCES signing_rounds (id),
    key_id text NOT NULL CHECK (key_id ~ '^[a-f0-9]{64}$'),
    result bytea CHECK (OCTET_LENGTH(result) BETWEEN 1 AND 1048576),
    received_at timestamptz,
    PRIMARY KEY (round_id, key_id),
    CHECK ((result IS NULL) = (received_at IS NULL))
);

CREATE INDEX signing_pending ON signing_assignments (key_id, round_id)
WHERE
    received_at IS NULL;

CREATE TABLE published_objects (
    project_id uuid NOT NULL,
    channel_id uuid NOT NULL,
    release_id uuid NOT NULL,
    object_id uuid NOT NULL,
    name text NOT NULL,
    PRIMARY KEY (release_id, name),
    FOREIGN KEY (project_id, release_id) REFERENCES release_descriptions (project_id, id),
    FOREIGN KEY (project_id, channel_id) REFERENCES channels (project_id, id),
    FOREIGN KEY (project_id, object_id) REFERENCES storage_objects (project_id, id)
);

CREATE INDEX published_lookup ON published_objects (project_id, object_id, name);

CREATE TABLE channel_maintenance (
    channel_id uuid PRIMARY KEY REFERENCES channels,
    renewal_at timestamptz NOT NULL,
    expires_at timestamptz NOT NULL,
    paused boolean NOT NULL,
    error_code text,
    last_attempt timestamptz
);

CREATE TABLE release_follow_ups (
    id uuid PRIMARY KEY DEFAULT GEN_RANDOM_UUID(),
    plan_id uuid NOT NULL REFERENCES release_plans,
    workflow text NOT NULL,
    request_id uuid NOT NULL DEFAULT GEN_RANDOM_UUID(),
    job_id uuid NOT NULL REFERENCES jobs,
    dispatched_at timestamptz,
    run_id bigint,
    commit_sha text,
    state text NOT NULL CHECK (
        state IN ('queued', 'dispatching', 'running', 'succeeded', 'failed', 'uncertain')
    ),
    UNIQUE (plan_id, workflow)
);

ALTER TABLE repository_snapshots
ADD COLUMN plan_id uuid REFERENCES release_plans;

ALTER TABLE repository_packages
ADD COLUMN object_id uuid NOT NULL,
ADD COLUMN package_name text NOT NULL,
ADD COLUMN package_version text NOT NULL,
ADD COLUMN native_arch text NOT NULL,
ADD FOREIGN KEY (project_id, object_id) REFERENCES storage_objects (project_id, id);

ALTER TABLE sparkle_publications
ADD COLUMN plan_id uuid REFERENCES release_plans;

ALTER TABLE sparkle_publications
ADD COLUMN keys TEXT[];

ALTER TABLE sparkle_publications
ADD COLUMN build_number integer;

ALTER TABLE release_plans
ADD COLUMN retained boolean NOT NULL DEFAULT TRUE;

CREATE FUNCTION wake_channel_readers () RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    PERFORM
pg_notify('apiv3_updates',coalesce(NEW.project_id,OLD.project_id)::text);
RETURN NULL;
END $$;

CREATE TRIGGER head_change
AFTER INSERT OR UPDATE OR DELETE ON active_heads FOR EACH ROW
EXECUTE FUNCTION wake_channel_readers ();

CREATE TABLE package_receipts (
    plan_id uuid NOT NULL,
    attempt integer NOT NULL,
    key_id text NOT NULL REFERENCES distribution_keys,
    kind text NOT NULL CHECK (kind IN ('rpm', 'sparkle')),
    arch text NOT NULL CHECK (arch IN ('x64', 'arm64')),
    request_digest text NOT NULL,
    content_digest text NOT NULL,
    signed_digest text NOT NULL,
    signature bytea CHECK (
        signature IS NULL
        OR OCTET_LENGTH(signature) = 64
    ),
    created_at timestamptz NOT NULL DEFAULT CLOCK_TIMESTAMP(),
    PRIMARY KEY (plan_id, attempt, kind, arch),
    FOREIGN KEY (plan_id, attempt) REFERENCES build_attempts,
    CHECK ((kind = 'sparkle') = (signature IS NOT NULL))
);

CREATE UNIQUE INDEX plan_repositories ON repository_snapshots (plan_id, format, arch);

CREATE UNIQUE INDEX plan_feeds ON sparkle_publications (plan_id, arch, package_format);

CREATE TABLE publication_destinations (
    plan_id uuid NOT NULL REFERENCES release_plans,
    destination text NOT NULL,
    state text NOT NULL CHECK (state IN ('pending', 'signing', 'verified', 'published')),
    detail jsonb NOT NULL DEFAULT '{}',
    updated_at timestamptz NOT NULL DEFAULT CLOCK_TIMESTAMP(),
    PRIMARY KEY (plan_id, destination)
);

ALTER TABLE build_attempts
ADD COLUMN run_number bigint CHECK (run_number > 0);

ALTER TABLE repository_snapshot_packages
ADD COLUMN release_id uuid REFERENCES release_descriptions;
