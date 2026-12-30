WITH
    boundary AS (
        SELECT
            LEAST(
                (
                    SELECT
                        MIN(starts_at)
                    FROM
                        announcements
                    WHERE
                        project_id = $1
                        AND state = 'published'
                        AND starts_at > STATEMENT_TIMESTAMP()
                ),
                (
                    SELECT
                        MIN(ends_at)
                    FROM
                        announcements
                    WHERE
                        project_id = $1
                        AND state = 'published'
                        AND ends_at > STATEMENT_TIMESTAMP()
                ),
                (
                    SELECT
                        MIN(published_at)
                    FROM
                        announcements
                    WHERE
                        project_id = $1
                        AND state = 'published'
                        AND published_at > STATEMENT_TIMESTAMP()
                )
            ) AS deadline
    ),
    page AS (
        SELECT
            a.id,
            a.pinned,
            a.published_at,
            a.ends_at,
            choices.available,
            t.locale,
            t.title,
            t.body_markdown,
            t.actions
        FROM
            announcements a
            CROSS JOIN LATERAL (
                SELECT
                    ARRAY_AGG(
                        locale
                        ORDER BY
                            ARRAY_POSITION($2::TEXT[], locale)
                    ) AS available,
                    (
                        ARRAY_AGG(
                            locale
                            ORDER BY
                                ARRAY_POSITION($3::TEXT[], locale)
                        )
                    ) [1] AS preferred
                FROM
                    announcement_translations
                WHERE
                    announcement_id = a.id
                    AND locale = ANY ($2)
                    AND reviewed_at IS NOT NULL
            ) choices
            JOIN announcement_translations t ON t.announcement_id = a.id
            AND t.locale = choices.preferred
        WHERE
            a.project_id = $1
            AND a.state = 'published'
            AND a.published_at <= STATEMENT_TIMESTAMP()
            AND (
                a.starts_at IS NULL
                OR a.starts_at <= STATEMENT_TIMESTAMP()
            )
            AND (
                a.ends_at IS NULL
                OR a.ends_at > STATEMENT_TIMESTAMP()
            )
            AND (
                $4::uuid IS NULL
                OR a.id = $4
            )
            AND (
                $5::text IS NULL
                OR CARDINALITY(a.scope_channels) = 0
                OR $5 = ANY (a.scope_channels)
            )
            AND (
                $6::text IS NULL
                OR CARDINALITY(a.scope_platforms) = 0
                OR $6 = ANY (a.scope_platforms)
            )
            AND (
                $7::text IS NULL
                OR CARDINALITY(a.scope_packages) = 0
                OR $7 = ANY (a.scope_packages)
            )
            AND (
                $8::boolean IS NULL
                OR (a.pinned, a.published_at, a.id) < ($8, $9::timestamptz, $10::uuid)
            )
        ORDER BY
            a.pinned DESC,
            a.published_at DESC,
            a.id DESC
        LIMIT
            $11
    )
SELECT
    CASE
        WHEN $4 IS NULL THEN boundary.deadline
        ELSE page.ends_at
    END AS boundary,
    page.*
FROM
    boundary
    LEFT JOIN page ON TRUE
ORDER BY
    page.pinned DESC,
    page.published_at DESC,
    page.id DESC
