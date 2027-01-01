WITH
    matches AS (
        SELECT
            a.id,
            a.state,
            a.pinned,
            a.revision,
            a.source_revision,
            a.published_at,
            a.updated_at,
            p.locales,
            p.default_locale
        FROM
            announcements a
            JOIN projects p ON p.id = a.project_id
        WHERE
            a.project_id = $1
            AND (
                $2::text IS NULL
                OR a.state = $2
            )
            AND (
                $3 = ''
                OR EXISTS (
                    SELECT
                    FROM
                        announcement_translations t
                    WHERE
                        t.announcement_id = a.id
                        AND (
                            NOT $4
                            OR t.locale = ANY (p.locales)
                        )
                        AND (
                            STRPOS(LOWER(t.title), LOWER($3)) > 0
                            OR NOT $4
                            AND STRPOS(LOWER(t.body_markdown), LOWER($3)) > 0
                        )
                )
            )
            AND (
                $5::timestamptz IS NULL
                OR (
                    $7
                    AND (a.updated_at, a.id) > ($5, $6::uuid)
                )
                OR (
                    NOT $7
                    AND (a.updated_at, a.id) < ($5, $6)
                )
            )
        ORDER BY
            CASE
                WHEN $7 THEN a.updated_at
            END,
            CASE
                WHEN $7 THEN a.id
            END,
            a.updated_at DESC,
            a.id DESC
        LIMIT
            $8
    )
SELECT
    a.updated_at,
    0::bigint,
    a.id,
    JSONB_BUILD_OBJECT(
        'id',
        a.id,
        'state',
        a.state,
        'revision',
        a.revision,
        'pinned',
        a.pinned,
        'publishedAt',
        a.published_at,
        'updatedAt',
        a.updated_at,
        'title',
        translations.title,
        'translated',
        translations.reviewed,
        'coverage',
        translations.coverage
    )
FROM
    matches a
    CROSS JOIN LATERAL (
        SELECT
            MAX(title) FILTER (
                WHERE
                    locale = a.default_locale
            ) AS title,
            COUNT(*) AS coverage,
            COUNT(*) FILTER (
                WHERE
                    reviewed_at IS NOT NULL
                    AND source_revision = a.source_revision
            ) AS reviewed
        FROM
            announcement_translations
        WHERE
            announcement_id = a.id
            AND locale = ANY (a.locales)
    ) translations
ORDER BY
    CASE
        WHEN $7 THEN a.updated_at
    END,
    CASE
        WHEN $7 THEN a.id
    END,
    a.updated_at DESC,
    a.id DESC;
