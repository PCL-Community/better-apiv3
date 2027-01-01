CREATE INDEX unpublished_operations ON release_plans (project_id, release_id, state)
WHERE
    state <> 'published';

CREATE INDEX channel_releases ON release_plans (project_id, channel_id, created_at DESC, id DESC)
WHERE
    action = 'publish';

CREATE INDEX drafts_by_creation ON release_drafts (project_id, created_at DESC, id DESC);

CREATE INDEX console_packages ON repository_packages (project_id, format, verified_at DESC, path);

CREATE INDEX console_snapshots ON repository_snapshots (project_id, format, created_at DESC, id DESC);

CREATE INDEX console_sparkle ON sparkle_publications (project_id, created_at DESC, revision DESC, arch, package_format, digest);

CREATE VIEW console_direct_targets AS
SELECT
    t.project_id,
    t.id,
    t.platform
FROM
    project_targets t
    JOIN release_sources src ON src.project_id = t.project_id
WHERE
    t.delivery = 'direct'
    AND src.profile #>> ARRAY['descriptor', 'platforms', t.platform, 'direct'] = t.package_format
    AND (src.profile #> ARRAY['descriptor', 'platforms', t.platform, 'architectures']) ? t.arch;
