CREATE TABLE release_sources (
    project_id uuid PRIMARY KEY REFERENCES projects,
    repository_id bigint NOT NULL CHECK (repository_id > 0),
    profile jsonb NOT NULL,
    revision bigint NOT NULL DEFAULT 1 CHECK (revision > 0),
    updated_at timestamptz NOT NULL DEFAULT CLOCK_TIMESTAMP()
);

CREATE TABLE release_counters (
    project_id uuid PRIMARY KEY REFERENCES projects,
    manual_code integer NOT NULL DEFAULT 0 CHECK (manual_code >= 0),
    mac_build integer NOT NULL DEFAULT 0 CHECK (mac_build >= 0)
);

CREATE TABLE channel_policies (
    project_id uuid NOT NULL,
    channel_id uuid PRIMARY KEY,
    settings jsonb NOT NULL,
    revision bigint NOT NULL DEFAULT 1,
    enabled boolean NOT NULL,
    scheduled boolean NOT NULL,
    next_at timestamptz,
    last_slot text,
    schedule_error text,
    FOREIGN KEY (project_id, channel_id) REFERENCES channels (project_id, id),
    FOREIGN KEY (project_id) REFERENCES release_sources,
    CHECK (
        next_at IS NULL
        OR (
            enabled
            AND scheduled
        )
    )
);

CREATE INDEX due_channels ON channel_policies (next_at)
WHERE
    next_at IS NOT NULL;

CREATE TABLE policy_targets (
    project_id uuid NOT NULL,
    channel_id uuid NOT NULL REFERENCES channel_policies ON DELETE CASCADE,
    target_id uuid NOT NULL,
    PRIMARY KEY (channel_id, target_id),
    FOREIGN KEY (project_id, target_id) REFERENCES project_targets (project_id, id),
    FOREIGN KEY (project_id, channel_id) REFERENCES channels (project_id, id)
);

CREATE TABLE release_devices (
    id uuid PRIMARY KEY DEFAULT GEN_RANDOM_UUID(),
    project_id uuid NOT NULL REFERENCES projects,
    identity_id uuid NOT NULL REFERENCES identities,
    label text NOT NULL CHECK (LENGTH(label) BETWEEN 1 AND 80),
    spki text NOT NULL,
    fingerprint text NOT NULL,
    revoked_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT CLOCK_TIMESTAMP(),
    UNIQUE (project_id, id),
    UNIQUE (project_id, fingerprint)
);

CREATE TABLE device_channels (
    project_id uuid NOT NULL,
    channel_id uuid NOT NULL,
    device_id uuid NOT NULL,
    PRIMARY KEY (channel_id, device_id),
    FOREIGN KEY (project_id, channel_id) REFERENCES channels (project_id, id),
    FOREIGN KEY (project_id, device_id) REFERENCES release_devices (project_id, id) ON DELETE CASCADE
);

CREATE TABLE signing_identities (
    project_id uuid NOT NULL,
    channel_id uuid NOT NULL,
    epoch bigint NOT NULL CHECK (epoch > 0),
    algorithm text NOT NULL CHECK (algorithm IN ('ml-dsa-87', 'rsa-4096-pss-sha512')),
    key_id text NOT NULL CHECK (key_id ~ '^[a-f0-9]{64}$'),
    public_key jsonb NOT NULL,
    token_digest text NOT NULL UNIQUE CHECK (token_digest ~ '^[a-f0-9]{64}$'),
    PRIMARY KEY (channel_id, epoch, algorithm),
    UNIQUE (key_id),
    FOREIGN KEY (project_id, channel_id) REFERENCES channels (project_id, id)
);

CREATE TABLE release_drafts (
    id uuid PRIMARY KEY,
    project_id uuid NOT NULL,
    channel_id uuid NOT NULL,
    version text NOT NULL CHECK (LENGTH(version) <= 64),
    version_code integer CHECK (version_code > 0),
    translations jsonb NOT NULL,
    revision bigint NOT NULL DEFAULT 1,
    creator uuid NOT NULL REFERENCES identities,
    created_at timestamptz NOT NULL DEFAULT CLOCK_TIMESTAMP(),
    updated_at timestamptz NOT NULL DEFAULT CLOCK_TIMESTAMP(),
    FOREIGN KEY (project_id, channel_id) REFERENCES channels (project_id, id)
);

CREATE INDEX drafts_page ON release_drafts (project_id, updated_at DESC);

CREATE TABLE release_proposals (
    id uuid PRIMARY KEY,
    project_id uuid NOT NULL REFERENCES projects,
    draft_id uuid NOT NULL REFERENCES release_drafts ON DELETE CASCADE,
    revision bigint NOT NULL,
    actor uuid NOT NULL REFERENCES identities,
    body bytea NOT NULL,
    expires_at timestamptz NOT NULL,
    UNIQUE (draft_id, revision, actor)
);

