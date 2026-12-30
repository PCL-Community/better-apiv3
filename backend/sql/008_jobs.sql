ALTER TABLE projects
ADD UNIQUE (organization_id, id);

CREATE SEQUENCE job_dispatch_order;

CREATE TABLE job_turns (
    organization_id uuid PRIMARY KEY REFERENCES organizations ON DELETE CASCADE,
    last_slot bigint NOT NULL DEFAULT 0
);

CREATE TABLE jobs (
    id uuid PRIMARY KEY DEFAULT GEN_RANDOM_UUID(),
    organization_id uuid NOT NULL,
    project_id uuid NOT NULL,
    kind text NOT NULL CHECK (kind ~ '^[a-z_]{1,48}$'),
    task_key text NOT NULL CHECK (LENGTH(task_key) BETWEEN 1 AND 512),
    priority smallint NOT NULL CHECK (priority BETWEEN 0 AND 2),
    payload jsonb NOT NULL CHECK (JSONB_TYPEOF(payload) = 'object'),
    bytes bigint NOT NULL DEFAULT 0 CHECK (bytes >= 0),
    state text NOT NULL DEFAULT 'queued' CHECK (
        state IN (
            'queued',
            'running',
            'retrying',
            'failed',
            'uncertain',
            'cancelled',
            'succeeded'
        )
    ),
    available_at timestamptz NOT NULL DEFAULT CLOCK_TIMESTAMP(),
    lease uuid,
    lease_until timestamptz,
    generation bigint NOT NULL DEFAULT 0,
    attempt integer NOT NULL DEFAULT 0,
    max_attempts integer NOT NULL CHECK (max_attempts > 0),
    progress smallint NOT NULL DEFAULT 0 CHECK (progress BETWEEN 0 AND 100),
    error_code text,
    revision bigint NOT NULL DEFAULT 1,
    created_at timestamptz NOT NULL DEFAULT CLOCK_TIMESTAMP(),
    updated_at timestamptz NOT NULL DEFAULT CLOCK_TIMESTAMP(),
    FOREIGN KEY (organization_id, project_id) REFERENCES projects (organization_id, id),
    UNIQUE (project_id, kind, task_key),
    UNIQUE (project_id, id),
    CHECK (
        (state = 'running') = (lease IS NOT NULL)
        AND (lease IS NULL) = (lease_until IS NULL)
    )
);

CREATE INDEX job_ready ON jobs (organization_id, priority, available_at, id)
WHERE
    state IN ('queued', 'retrying');

CREATE INDEX job_expiry ON jobs (lease_until)
WHERE
    state = 'running';

CREATE INDEX job_recent ON jobs (project_id, created_at DESC, id);

CREATE INDEX job_admission ON jobs (project_id) INCLUDE (bytes)
WHERE
    state IN ('queued', 'retrying', 'running');

CREATE TABLE job_attempts (
    job_id uuid NOT NULL REFERENCES jobs ON DELETE CASCADE,
    generation bigint NOT NULL,
    worker_id uuid NOT NULL,
    started_at timestamptz NOT NULL DEFAULT CLOCK_TIMESTAMP(),
    finished_at timestamptz,
    outcome text,
    error_code text,
    PRIMARY KEY (job_id, generation)
);

CREATE TABLE job_events (
    job_id uuid NOT NULL REFERENCES jobs ON DELETE CASCADE,
    revision bigint NOT NULL,
    state text NOT NULL,
    generation bigint NOT NULL,
    progress smallint NOT NULL,
    error_code text,
    recorded_at timestamptz NOT NULL DEFAULT CLOCK_TIMESTAMP(),
    PRIMARY KEY (job_id, revision)
);

CREATE FUNCTION record_job_event () RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF
TG_OP='UPDATE' THEN
        IF (NEW.state,NEW.progress,NEW.error_code,NEW.generation) IS NOT DISTINCT FROM
           (OLD.state,OLD.progress,OLD.error_code,OLD.generation) THEN RETURN NEW;
END IF;
        NEW.revision
:=OLD.revision+1;
        NEW.updated_at
:=clock_timestamp();
        IF
OLD.state='running' AND NEW.state<>'running' THEN
UPDATE job_attempts
SET finished_at=clock_timestamp(),
    outcome=NEW.state,
    error_code=NEW.error_code
WHERE job_id = OLD.id
  AND generation = OLD.generation;
END IF;
END IF;
INSERT INTO job_events(job_id, revision, state, generation, progress, error_code)
VALUES (NEW.id, NEW.revision, NEW.state, NEW.generation, NEW.progress, NEW.error_code);
PERFORM
pg_notify('apiv3_jobs',NEW.id::text);
RETURN NEW;
END $$;

CREATE TRIGGER on_job_insert
AFTER INSERT ON jobs FOR EACH ROW
EXECUTE FUNCTION record_job_event ();

