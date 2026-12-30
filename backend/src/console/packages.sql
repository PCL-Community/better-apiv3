WITH
    memberships AS (
        SELECT DISTINCT
            ON (r.format, r.path) r.*,
            s.channel_id,
            s.published_at,
            s.is_current,
            s.retain_until,
            m.release_id,
            r.format || ':' || r.path AS package_id
        FROM
            repository_packages r
            JOIN repository_snapshot_packages m USING (project_id, format, path)
            JOIN repository_snapshots s ON m.snapshot_id = s.id
        WHERE
            r.project_id = $1
            AND (
                $2::uuid IS NULL
                OR (
                    s.is_current
                    AND s.channel_id = $2
                )
            )
        ORDER BY
            r.format,
            r.path,
            s.is_current DESC,
            s.published_at DESC NULLS LAST
    ),
    items AS (
        SELECT
            channel_id,
            published_at,
            package_id,
            verified_at,
            JSONB_BUILD_OBJECT(
                'id',
                package_id,
                'format',
                format,
                'releaseId',
                release_id,
                'packageName',
                package_name,
                'packageVersion',
                package_version,
                'repoArch',
                native_arch,
                'fileName',
                REGEXP_REPLACE(path, '^.*/', ''),
                'deleteAfterAt',
                retain_until,
                'sha256',
                sha256,
                'size',
                size_bytes,
                'verifiedSize',
                size_bytes,
                'createdAt',
                verified_at,
                'state',
                CASE
                    WHEN is_current
                    OR published_at IS NULL THEN 'verified'
                    ELSE 'retired'
                END
            ) AS item
        FROM
            memberships
    )
SELECT
    CASE
        WHEN $2::uuid IS NULL THEN item
        ELSE JSONB_BUILD_OBJECT(
            'channelId',
            channel_id,
            'repoPackageId',
            package_id,
            'package',
            item,
            'addedAt',
            published_at
        )
    END
FROM
    items
ORDER BY
    verified_at DESC,
    package_id