CREATE TABLE release_plans (
    id uuid PRIMARY KEY,
    project_id uuid NOT NULL,
    channel_id uuid NOT NULL,
    release_id uuid NOT NULL,
    action text NOT NULL DEFAULT 'publish' CHECK (action IN ('publish', 'renew', 'pause')),
    state text NOT NULL CHECK (
        state IN (
            'queued',
            'dispatching',
            'building',
            'mirroring',
            'preparing',
            'distributing',
            'releasing',
            'signing',
            'activating',
            'published',
            'failed',
            'uncertain',
            'cancelled'
        )
    ),
    failure_stage text,
    error_code text,
    approval bytea NOT NULL,
    approval_digest text GENERATED ALWAYS AS (ENCODE(SHA256(approval), 'hex')) STORED,
    approved_by uuid REFERENCES identities,
    device_id uuid,
    approval_sig bytea,
    access_version bigint,
    policy_revision bigint NOT NULL,
    source_revision bigint NOT NULL,
    config jsonb NOT NULL,
    draft_id uuid,
    commit_sha text NOT NULL CHECK (commit_sha ~ '^[a-f0-9]{40}$'),
    scheduled boolean NOT NULL,
    repository_id bigint NOT NULL,
    attempt integer NOT NULL DEFAULT 1 CHECK (attempt > 0),
    job_id uuid,
    revision bigint NOT NULL DEFAULT 1,
    created_at timestamptz NOT NULL DEFAULT CLOCK_TIMESTAMP(),
    updated_at timestamptz NOT NULL DEFAULT CLOCK_TIMESTAMP(),
    published_at timestamptz,
    UNIQUE (project_id, id),
    FOREIGN KEY (project_id, channel_id) REFERENCES channels (project_id, id),
    FOREIGN KEY (project_id, release_id) REFERENCES release_descriptions (project_id, id),
    FOREIGN KEY (project_id, device_id) REFERENCES release_devices (project_id, id),
    FOREIGN KEY (project_id, job_id) REFERENCES jobs (project_id, id),
    CHECK (
        action <> 'publish'
        OR scheduled
        OR (
            approved_by IS NOT NULL
            AND approval_sig IS NOT NULL
            AND device_id IS NOT NULL
            AND access_version IS NOT NULL
        )
    )
);

CREATE UNIQUE INDEX release_in_progress ON release_plans (channel_id)
WHERE
    state NOT IN ('cancelled', 'published', 'failed');

CREATE UNIQUE INDEX same_commit ON release_plans (channel_id, repository_id, commit_sha)
WHERE
    scheduled
    AND action = 'publish';

CREATE UNIQUE INDEX one_draft ON release_plans (project_id, draft_id)
WHERE
    draft_id IS NOT NULL;

CREATE INDEX plan_page ON release_plans (project_id, created_at DESC, id DESC);

CREATE TABLE build_attempts (
    plan_id uuid NOT NULL REFERENCES release_plans,
    attempt integer NOT NULL,
    dispatched_at timestamptz,
    run_id bigint,
    completed_at timestamptz,
    conclusion text,
    PRIMARY KEY (plan_id, attempt),
    UNIQUE (run_id)
);

CREATE TABLE build_files (
    plan_id uuid NOT NULL,
    attempt integer NOT NULL,
    project_id uuid NOT NULL,
    name text NOT NULL,
    object_id uuid NOT NULL,
    metadata bytea NOT NULL,
    metadata_digest text GENERATED ALWAYS AS (ENCODE(SHA256(metadata), 'hex')) STORED,
    origin jsonb NOT NULL,
    received_at timestamptz NOT NULL DEFAULT CLOCK_TIMESTAMP(),
    PRIMARY KEY (plan_id, attempt, name),
    FOREIGN KEY (plan_id, attempt) REFERENCES build_attempts,
    FOREIGN KEY (project_id, plan_id) REFERENCES release_plans (project_id, id),
    FOREIGN KEY (project_id, object_id) REFERENCES storage_objects (project_id, id)
);

CREATE INDEX build_object ON build_files (object_id);

CREATE TABLE release_effects (
    plan_id uuid NOT NULL REFERENCES release_plans,
    name text NOT NULL,
    state text NOT NULL CHECK (state IN ('intent', 'confirmed', 'uncertain', 'failed')),
    external_id text,
    detail jsonb NOT NULL DEFAULT '{}',
    updated_at timestamptz NOT NULL DEFAULT CLOCK_TIMESTAMP(),
    PRIMARY KEY (plan_id, name)
);

CREATE TABLE plan_events (
    plan_id uuid NOT NULL REFERENCES release_plans,
    revision bigint NOT NULL,
    state text NOT NULL,
    attempt integer NOT NULL,
    error_code text,
    created_at timestamptz NOT NULL DEFAULT CLOCK_TIMESTAMP(),
    PRIMARY KEY (plan_id, revision)
);

CREATE FUNCTION record_plan_event () RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF
TG_OP='UPDATE' THEN
        IF NEW.approval<>OLD.approval OR NEW.config<>OLD.config OR NEW.channel_id<>OLD.channel_id
            OR NEW.project_id<>OLD.project_id OR NEW.release_id<>OLD.release_id OR NEW.action<>OLD.action
            OR NEW.approved_by IS DISTINCT FROM OLD.approved_by OR NEW.approval_sig IS DISTINCT FROM OLD.approval_sig
            OR NEW.device_id IS DISTINCT FROM OLD.device_id THEN RAISE EXCEPTION 'Immutable release plan';
END IF;
        NEW.revision
:=OLD.revision+1;
        NEW.updated_at
:=clock_timestamp();
END IF;
INSERT INTO plan_events(plan_id, revision, state, attempt, error_code)
VALUES (NEW.id, NEW.revision, NEW.state, NEW.attempt, NEW.error_code);
PERFORM
pg_notify('apiv3_releases',NEW.id::text);
RETURN NEW;
END $$;

CREATE TRIGGER plan_created
AFTER INSERT ON release_plans FOR EACH ROW
EXECUTE FUNCTION record_plan_event ();

CREATE TRIGGER plan_changed
BEFORE UPDATE ON release_plans FOR EACH ROW
EXECUTE FUNCTION record_plan_event ();
