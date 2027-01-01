SELECT
    k.created_at,
    0::bigint,
    k.key_id,
    JSONB_BUILD_OBJECT(
        'id',
        k.key_id,
        'keyId',
        k.key_id,
        'scheme',
        k.scheme,
        'usage',
        CASE k.usage
            WHEN 'sparkle' THEN 'sparkle_feed'
            WHEN 'archive' THEN 'sparkle_archive'
            WHEN 'rpm-package' THEN 'rpm_package'
            ELSE k.usage || '_repo'
        END,
        'state',
        CASE
            WHEN k.revoked_at IS NOT NULL THEN 'revoked'
            WHEN k.retired_at IS NOT NULL THEN 'retired'
            ELSE 'active'
        END,
        'fingerprint',
        COALESCE(k.fingerprint, k.key_id),
        'createdAt',
        k.created_at,
        'revokedAt',
        k.revoked_at,
        'dependentPackages',
        array(
            SELECT DISTINCT
                r.package_name
            FROM
                package_receipts b
                JOIN repository_packages r ON b.signed_digest = r.sha256
                AND r.project_id = $1
                AND r.format = 'rpm'
                JOIN repository_snapshot_packages m USING (project_id, format, PATH)
                JOIN repository_snapshots s ON s.id = m.snapshot_id
            WHERE
                k.usage = 'rpm-package'
                AND b.key_id = k.key_id
                AND s.is_current
            ORDER BY
                r.package_name
        )
    )
FROM
    distribution_keys k
WHERE
    k.project_id = $1
    AND (
        $2::text IS NULL
        OR k.usage = $2
    )
    AND (
        $3::timestamptz IS NULL
        OR (
            $5
            AND (k.created_at, k.key_id) > ($3, $4)
        )
        OR (
            NOT $5
            AND (k.created_at, k.key_id) < ($3, $4)
        )
    )
ORDER BY
    CASE
        WHEN $5 THEN k.created_at
    END,
    k.created_at DESC,
    CASE
        WHEN $5 THEN k.key_id
    END,
    k.key_id DESC
LIMIT
    $6
