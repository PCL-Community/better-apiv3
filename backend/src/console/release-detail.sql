SELECT
    JSONB_BUILD_OBJECT(
        'history',
        array(
            SELECT
                JSONB_BUILD_OBJECT(
                    'id',
                    q.id::text || ':' || e.revision,
                    'state',
                    e.state,
                    'buildNumber',
                    e.attempt,
                    'error',
                    e.error_code,
                    'runId',
                    b.run_id,
                    'recordedAt',
                    e.created_at,
                    'operation',
                    CASE
                        WHEN q.action <> 'publish' THEN q.action
                        WHEN e.state = 'signing' THEN 'prepare'
                    END,
                    'signatureCount',
                    (
                        SELECT
                            COUNT(*)
                        FROM
                            signing_assignments x
                            JOIN signing_rounds r ON x.round_id = r.id
                        WHERE
                            r.plan_id = q.id
                            AND r.purpose = CASE
                                WHEN e.state = 'signing' THEN 'prepare'
                                ELSE q.action
                            END
                            AND x.received_at <= e.created_at
                    )
                )
            FROM
                release_plans q
                JOIN plan_events e ON q.id = e.plan_id
                LEFT JOIN build_attempts b ON b.plan_id = q.id
                AND b.attempt = e.attempt
            WHERE
                q.release_id = p.release_id
                AND $3
            ORDER BY
                e.created_at DESC,
                e.revision DESC
        ),
        'assets',
        array(
            SELECT
                JSONB_BUILD_OBJECT(
                    'name',
                    f.name,
                    'size',
                    s.bytes,
                    'sha256',
                    s.digest,
                    'download',
                    EXISTS (
                        SELECT
                        FROM
                            published_objects z
                        WHERE
                            z.release_id = p.id
                            AND z.object_id = f.object_id
                            AND z.name = f.name
                    )
                )
            FROM
                build_files f
                JOIN storage_objects s ON f.object_id = s.id
            WHERE
                f.plan_id = p.id
                AND f.attempt = p.attempt
            ORDER BY
                f.name
        ),
        'notes',
        array(
            SELECT
                JSONB_BUILD_OBJECT(
                    'releaseId',
                    n.release_id,
                    'locale',
                    n.locale,
                    'notesMarkdown',
                    n.markdown,
                    'updatedAt',
                    p.updated_at
                )
            FROM
                release_notes n
            WHERE
                release_id = p.release_id
            ORDER BY
                locale
        ),
        'destinations',
        array(
            SELECT
                JSONB_BUILD_OBJECT(
                    'destination',
                    SPLIT_PART(t.destination, ':', 1),
                    'arch',
                    NULLIF(SPLIT_PART(t.destination, ':', 2), 'all'),
                    'state',
                    CASE t.state
                        WHEN 'published' THEN 'active'
                        WHEN 'verified' THEN 'ready'
                        ELSE CASE
                            WHEN a.state = 'failed' THEN 'failed'
                            ELSE 'preparing'
                        END
                    END,
                    'publicationId',
                    CASE
                        WHEN $3 THEN t.detail ->> 'id'
                    END,
                    'withdrawn',
                    a.action = 'pause'
                    AND t.state = 'published',
                    'error',
                    CASE
                        WHEN $3 THEN a.error_code
                    END
                )
            FROM
                publication_destinations t
                JOIN LATERAL (
                    SELECT
                        *
                    FROM
                        release_plans v
                    WHERE
                        v.release_id = p.release_id
                        AND EXISTS (
                            SELECT
                            FROM
                                publication_destinations
                            WHERE
                                plan_id = v.id
                        )
                    ORDER BY
                        v.created_at DESC,
                        v.id DESC
                    LIMIT
                        1
                ) a ON a.id = t.plan_id
            ORDER BY
                t.destination
        ),
        'mirrorState',
        (
            SELECT
                CASE
                    WHEN BOOL_OR(j.state IN ('failed', 'uncertain', 'cancelled')) THEN 'failed'
                    WHEN BOOL_AND(
                        j.state = 'succeeded'
                        AND m.available_until > NOW()
                    ) THEN 'active'
                    ELSE 'preparing'
                END
            FROM
                build_files b
                JOIN mirror_files m ON m.object_id = b.object_id
                JOIN mirrors r ON m.mirror_id = r.id
                AND m.generation = r.generation
                AND r.enabled
                JOIN jobs j ON j.id = m.job_id
            WHERE
                b.plan_id = p.id
                AND b.attempt = p.attempt
            HAVING
                COUNT(*) > 0
        )
    )
FROM
    release_plans p
WHERE
    p.project_id = $1
    AND p.id = $2