CREATE TRIGGER on_job_change
BEFORE UPDATE ON jobs FOR EACH ROW
EXECUTE FUNCTION record_job_event ();

CREATE TABLE storage_objects (
    id uuid PRIMARY KEY DEFAULT GEN_RANDOM_UUID(),
    project_id uuid NOT NULL REFERENCES projects,
    digest text NOT NULL CHECK (digest ~ '^[0-9a-f]{64}$'),
    bytes bigint NOT NULL CHECK (bytes > 0),
    state text NOT NULL CHECK (state IN ('reserved', 'staging', 'ready', 'deleting')),
    created_at timestamptz NOT NULL DEFAULT CLOCK_TIMESTAMP(),
    touched_at timestamptz NOT NULL DEFAULT CLOCK_TIMESTAMP(),
    UNIQUE (project_id, id),
    UNIQUE (project_id, digest)
);

CREATE TABLE object_refs (
    project_id uuid NOT NULL,
    ref_key text NOT NULL CHECK (LENGTH(ref_key) BETWEEN 1 AND 512),
    object_id uuid NOT NULL,
    PRIMARY KEY (project_id, ref_key),
    FOREIGN KEY (project_id, object_id) REFERENCES storage_objects (project_id, id)
);

CREATE INDEX object_refs_by_id ON object_refs (object_id);

CREATE FUNCTION retain_object () RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF
TG_OP='DELETE' THEN
UPDATE storage_objects
SET touched_at=clock_timestamp()
WHERE id = OLD.object_id;
RETURN OLD;
END IF;
    PERFORM
id FROM storage_objects WHERE id=NEW.object_id AND state='ready' FOR
UPDATE;
IF
NOT FOUND THEN RAISE EXCEPTION 'Object unavailable';
END IF;
RETURN NEW;
END $$;

CREATE TRIGGER check_ref
BEFORE INSERT OR UPDATE OR DELETE ON object_refs FOR EACH ROW
EXECUTE FUNCTION retain_object ();

CREATE TABLE storage_reservations (
    id uuid PRIMARY KEY,
    project_id uuid NOT NULL REFERENCES projects,
    plan_id uuid NOT NULL,
    ref_key text NOT NULL,
    digest text NOT NULL CHECK (digest ~ '^[0-9a-f]{64}$'),
    bytes bigint NOT NULL CHECK (bytes > 0),
    expires_at timestamptz NOT NULL,
    UNIQUE (project_id, ref_key)
);

CREATE INDEX storage_expiry ON storage_reservations (expires_at);

CREATE FUNCTION release_reservation () RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
DELETE
FROM storage_objects
WHERE project_id = OLD.project_id
  AND digest = OLD.digest
  AND state = 'reserved';
RETURN OLD;
END $$;

CREATE TRIGGER release_space
AFTER DELETE ON storage_reservations FOR EACH ROW
EXECUTE FUNCTION release_reservation ();

CREATE INDEX storage_reserved ON storage_reservations (project_id, digest);

CREATE INDEX storage_gc ON storage_objects (touched_at, id);

CREATE TABLE mirrors (
    id uuid PRIMARY KEY DEFAULT GEN_RANDOM_UUID(),
    project_id uuid NOT NULL REFERENCES projects,
    name text NOT NULL CHECK (LENGTH(name) BETWEEN 1 AND 80),
    mode text NOT NULL CHECK (mode IN ('http', 'sftp', 'ftps')),
    public_url text NOT NULL,
    endpoint text,
    host_key text,
    credential bytea,
    priority integer NOT NULL CHECK (priority BETWEEN 0 AND 10000),
    group_name text NOT NULL,
    required boolean NOT NULL,
    enabled boolean NOT NULL DEFAULT TRUE,
    generation bigint NOT NULL DEFAULT 1,
    revision bigint NOT NULL DEFAULT 1,
    UNIQUE (project_id, name),
    UNIQUE (project_id, id),
    CHECK (
        (mode = 'http') = (endpoint IS NULL)
        AND (mode = 'http') = (credential IS NULL)
    )
);

CREATE TABLE mirror_files (
    project_id uuid NOT NULL,
    mirror_id uuid NOT NULL,
    object_id uuid NOT NULL,
    generation bigint NOT NULL,
    job_id uuid NOT NULL,
    verified_at timestamptz,
    available_until timestamptz,
    PRIMARY KEY (mirror_id, object_id),
    FOREIGN KEY (project_id, mirror_id) REFERENCES mirrors (project_id, id) ON DELETE CASCADE,
    FOREIGN KEY (project_id, object_id) REFERENCES storage_objects (project_id, id) ON DELETE CASCADE,
    FOREIGN KEY (project_id, job_id) REFERENCES jobs (project_id, id)
);

CREATE INDEX mirror_by_job ON mirror_files (job_id);

CREATE INDEX mirror_recheck ON mirror_files (available_until);
