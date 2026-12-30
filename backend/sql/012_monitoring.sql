CREATE TABLE worker_health (id uuid PRIMARY KEY, last_dispatch timestamptz NOT NULL);

CREATE TABLE mirror_totals (
    mode text NOT NULL,
    outcome text NOT NULL,
    count bigint NOT NULL CHECK (count > 0),
    PRIMARY KEY (mode, outcome)
);

CREATE FUNCTION count_transfers () RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
INSERT INTO mirror_totals(mode, outcome, count)
SELECT mode, NEW.state, 1
FROM mirrors
WHERE project_id = NEW.project_id
  AND id::text=NEW.payload->>'mirror'
ON CONFLICT(mode,outcome) DO
UPDATE SET count =mirror_totals.count+1;
RETURN NEW;
END $$;

CREATE TRIGGER mirror_outcome
AFTER UPDATE OF state ON jobs FOR EACH ROW WHEN (
    NEW.kind = 'mirror'
    AND NEW.state <> OLD.state
    AND NEW.state IN ('failed', 'succeeded')
)
EXECUTE FUNCTION count_transfers ();
