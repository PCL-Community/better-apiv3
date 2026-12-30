WITH
    recent AS (
        SELECT
            p.*
        FROM
            release_plans p
        WHERE
            p.project_id = $1
            AND p.action = 'publish'
            AND (
                $2::uuid IS NULL
                OR p.id = $2
            )
            AND (
                $3::uuid IS NULL
                OR (p.created_at, p.id) < (
                    SELECT
                        created_at,
                        id
                    FROM
                        release_plans
                    WHERE
                        project_id = $1
                        AND id = $3
                )
            )
        ORDER BY
            p.created_at DESC,
            p.id DESC
        LIMIT
            101
    )
SELECT
    JSONB_BUILD_OBJECT(
        'id',
        p.id,
        'revision',
        p.revision,
        'version',
        d.version,
        'versionCode',
        d.version_code,
        'channelId',
        p.channel_id,
        'channelName',
        c.name,
        'scheduled',
        p.scheduled,
        'current',
        h.release_id IS NOT NULL,
        'paused',
        COALESCE(h.action = 'pause', FALSE),
        'createdAt',
        p.created_at,
        'publishedAt',
        d.published_at,
        'githubPublishedAt',
        d.github_published_at,
        'updatedAt',
        a.updated_at,
        'attempt',
        p.attempt,
        'retained',
        p.retained,
        'commandId',
        a.id,
        'commandRevision',
        a.revision,
        'state',
        a.state,
        'stage',
        a.failure_stage,
        'action',
        a.action,
        'error',
        CASE
            WHEN $4 THEN a.error_code
        END,
        'commit',
        CASE
            WHEN $4
            OR p.scheduled THEN p.commit_sha
            ELSE ''
        END,
        'repository',
        CASE
            WHEN $4 THEN p.config #>> '{source,repository}'
            ELSE ''
        END,
        'runId',
        CASE
            WHEN $4 THEN b.run_id
        END,
        'pastRuns',
        array(
            SELECT
                run_id
            FROM
                build_attempts
            WHERE
                $4
                AND plan_id = p.id
                AND attempt < p.attempt
                AND run_id IS NOT NULL
            ORDER BY
                attempt
        ),
        'dispatched',
        b.dispatched_at IS NOT NULL,
        'destinations',
        p.config #> '{policy,repositories}',
        'sparkle',
        p.config #> '{policy,sparkle}',
        'github',
        p.config #> '{policy,github}',
        'mirrors',
        p.config #> '{policy,mirrors}',
        'fileCount',
        (
            SELECT
                COUNT(*)
            FROM
                build_files f
            WHERE
                f.plan_id = p.id
                AND f.attempt = p.attempt
        ),
        'prepared',
        EXISTS (
            SELECT
            FROM
                publication_material m
            WHERE
                m.plan_id = a.id
        ),
        'signatureCount',
        COALESCE(
            (
                SELECT
                    COUNT(*) FILTER (
                        WHERE
                            x.result IS NOT NULL
                    )
                FROM
                    signing_rounds r
                    JOIN signing_assignments x ON r.id = x.round_id
                WHERE
                    r.plan_id = a.id
                    AND r.purpose IN ('publish', 'renew', 'pause', 'prepare')
                GROUP BY
                    r.id
                ORDER BY
                    r.created_at DESC
                LIMIT
                    1
            ),
            0
        ),
        'cancellable',
        $4
        AND p.state NOT IN ('cancelled', 'published')
        AND COALESCE(p.failure_stage, p.state) IN ('queued', 'dispatching', 'building', 'mirroring', 'preparing')
        AND NOT EXISTS (
            SELECT
            FROM
                release_effects
            WHERE
                plan_id = p.id
                AND name IN ('publish', 'sign', 'prepare')
        ),
        'retryable',
        $4
        AND a.state IN ('failed', 'uncertain')
        AND (
            a.action <> 'publish'
            OR (CONVERT_FROM(p.approval, 'UTF8')::jsonb ->> 'expiresAt')::timestamptz > NOW()
        ),
        'followUps',
        array(
            SELECT
                JSONB_STRIP_NULLS(
                    JSONB_BUILD_OBJECT(
                        'workflow',
                        f.workflow,
                        'runId',
                        f.run_id,
                        'error',
                        j.error_code,
                        'state',
                        CASE f.state
                            WHEN 'succeeded' THEN 'completed'
                            WHEN 'queued' THEN 'waiting'
                            WHEN 'failed' THEN 'failed'
                            WHEN 'uncertain' THEN 'failed'
                            ELSE 'running'
                        END
                    )
                )
            FROM
                release_follow_ups f
                JOIN jobs j ON f.job_id = j.id
            WHERE
                f.plan_id = p.id
                AND $4
            ORDER BY
                f.workflow
        ),
        'followUpAt',
        (
            SELECT
                MAX(j.updated_at)
            FROM
                release_follow_ups f
                JOIN jobs j ON f.job_id = j.id
            WHERE
                f.plan_id = p.id
                AND $4
                AND f.state IN ('queued', 'running', 'dispatching')
        )
    )
FROM
    recent p
    JOIN channels c ON c.id = p.channel_id
    JOIN release_descriptions d ON d.id = p.release_id
    LEFT JOIN channel_heads h ON h.release_id = p.release_id
    AND h.channel_id = p.channel_id
    LEFT JOIN build_attempts b ON b.plan_id = p.id
    AND b.attempt = p.attempt
    CROSS JOIN LATERAL (
        SELECT
            *
        FROM
            release_plans q
        WHERE
            q.release_id = p.id
        ORDER BY
            q.created_at DESC,
            q.id DESC
        LIMIT
            1
    ) a
ORDER BY
    p.created_at DESC,
    p.id DESC
