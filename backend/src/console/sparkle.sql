WITH
    publications AS (
        SELECT
            s.project_id,
            s.channel_id,
            s.release_id,
            s.digest,
            s.arch,
            s.package_format,
            s.revision,
            s.build_number,
            s.kind,
            s.is_current,
            s.published_at,
            s.created_at,
            s.expires_at,
            s.verified_at,
            s.arch || ':' || s.package_format || ':' || s.digest AS sort_id,
            CASE
                WHEN s.published_at IS NOT NULL
                AND NOT s.is_current THEN 'superseded'
                WHEN s.verified_at IS NOT NULL THEN 'verified'
                ELSE 'awaiting_signature'
            END AS state
        FROM
            sparkle_publications s
        WHERE
            s.project_id = $1
            AND (
                $2::uuid IS NULL
                OR s.channel_id = $2
            )
            AND CASE $9::text
                WHEN 'current' THEN s.is_current
                AND s.published_at IS NOT NULL
                AND s.verified_at IS NOT NULL
                AND s.expires_at > NOW()
                WHEN 'pending' THEN s.published_at IS NULL
                AND s.expires_at > NOW()
                ELSE TRUE
            END
    ),
    counted AS (
        SELECT
            *,
            COUNT(*) OVER () AS total
        FROM
            publications
        WHERE
            (
                $3::text IS NULL
                OR state = $3
            )
    ),
    selected AS (
        SELECT
            *
        FROM
            counted
        WHERE
            $4::timestamptz IS NULL
            OR (
                $7
                AND (
                    (created_at, revision) > ($4, $5::bigint)
                    OR (
                        (created_at, revision) = ($4, $5)
                        AND sort_id < $6
                    )
                )
            )
            OR (
                NOT $7
                AND (
                    (created_at, revision) < ($4, $5)
                    OR (
                        (created_at, revision) = ($4, $5)
                        AND sort_id > $6
                    )
                )
            )
        ORDER BY
            CASE
                WHEN $7 THEN created_at
            END,
            CASE
                WHEN $7 THEN revision
            END,
            CASE
                WHEN $7 THEN sort_id
            END DESC,
            created_at DESC,
            revision DESC,
            sort_id
        LIMIT
            $8
    )
SELECT
    s.created_at,
    s.revision,
    s.sort_id,
    JSONB_BUILD_OBJECT(
        'id',
        s.digest,
        'sha256',
        s.digest,
        'channelId',
        s.channel_id,
        'targetId',
        t.id,
        'releaseId',
        s.release_id,
        'kind',
        s.kind,
        'publicationSequence',
        s.revision,
        'deploymentSequence',
        s.build_number,
        'state',
        s.state,
        'expiresAt',
        s.expires_at,
        'expired',
        s.expires_at <= NOW(),
        'verifiedAt',
        s.verified_at,
        'publishedAt',
        s.published_at,
        'createdAt',
        s.created_at,
        'pointerUpdatedAt',
        CASE
            WHEN s.is_current THEN s.published_at
        END,
        'version',
        d.version,
        'versionCode',
        d.version_code
    ),
    s.total
FROM
    selected s
    JOIN release_descriptions d ON s.release_id = d.id
    LEFT JOIN project_targets t ON t.project_id = s.project_id
    AND t.arch = s.arch
    AND t.platform = 'macos'
    AND t.package_format = s.package_format
    AND t.delivery = 'direct'
ORDER BY
    CASE
        WHEN $7 THEN s.created_at
    END,
    CASE
        WHEN $7 THEN s.revision
    END,
    CASE
        WHEN $7 THEN s.sort_id
    END DESC,
    s.created_at DESC,
    s.revision DESC,
    s.sort_id
