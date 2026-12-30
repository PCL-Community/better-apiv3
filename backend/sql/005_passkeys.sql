ALTER TABLE identities
ADD COLUMN passkey_required boolean NOT NULL DEFAULT FALSE;

CREATE TABLE passkeys (
    id uuid PRIMARY KEY DEFAULT GEN_RANDOM_UUID(),
    identity_id uuid NOT NULL REFERENCES identities ON DELETE CASCADE,
    label text NOT NULL CHECK (LENGTH(label) BETWEEN 1 AND 60),
    credential_id bytea NOT NULL UNIQUE CHECK (OCTET_LENGTH(credential_id) BETWEEN 1 AND 1023),
    credential jsonb NOT NULL,
    last_counter bigint NOT NULL DEFAULT 0 CHECK (last_counter BETWEEN 0 AND 4294967295),
    created_at timestamptz NOT NULL DEFAULT STATEMENT_TIMESTAMP(),
    used_at timestamptz
);

CREATE INDEX passkeys_by_identity ON passkeys (identity_id, id);

CREATE TABLE passkey_enrollments (
    identity_id uuid PRIMARY KEY REFERENCES identities ON DELETE CASCADE,
    code_digest bytea NOT NULL CHECK (OCTET_LENGTH(code_digest) = 32),
    expires_at timestamptz NOT NULL DEFAULT STATEMENT_TIMESTAMP() + interval '10 minutes'
);

CREATE TABLE passkey_challenges (
    session_id uuid NOT NULL REFERENCES sessions ON DELETE CASCADE,
    purpose text NOT NULL CHECK (purpose IN ('register', 'confirm')),
    binding bytea NOT NULL CHECK (OCTET_LENGTH(binding) = 32),
    state jsonb NOT NULL,
    expires_at timestamptz NOT NULL DEFAULT STATEMENT_TIMESTAMP() + interval '120 seconds',
    PRIMARY KEY (session_id, purpose)
);

CREATE INDEX passkey_challenges_by_expiry ON passkey_challenges (expires_at);
