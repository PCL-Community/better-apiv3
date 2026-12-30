CREATE INDEX signed_head_release ON signed_heads (release_id);

CREATE INDEX retained_nightlies ON release_plans (channel_id, published_at DESC, created_at DESC)
WHERE
    scheduled
    AND action = 'publish'
    AND retained;

CREATE INDEX snapshot_release ON repository_snapshot_packages (release_id);

CREATE INDEX mirror_object ON mirror_files (object_id);

CREATE INDEX patch_object ON release_patches (object_id);

CREATE INDEX repository_object ON repository_packages (object_id);

CREATE INDEX plan_reservation ON storage_reservations (plan_id);

CREATE VIEW expired_snapshots AS
WITH
    ranked AS (
        SELECT
            s.id,
            s.project_id,
            s.channel_id,
            s.is_current,
            s.retain_until,
            s.valid_until,
            ROW_NUMBER() OVER (
                PARTITION BY
                    s.channel_id,
                    s.format,
                    s.arch
                ORDER BY
                    s.published_at DESC,
                    s.id DESC
            ) AS position,
            COALESCE((d.settings -> s.format ->> 'keepSnapshots')::int, 10) AS keep
        FROM
            repository_snapshots s
            LEFT JOIN distribution_settings d ON d.project_id = s.project_id
        WHERE
            s.published_at IS NOT NULL
    )
SELECT
    id,
    project_id
FROM
    ranked
WHERE
    NOT is_current
    AND retain_until <= NOW()
    AND position > keep
    AND (
        valid_until IS NULL
        OR valid_until <= NOW()
    )
UNION ALL
SELECT
    s.id,
    s.project_id
FROM
    repository_snapshots s
    JOIN release_plans p ON p.id = s.plan_id
WHERE
    s.published_at IS NULL
    AND NOT s.is_current
    AND p.scheduled
    AND p.action = 'publish'
    AND p.state IN ('cancelled', 'failed')
    AND p.config -> 'policy' ->> 'github' = 'false'
    AND (CONVERT_FROM(p.approval, 'UTF8')::jsonb ->> 'expiresAt')::timestamptz < NOW()
    AND NOT EXISTS (
        SELECT
        FROM
            signing_rounds
        WHERE
            plan_id = p.id
            AND expires_at >= NOW()
    )
    AND NOT EXISTS (
        SELECT
        FROM
            release_effects
        WHERE
            plan_id = p.id
            AND (
                name LIKE 'github.%'
                OR state IN ('intent', 'uncertain')
            )
    );

CREATE VIEW expired_nightlies AS
WITH
    ranked AS (
        SELECT
            p.id,
            p.channel_id,
            p.project_id,
            p.state,
            p.published_at,
            p.approval,
            ROW_NUMBER() OVER (
                PARTITION BY
                    p.channel_id,
                    p.published_at IS NULL
                ORDER BY
                    p.published_at DESC,
                    p.created_at DESC,
                    p.id DESC
            ) AS position,
            COALESCE((c.settings ->> 'retention')::int, 30) AS keep
        FROM
            release_plans p
            JOIN channel_policies c USING (channel_id, project_id)
        WHERE
            p.scheduled
            AND p.action = 'publish'
            AND p.retained
            AND p.config -> 'policy' ->> 'github' = 'false'
    )
SELECT
    n.id,
    n.project_id
FROM
    ranked n
WHERE
    (
        (
            n.state = 'published'
            AND n.published_at IS NOT NULL
            AND n.position > n.keep
        )
        OR (
            n.state IN ('failed', 'cancelled')
            AND n.published_at IS NULL
            AND (CONVERT_FROM(n.approval, 'UTF8')::jsonb ->> 'expiresAt')::timestamptz < NOW()
        )
    )
    AND NOT EXISTS (
        SELECT
        FROM
            release_descriptions
        WHERE
            id = n.id
            AND github_published_at IS NOT NULL
    )
    AND NOT EXISTS (
        SELECT
        FROM
            channel_heads
        WHERE
            release_id = n.id
    )
    AND NOT EXISTS (
        SELECT
        FROM
            signed_heads h
        WHERE
            h.release_id = n.id
            AND COALESCE(
                (
                    CONVERT_FROM(DECODE(CONVERT_FROM(h.envelope, 'UTF8')::jsonb ->> 'payload', 'base64'), 'UTF8')::jsonb ->> 'expiresAt'
                )::timestamptz,
                'infinity'::timestamptz
            ) >= NOW()
    )
    AND NOT EXISTS (
        SELECT
        FROM
            release_effects
        WHERE
            plan_id = n.id
            AND (
                name LIKE 'github.%'
                OR state IN ('intent', 'uncertain')
            )
    )
    AND NOT EXISTS (
        SELECT
        FROM
            signing_rounds
        WHERE
            plan_id = n.id
            AND expires_at >= NOW()
    )
    AND NOT EXISTS (
        SELECT
        FROM
            release_plans
        WHERE
            release_id = n.id
            AND state NOT IN ('published', 'cancelled', 'failed')
    )
    AND NOT EXISTS (
        SELECT
        FROM
            release_follow_ups
        WHERE
            plan_id = n.id
            AND state <> 'succeeded'
    )
    AND NOT EXISTS (
        SELECT
        FROM
            repository_snapshot_packages
        WHERE
            release_id = n.id
    )
    AND NOT EXISTS (
        SELECT
        FROM
            sparkle_publications
        WHERE
            release_id = n.id
            AND (
                is_current
                OR expires_at >= NOW()
            )
    )
    AND NOT EXISTS (
        SELECT
        FROM
            storage_reservations
        WHERE
            plan_id = n.id
            AND expires_at > NOW()
    )
    AND NOT EXISTS (
        SELECT
        FROM
            jobs
        WHERE
            project_id = n.project_id
            AND payload ->> 'plan' = n.id::text
            AND state IN ('queued', 'running', 'retrying', 'uncertain')
    )
    AND NOT EXISTS (
        SELECT
        FROM
            object_refs r
            JOIN mirror_files f ON f.object_id = r.object_id
            JOIN jobs j ON j.id = f.job_id
        WHERE
            r.project_id = n.project_id
            AND SPLIT_PART(r.ref_key, ':', 2) = n.id::text
            AND j.state IN ('queued', 'running', 'retrying', 'uncertain')
    );

CREATE VIEW unreferenced_objects AS
SELECT
    o.*
FROM
    storage_objects o
WHERE
    NOT EXISTS (
        SELECT
        FROM
            object_refs
        WHERE
            object_id = o.id
    )
    AND NOT EXISTS (
        SELECT
        FROM
            storage_reservations
        WHERE
            project_id = o.project_id
            AND digest = o.digest
            AND expires_at > NOW()
    )
    AND NOT EXISTS (
        SELECT
        FROM
            build_files
        WHERE
            object_id = o.id
    )
    AND NOT EXISTS (
        SELECT
        FROM
            release_patches
        WHERE
            object_id = o.id
    )
    AND NOT EXISTS (
        SELECT
        FROM
            published_objects
        WHERE
            object_id = o.id
    )
    AND NOT EXISTS (
        SELECT
        FROM
            repository_packages
        WHERE
            object_id = o.id
    )
    AND NOT EXISTS (
        SELECT
        FROM
            mirror_files f
            JOIN jobs j ON j.id = f.job_id
        WHERE
            f.object_id = o.id
            AND j.state IN ('queued', 'running', 'retrying', 'uncertain')
    );
