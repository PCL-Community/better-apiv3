CREATE TABLE sparkle_feeds (
    project_id uuid PRIMARY KEY REFERENCES projects (id) ON DELETE CASCADE,
    enabled boolean NOT NULL DEFAULT FALSE,
    title text NOT NULL CHECK (LENGTH(title) BETWEEN 1 AND 200)
);

CREATE TABLE sparkle_publications (
    project_id uuid NOT NULL REFERENCES sparkle_feeds (project_id),
    channel_id uuid NOT NULL,
    release_id uuid NOT NULL,
    arch text NOT NULL CHECK (arch IN ('x64', 'arm64', 'universal')),
    package_format text NOT NULL CHECK (package_format ~ '^[a-z0-9][a-z0-9-]{0,31}$'),
    revision bigint NOT NULL CHECK (revision > 0),
    kind text NOT NULL CHECK (kind IN ('release', 'renewal', 'pause')),
    xml bytea NOT NULL CHECK (OCTET_LENGTH(xml) BETWEEN 1 AND 2097152),
    digest text GENERATED ALWAYS AS (ENCODE(SHA256(xml), 'hex')) STORED,
    mldsa bytea NOT NULL CHECK (OCTET_LENGTH(mldsa) = 4627),
    rsa bytea NOT NULL CHECK (OCTET_LENGTH(rsa) = 512),
    expires_at timestamptz NOT NULL,
    verified_at timestamptz,
    published_at timestamptz,
    is_current boolean NOT NULL DEFAULT FALSE,
    PRIMARY KEY (project_id, digest),
    UNIQUE (channel_id, arch, package_format, revision),
    FOREIGN KEY (project_id, channel_id) REFERENCES channels (project_id, id),
    FOREIGN KEY (project_id, release_id) REFERENCES release_descriptions (project_id, id),
    CHECK (
        published_at IS NULL
        OR (
            verified_at IS NOT NULL
            AND published_at >= verified_at
        )
    ),
    CHECK (
        NOT is_current
        OR published_at IS NOT NULL
    )
);

CREATE UNIQUE INDEX sparkle_current ON sparkle_publications (channel_id, arch, package_format)
WHERE
    is_current;

CREATE INDEX sparkle_by_release ON sparkle_publications (release_id, channel_id, arch, package_format, revision DESC)
WHERE
    published_at IS NOT NULL;

CREATE TABLE package_repositories (
    project_id uuid NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
    format text NOT NULL CHECK (format IN ('apt', 'rpm')),
    enabled boolean NOT NULL DEFAULT FALSE,
    component text NOT NULL DEFAULT 'main' CHECK (component ~ '^[a-z0-9][a-z0-9-]{0,31}$'),
    PRIMARY KEY (project_id, format)
);

CREATE TABLE repository_keyrings (
    project_id uuid NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
    format text NOT NULL CHECK (format IN ('apt', 'rpm')),
    armored bytea NOT NULL CHECK (OCTET_LENGTH(armored) BETWEEN 1 AND 4194304),
    binary_keys bytea CHECK (OCTET_LENGTH(binary_keys) BETWEEN 1 AND 4194304),
    digest text GENERATED ALWAYS AS (ENCODE(SHA256(COALESCE(binary_keys, armored)), 'hex')) STORED,
    is_current boolean NOT NULL DEFAULT FALSE,
    PRIMARY KEY (project_id, format, digest),
    CHECK ((format = 'apt') = (binary_keys IS NOT NULL))
);

CREATE UNIQUE INDEX repository_active_keys ON repository_keyrings (project_id, format)
WHERE
    is_current;

CREATE TABLE repository_snapshots (
    id uuid PRIMARY KEY DEFAULT GEN_RANDOM_UUID(),
    project_id uuid NOT NULL,
    channel_id uuid NOT NULL,
    format text NOT NULL,
    arch text NOT NULL,
    verified_at timestamptz,
    published_at timestamptz,
    is_current boolean NOT NULL DEFAULT FALSE,
    valid_until timestamptz,
    retain_until timestamptz,
    UNIQUE (project_id, format, id),
    FOREIGN KEY (project_id, channel_id) REFERENCES channels (project_id, id),
    FOREIGN KEY (project_id, format) REFERENCES package_repositories (project_id, format),
    CHECK (
        (
            format = 'apt'
            AND arch = 'all'
        )
        OR (
            format = 'rpm'
            AND arch IN ('x86_64', 'aarch64')
        )
    ),
    CHECK (
        published_at IS NULL
        OR (
            verified_at IS NOT NULL
            AND published_at >= verified_at
        )
    ),
    CHECK (
        NOT is_current
        OR (
            published_at IS NOT NULL
            AND retain_until IS NULL
        )
    )
);

CREATE UNIQUE INDEX repository_current ON repository_snapshots (channel_id, format, arch)
WHERE
    is_current;

CREATE INDEX repository_history ON repository_snapshots (channel_id, format, arch, published_at DESC)
WHERE
    published_at IS NOT NULL;

CREATE TABLE repository_documents (
    snapshot_id uuid NOT NULL REFERENCES repository_snapshots (id) ON DELETE CASCADE,
    path text NOT NULL CHECK (LENGTH(path) BETWEEN 1 AND 512),
    body bytea NOT NULL CHECK (OCTET_LENGTH(body) <= 75497472),
    sha256 text GENERATED ALWAYS AS (ENCODE(SHA256(body), 'hex')) STORED,
    sha512 text GENERATED ALWAYS AS (ENCODE(SHA512(body), 'hex')) STORED,
    PRIMARY KEY (snapshot_id, path)
);

CREATE TABLE repository_packages (
    project_id uuid NOT NULL,
    format text NOT NULL,
    path text NOT NULL CHECK (LENGTH(path) BETWEEN 1 AND 512),
    sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
    size_bytes bigint NOT NULL CHECK (size_bytes > 0),
    verified_at timestamptz NOT NULL,
    PRIMARY KEY (project_id, format, path),
    FOREIGN KEY (project_id, format) REFERENCES package_repositories (project_id, format)
);

CREATE TABLE repository_snapshot_packages (
    snapshot_id uuid NOT NULL,
    project_id uuid NOT NULL,
    format text NOT NULL,
    path text NOT NULL,
    PRIMARY KEY (snapshot_id, path),
    FOREIGN KEY (project_id, format, snapshot_id) REFERENCES repository_snapshots (project_id, format, id) ON DELETE CASCADE,
    FOREIGN KEY (project_id, format, path) REFERENCES repository_packages (project_id, format, path)
);

CREATE INDEX repository_package_membership ON repository_snapshot_packages (project_id, format, path);
