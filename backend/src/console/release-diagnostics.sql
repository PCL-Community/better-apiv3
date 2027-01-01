SELECT
    p.approval,
    JSONB_BUILD_OBJECT(
        'id',
        p.id,
        'revision',
        p.revision,
        'state',
        p.state,
        'stage',
        p.failure_stage,
        'error',
        p.error_code,
        'channel',
        c.name,
        'action',
        p.action,
        'retained',
        p.retained,
        'paused',
        EXISTS (
            SELECT
            FROM
                channel_heads h
            WHERE
                h.release_id = p.release_id
                AND h.action = 'pause'
        ),
        'current',
        EXISTS (
            SELECT
            FROM
                channel_heads h
            WHERE
                h.release_id = p.id
                AND h.action <> 'pause'
        ),
        'attempt',
        p.attempt,
        'updatedAt',
        p.updated_at,
        'createdAt',
        p.created_at,
        'publishedAt',
        p.published_at,
        'run',
        b.run_id,
        'events',
        (
            SELECT
                JSONB_AGG(
                    JSONB_BUILD_OBJECT(
                        'state',
                        e.state,
                        'time',
                        e.created_at,
                        'error',
                        e.error_code,
                        'attempt',
                        e.attempt
                    )
                    ORDER BY
                        revision DESC
                )
            FROM
                plan_events e
            WHERE
                plan_id = p.id
        ),
        'files',
        COALESCE(
            (
                SELECT
                    JSONB_AGG(
                        JSONB_BUILD_OBJECT('name', f.name, 'digest', o.digest, 'bytes', o.bytes)
                        ORDER BY
                            f.name
                    )
                FROM
                    build_files f
                    JOIN storage_objects o ON f.object_id = o.id
                WHERE
                    plan_id = p.id
                    AND attempt = p.attempt
            ),
            '[]'
        ),
        'followUps',
        COALESCE(
            (
                SELECT
                    JSONB_AGG(
                        JSONB_BUILD_OBJECT(
                            'workflow',
                            f.workflow,
                            'state',
                            f.state,
                            'run',
                            f.run_id,
                            'error',
                            j.error_code
                        )
                        ORDER BY
                            f.workflow
                    )
                FROM
                    release_follow_ups f
                    JOIN jobs j ON f.job_id = j.id
                WHERE
                    f.plan_id = p.id
            ),
            '[]'
        ),
        'effects',
        COALESCE(
            (
                SELECT
                    JSONB_AGG(
                        JSONB_BUILD_OBJECT('name', x.name, 'state', x.state, 'id', x.external_id)
                        ORDER BY
                            name
                    )
                FROM
                    release_effects x
                WHERE
                    plan_id = p.id
            ),
            '[]'
        )
    )
FROM
    release_plans p
    JOIN channels c ON c.id = p.channel_id
    LEFT JOIN build_attempts b ON b.plan_id = p.id
    AND b.attempt = p.attempt
WHERE
    p.project_id = $1
    AND p.id = $2;
