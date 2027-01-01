CREATE TABLE sudo_grants (
    session_id uuid NOT NULL REFERENCES sessions ON DELETE CASCADE,
    organization_id uuid NOT NULL REFERENCES organizations ON DELETE CASCADE,
    grant_id uuid NOT NULL DEFAULT GEN_RANDOM_UUID(),
    access_version bigint NOT NULL,
    effective_role access_role NOT NULL,
    verified_at timestamptz NOT NULL DEFAULT STATEMENT_TIMESTAMP(),
    expires_at timestamptz NOT NULL CHECK (expires_at > verified_at),
    PRIMARY KEY (session_id, organization_id)
);

CREATE INDEX sudo_grants_by_expiry ON sudo_grants (expires_at);

ALTER TABLE passkey_challenges
ADD COLUMN sudo_organization uuid REFERENCES organizations ON DELETE CASCADE;
