WITH
    candidates AS (
        SELECT
            s.*,
            CASE
                WHEN s.is_current THEN 'verified'
                WHEN s.published_at IS NOT NULL THEN 'superseded'
                WHEN s.verified_at IS NOT NULL THEN 'verified'
                ELSE 'awaiting_signature'
            END AS publication_state
        FROM
            repository_snapshots s
        WHERE
            s.project_id = $1
            AND (
                $2::uuid IS NULL
                OR s.channel_id = $2
            )
            AND (
                $3::text IS NULL
                OR s.format = $3
            )
            AND (
                NOT $9
                OR s.is_current
            )
            AND (
                $5::timestamptz IS NULL
                OR (
                    $7
                    AND (s.created_at, s.id) > ($5, $6::uuid)
                )
                OR (
                    NOT $7
                    AND (s.created_at, s.id) < ($5, $6)
                )
            )
    ),
    selected AS (
        SELECT
            *
        FROM
            candidates
        WHERE
            $4::text IS NULL
            OR publication_state = $4
        ORDER BY
            CASE
                WHEN $7 THEN created_at
            END,
            CASE
                WHEN $7 THEN id
            END,
            created_at DESC,
            id DESC
        LIMIT
            $8
    ),
    snapshots AS (
        SELECT
            s.*,
            p.action,
            p.config,
            COALESCE(
                (d.detail ->> 'revision')::bigint,
                (
                    SELECT
                        COUNT(*)
                    FROM
                        repository_snapshots r
                    WHERE
                        r.channel_id = s.channel_id
                        AND r.format = s.format
                        AND r.arch = s.arch
                        AND (r.created_at, r.id) <= (s.created_at, s.id)
                )
            ) AS sequence
        FROM
            selected s
            LEFT JOIN release_plans p ON s.plan_id = p.id
            LEFT JOIN publication_destinations d ON s.plan_id = d.plan_id
            AND d.detail ->> 'id' = s.id::text
    ),
    entries AS (
        SELECT
            s.*,
            JSONB_BUILD_OBJECT(
                'id',
                s.id,
                'channelId',
                s.channel_id,
                'format',
                s.format,
                'repoArch',
                NULLIF(s.arch, 'all'),
                'publicationSequence',
                s.sequence,
                'source',
                CASE s.action
                    WHEN 'renew' THEN 'renewal'
                    WHEN 'pause' THEN 'withdrawal'
                    ELSE 'release'
                END,
                'state',
                s.publication_state,
                'validUntil',
                s.valid_until,
                'unsignedEntrySha256',
                (
                    SELECT
                        sha256
                    FROM
                        repository_documents
                    WHERE
                        snapshot_id = s.id
                        AND path IN ('Release', 'repodata/repomd.xml')
                    LIMIT
                        1
                ),
                'packageCount',
                (
                    SELECT
                        COUNT(*)
                    FROM
                        repository_snapshot_packages
                    WHERE
                        snapshot_id = s.id
                ),
                'createdAt',
                s.created_at,
                'publishedAt',
                s.published_at,
                'verifiedAt',
                s.verified_at
            ) AS entry
        FROM
            snapshots s
    )
SELECT
    created_at,
    0::bigint,
    id,
    CASE
        WHEN NOT $9 THEN entry
        ELSE JSONB_BUILD_OBJECT(
            'channelId',
            channel_id,
            'format',
            format,
            'repoArchKey',
            CASE arch
                WHEN 'all' THEN '__all__'
                ELSE arch
            END,
            'aptComponent',
            CASE
                WHEN format = 'apt' THEN COALESCE(config #>> '{delivery,settings,apt,component}', 'main')
            END,
            'publicationId',
            id,
            'publication',
            entry,
            'revision',
            sequence,
            'updatedAt',
            published_at
        )
    END
FROM
    entries
ORDER BY
    CASE
        WHEN $7 THEN created_at
    END,
    CASE
        WHEN $7 THEN id
    END,
    created_at DESC,
    id DESC
