CREATE TABLE identities (
    id uuid PRIMARY KEY DEFAULT GEN_RANDOM_UUID(),
    github_id bigint NOT NULL UNIQUE CHECK (github_id > 0),
    login text NOT NULL CHECK (LENGTH(login) BETWEEN 1 AND 100),
    created_at timestamptz NOT NULL DEFAULT NOW()
);

CREATE TABLE sessions (
    id uuid PRIMARY KEY DEFAULT GEN_RANDOM_UUID(),
    identity_id uuid NOT NULL REFERENCES identities ON DELETE CASCADE,
    token_digest bytea NOT NULL UNIQUE DEFAULT SHA256(uuid_send (GEN_RANDOM_UUID())) CHECK (OCTET_LENGTH(token_digest) = 32),
    provider_grant bytea,
    user_agent text CHECK (LENGTH(user_agent) <= 512),
    created_at timestamptz NOT NULL DEFAULT STATEMENT_TIMESTAMP(),
    refreshed_at timestamptz NOT NULL DEFAULT STATEMENT_TIMESTAMP(),
    expires_at timestamptz NOT NULL DEFAULT STATEMENT_TIMESTAMP() + interval '30 minutes'
);

CREATE INDEX sessions_by_owner ON sessions (identity_id, expires_at);

CREATE INDEX sessions_by_expiry ON sessions (expires_at);

CREATE TABLE oauth_pending (
    state_digest bytea PRIMARY KEY CHECK (OCTET_LENGTH(state_digest) = 32),
    browser_digest bytea NOT NULL CHECK (OCTET_LENGTH(browser_digest) = 32),
    verifier text NOT NULL,
    destination text NOT NULL,
    expires_at timestamptz NOT NULL DEFAULT STATEMENT_TIMESTAMP() + interval '10 minutes'
);

CREATE INDEX oauth_pending_by_expiry ON oauth_pending (expires_at);

CREATE TABLE audit_events (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    actor_id uuid REFERENCES identities ON DELETE SET NULL,
    organization_id uuid REFERENCES organizations ON DELETE SET NULL,
    action text NOT NULL,
    target_id uuid,
    details jsonb NOT NULL DEFAULT '{}',
    created_at timestamptz NOT NULL DEFAULT STATEMENT_TIMESTAMP()
);

CREATE INDEX audit_by_org ON audit_events (organization_id, id DESC);

CREATE INDEX audit_by_actor ON audit_events (actor_id, id DESC);
