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
                $3::text IS NULL
                OR r.format = $3
            )
            AND (
                $4 = ''
                OR STRPOS(
                    LOWER(
                        CONCAT_WS(
                            ' ',
                            r.package_name,
                            r.package_version,
                            r.native_arch,
                            REGEXP_REPLACE(r.path, '^.*/', '')
                        )
                    ),
                    LOWER($4)
                ) > 0
            )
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
            s.published_at DESC NULLS LAST,
            s.id
    ),
    counted AS (
        SELECT
            *,
            COUNT(*) OVER () AS total
        FROM
            memberships
    ),
    selected AS (
        SELECT
            *
        FROM
            counted
        WHERE
            $5::timestamptz IS NULL
            OR (
                $7
                AND (
                    verified_at > $5
                    OR (
                        verified_at = $5
                        AND package_id < $6
                    )
                )
            )
            OR (
                NOT $7
                AND (
                    verified_at < $5
                    OR (
                        verified_at = $5
                        AND package_id > $6
                    )
                )
            )
        ORDER BY
            CASE
                WHEN $7 THEN verified_at
            END,
            CASE
                WHEN $7 THEN package_id
            END DESC,
            verified_at DESC,
            package_id
        LIMIT
            $8
    ),
    items AS (
        SELECT
            total,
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
            selected
    )
SELECT
    verified_at,
    0::bigint,
    package_id,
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
    END,
    total
FROM
    items
ORDER BY
    CASE
        WHEN $7 THEN verified_at
    END,
    CASE
        WHEN $7 THEN package_id
    END DESC,
    verified_at DESC,
    package_id
