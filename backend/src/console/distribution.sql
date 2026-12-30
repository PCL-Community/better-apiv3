SELECT
    JSONB_BUILD_OBJECT(
        'id',
        p.id,
        'orgId',
        p.organization_id,
        'org',
        o.slug,
        'project',
        p.slug,
        'name',
        p.name,
        'language',
        p.default_locale,
        'createdAt',
        d.created_at,
        'updatedAt',
        d.updated_at,
        'keyHistory',
        array(
            SELECT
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
                            AND r.project_id = p.id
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
                k.project_id = p.id
            ORDER BY
                k.created_at DESC
        )
    )
FROM
    projects p
    JOIN organizations o ON p.organization_id = o.id
    LEFT JOIN distribution_settings d ON d.project_id = p.id
WHERE
    p.id = $1
