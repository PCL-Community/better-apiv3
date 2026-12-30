ALTER TABLE organizations
ADD COLUMN policy_version bigint NOT NULL DEFAULT 1 CHECK (policy_version > 0);

CREATE TYPE access_role AS enum('viewer', 'editor', 'maintainer', 'owner');

CREATE TABLE memberships (
    organization_id uuid NOT NULL REFERENCES organizations ON DELETE CASCADE,
    identity_id uuid NOT NULL REFERENCES identities ON DELETE CASCADE,
    role access_role,
    disabled boolean NOT NULL DEFAULT FALSE,
    version bigint NOT NULL DEFAULT 0 CHECK (version >= 0),
    publish_revoked_at_version bigint NOT NULL DEFAULT 0 CHECK (publish_revoked_at_version BETWEEN 0 AND version),
    PRIMARY KEY (organization_id, identity_id)
);

CREATE INDEX memberships_by_identity ON memberships (identity_id);

CREATE TABLE access_rules (
    id uuid PRIMARY KEY DEFAULT GEN_RANDOM_UUID(),
    organization_id uuid REFERENCES organizations ON DELETE CASCADE,
    kind text NOT NULL,
    github_id bigint CHECK (github_id > 0),
    org_slug text CHECK (
        LENGTH(org_slug) BETWEEN 1 AND 100
        AND LOWER(org_slug) = org_slug
    ),
    team_slug text CHECK (
        LENGTH(team_slug) BETWEEN 1 AND 100
        AND LOWER(team_slug) = team_slug
    ),
    role access_role,
    enabled boolean NOT NULL DEFAULT TRUE,
    created_at timestamptz NOT NULL DEFAULT STATEMENT_TIMESTAMP(),
    CHECK ((organization_id IS NULL) = (role IS NULL)),
    CHECK (
        (
            kind = 'github_user'
            AND github_id IS NOT NULL
            AND org_slug IS NULL
            AND team_slug IS NULL
        )
        OR (
            kind = 'github_org'
            AND github_id IS NULL
            AND org_slug IS NOT NULL
            AND team_slug IS NULL
        )
        OR (
            kind = 'github_team'
            AND github_id IS NULL
            AND org_slug IS NOT NULL
            AND team_slug IS NOT NULL
        )
    ),
    UNIQUE (organization_id, id)
);

CREATE TABLE access_grants (
    organization_id uuid NOT NULL,
    identity_id uuid NOT NULL,
    rule_id uuid NOT NULL,
    verified_at timestamptz NOT NULL DEFAULT STATEMENT_TIMESTAMP(),
    PRIMARY KEY (organization_id, identity_id, rule_id),
    FOREIGN KEY (organization_id, identity_id) REFERENCES memberships ON DELETE CASCADE,
    FOREIGN KEY (organization_id, rule_id) REFERENCES access_rules (organization_id, id) ON DELETE CASCADE
);

CREATE INDEX grants_by_identity ON access_grants (identity_id, organization_id);

CREATE INDEX grants_by_rule ON access_grants (rule_id);

CREATE VIEW granted_roles AS
SELECT
    g.organization_id,
    g.identity_id,
    g.rule_id,
    g.verified_at,
    CASE
        WHEN r.kind = 'github_user'
        OR g.verified_at > STATEMENT_TIMESTAMP() - interval '5 minutes' THEN r.role
        WHEN g.verified_at > STATEMENT_TIMESTAMP() - interval '30 minutes' THEN 'viewer'::access_role
    END AS current_role_name,
    CASE
        WHEN r.kind <> 'github_user'
        AND g.verified_at <= STATEMENT_TIMESTAMP() - interval '5 minutes' THEN r.role
    END AS stale_role
FROM
    access_grants g
    JOIN access_rules r ON r.id = g.rule_id
    AND r.organization_id = g.organization_id
    JOIN identities i ON i.id = g.identity_id
WHERE
    r.enabled
    AND (
        r.kind <> 'github_user'
        OR r.github_id = i.github_id
    );

CREATE VIEW organization_access AS
SELECT
    m.organization_id,
    m.identity_id,
    m.version,
    m.publish_revoked_at_version,
    m.role,
    m.disabled,
    CASE
        WHEN NOT m.disabled THEN GREATEST(m.role, MAX(g.current_role_name))
    END AS effective,
    CASE
        WHEN NOT m.disabled THEN MAX(g.stale_role)
    END AS stale
FROM
    memberships m
    LEFT JOIN granted_roles g USING (organization_id, identity_id)
GROUP BY
    m.organization_id,
    m.identity_id;
