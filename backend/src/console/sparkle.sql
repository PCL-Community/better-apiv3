SELECT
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
        CASE
            WHEN s.published_at IS NOT NULL
            AND NOT s.is_current THEN 'superseded'
            WHEN s.verified_at IS NOT NULL THEN 'verified'
            ELSE 'awaiting_signature'
        END,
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
    )
FROM
    sparkle_publications s
    JOIN release_descriptions d ON s.release_id = d.id
    LEFT JOIN project_targets t ON t.project_id = s.project_id
    AND t.arch = s.arch
    AND t.platform = 'macos'
    AND t.package_format = s.package_format
    AND t.delivery = 'direct'
WHERE
    s.project_id = $1
ORDER BY
    s.created_at DESC,
    s.revision DESC,
    s.arch
