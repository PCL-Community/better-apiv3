WITH
    releases AS NOT MATERIALIZED (
        SELECT
            p.id,
            p.channel_id,
            p.created_at,
            p.scheduled,
            p.commit_sha,
            p.attempt,
            d.version,
            d.published_at
        FROM
            release_plans p
            JOIN release_descriptions d ON d.id = p.release_id
        WHERE
            p.project_id = $1
            AND p.action = 'publish'
            AND (
                $4::uuid IS NULL
                OR p.channel_id = $4
            )
    ),
    candidates AS (
        (
            SELECT
                p.created_at,
                0::bigint AS rank,
                p.id,
                p.channel_id,
                p.version,
                p.published_at,
                CASE
                    WHEN $2
                    OR p.scheduled THEN p.commit_sha
                    ELSE ''
                END AS sha,
                a.state,
                a.action,
                p.attempt
            FROM
                releases p
                CROSS JOIN LATERAL (
                    SELECT
                        q.state,
                        q.action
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
            WHERE
                $5 <> 'draft'
                AND (
                    $5 IN ('all', 'published')
                    OR p.id IN (
                        SELECT
                            r.release_id
                        FROM
                            release_plans r
                        WHERE
                            r.project_id = $1
                            AND r.state <> 'published'
                            AND $5 = CASE
                                WHEN r.state IN ('failed', 'uncertain') THEN 'failed'
                                WHEN r.state = 'cancelled' THEN 'cancelled'
                                ELSE 'processing'
                            END
                    )
                )
                AND (
                    $7::timestamptz IS NULL
                    OR (
                        $10
                        AND (p.created_at, 0, p.id) > ($7, $8::bigint, $9::uuid)
                    )
                    OR (
                        NOT $10
                        AND (p.created_at, 0, p.id) < ($7, $8, $9)
                    )
                )
                AND (
                    $6 = ''
                    OR p.id IN (
                        SELECT
                            id
                        FROM
                            releases
                        WHERE
                            STRPOS(LOWER(version), LOWER($6)) > 0
                    )
                    OR (
                        (
                            $2
                            OR p.scheduled
                        )
                        AND STRPOS(p.commit_sha, LOWER($6)) > 0
                    )
                )
                AND (
                    $5 = 'all'
                    OR $5 = CASE
                        WHEN a.state IN ('failed', 'uncertain') THEN 'failed'
                        WHEN a.state IN ('cancelled', 'published') THEN a.state
                        ELSE 'processing'
                    END
                )
            ORDER BY
                CASE
                    WHEN $10 THEN p.created_at
                END,
                p.created_at DESC,
                CASE
                    WHEN $10 THEN p.id
                END,
                p.id DESC
            LIMIT
                $11
        )
        UNION ALL
        (
            SELECT
                d.created_at,
                1::bigint AS rank,
                d.id,
                d.channel_id,
                d.version,
                NULL::timestamptz,
                NULL::text,
                NULL::text,
                NULL::text,
                NULL::int
            FROM
                release_drafts d
            WHERE
                $3
                AND $5 IN ('all', 'draft')
                AND d.project_id = $1
                AND (
                    $4 IS NULL
                    OR d.channel_id = $4
                )
                AND (
                    $6 = ''
                    OR STRPOS(LOWER(d.version), LOWER($6)) > 0
                )
                AND (
                    $7 IS NULL
                    OR (
                        $10
                        AND (d.created_at, 1, d.id) > ($7, $8, $9)
                    )
                    OR (
                        NOT $10
                        AND (d.created_at, 1, d.id) < ($7, $8, $9)
                    )
                )
            ORDER BY
                CASE
                    WHEN $10 THEN d.created_at
                END,
                d.created_at DESC,
                CASE
                    WHEN $10 THEN d.id
                END,
                d.id DESC
            LIMIT
                $11
        )
    ),
    selected AS MATERIALIZED (
        SELECT
            *
        FROM
            candidates
        ORDER BY
            CASE
                WHEN $10 THEN created_at
            END,
            created_at DESC,
            CASE
                WHEN $10 THEN rank
            END,
            rank DESC,
            CASE
                WHEN $10 THEN id
            END,
            id DESC
        LIMIT
            $11
    )
SELECT
    s.created_at,
    s.rank,
    s.id,
    JSONB_BUILD_OBJECT(
        'id',
        s.id,
        'channelId',
        s.channel_id,
        'channelName',
        c.name,
        'version',
        s.version,
        'createdAt',
        s.created_at
    ) || CASE
        WHEN s.rank = 1 THEN JSONB_BUILD_OBJECT('kind', 'draft')
        ELSE JSONB_BUILD_OBJECT(
            'kind',
            'plan',
            'publishedAt',
            s.published_at,
            'state',
            s.state,
            'operation',
            s.action,
            'commit',
            s.sha,
            'current',
            h.release_id IS NOT NULL,
            'paused',
            COALESCE(h.action = 'pause', FALSE),
            'fileCount',
            (
                SELECT
                    COUNT(*)
                FROM
                    build_files f
                WHERE
                    f.plan_id = s.id
                    AND f.attempt = s.attempt
            )
        )
    END
FROM
    selected s
    JOIN channels c ON c.id = s.channel_id
    LEFT JOIN channel_heads h ON h.release_id = s.id
    AND h.channel_id = s.channel_id
ORDER BY
    CASE
        WHEN $10 THEN s.created_at
    END,
    s.created_at DESC,
    CASE
        WHEN $10 THEN s.rank
    END,
    s.rank DESC,
    CASE
        WHEN $10 THEN s.id
    END,
    s.id DESC
