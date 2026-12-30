ALTER TABLE channels
ADD COLUMN created_at timestamptz NOT NULL DEFAULT CLOCK_TIMESTAMP();

ALTER TABLE projects
ADD COLUMN settings_revision bigint NOT NULL DEFAULT 1 CHECK (settings_revision > 0),
ADD COLUMN features jsonb NOT NULL DEFAULT '{}' CHECK (JSONB_TYPEOF(features) = 'object');

CREATE TABLE project_targets (
    id uuid PRIMARY KEY DEFAULT GEN_RANDOM_UUID(),
    project_id uuid NOT NULL REFERENCES projects ON DELETE CASCADE,
    platform text NOT NULL CHECK (platform IN ('windows', 'linux', 'macos')),
    arch text NOT NULL CHECK (arch IN ('x64', 'arm64', 'universal')),
    package_format text NOT NULL CHECK (package_format ~ '^[a-z0-9][a-z0-9-]{0,31}$'),
    delivery text NOT NULL CHECK (delivery IN ('direct', 'package_repo')),
    label text CHECK (LENGTH(label) BETWEEN 1 AND 80),
    created_at timestamptz NOT NULL DEFAULT STATEMENT_TIMESTAMP(),
    UNIQUE (project_id, id),
    UNIQUE (project_id, platform, arch, package_format),
    CHECK ((package_format IN ('deb', 'rpm')) = (delivery = 'package_repo')),
    CHECK (
        delivery <> 'package_repo'
        OR (
            platform = 'linux'
            AND arch IN ('x64', 'arm64')
        )
    )
);

CREATE INDEX announcement_admin_page ON announcements (project_id, updated_at DESC, id DESC);

CREATE INDEX published_versions ON release_descriptions (project_id, published_at DESC, id DESC)
WHERE
    published_at IS NOT NULL;

CREATE INDEX release_channels ON release_indexes (project_id, release_id, channel_id)
WHERE
    published_at IS NOT NULL;
