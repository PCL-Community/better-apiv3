WITH
    snapshots AS (
        SELECT
            s.*,
            p.action,
            p.config,
            COALESCE(
                (d.detail ->> 'revision')::bigint,
                ROW_NUMBER() OVER (
                    PARTITION BY
                        s.channel_id,
                        s.format,
                        s.arch
                    ORDER BY
                        s.created_at,
                        s.id
                )
            ) AS sequence
        FROM
            repository_snapshots s
            LEFT JOIN release_plans p ON s.plan_id = p.id
            LEFT JOIN publication_destinations d ON s.plan_id = d.plan_id
            AND d.detail ->> 'id' = s.id::text
        WHERE
            s.project_id = $1
            AND (
                $2::uuid IS NULL
                OR s.channel_id = $2
            )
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
                CASE
                    WHEN s.is_current THEN 'verified'
                    WHEN s.published_at IS NOT NULL THEN 'superseded'
                    WHEN s.verified_at IS NOT NULL THEN 'verified'
                    ELSE 'awaiting_signature'
                END,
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
    CASE
        WHEN $2::uuid IS NULL THEN entry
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
WHERE
    $2::uuid IS NULL
    OR is_current
ORDER BY
    created_at DESC,
    id DESC
