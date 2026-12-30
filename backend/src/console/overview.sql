WITH
    plans AS (
        SELECT
            p.id,
            p.created_at,
            p.channel_id,
            p.state,
            p.attempt
        FROM
            release_plans p
        WHERE
            p.project_id = $1
            AND p.action = 'publish'
    ),
    latest AS (
        SELECT DISTINCT
            ON (channel_id) STATE
        FROM
            plans
        ORDER BY
            channel_id,
            created_at DESC,
            id DESC
    ),
    drafts AS (
        SELECT
            id,
            channel_id,
            version,
            created_at
        FROM
            release_drafts
        WHERE
            project_id = $1
            AND $3
    ),
    totals AS (
        SELECT
            COUNT(DISTINCT p.id) AS plans,
            COUNT(DISTINCT p.id) FILTER (
                WHERE
                    p.state = 'published'
            ) AS ready,
            COUNT(f.plan_id) AS files,
            COUNT(f.plan_id) FILTER (
                WHERE
                    p.state = 'published'
            ) AS verified
        FROM
            plans p
            LEFT JOIN build_files f ON p.id = f.plan_id
            AND p.attempt = f.attempt
    ),
    recent AS (
        SELECT
            p.created_at,
            p.id,
            JSONB_BUILD_OBJECT(
                'id',
                p.id,
                'createdAt',
                p.created_at,
                'state',
                p.state,
                'version',
                d.version,
                'versionCode',
                d.version_code,
                'channelName',
                C.name,
                'fileCount',
                (
                    SELECT
                        COUNT(*)
                    FROM
                        build_files
                    WHERE
                        plan_id = p.id
                        AND attempt = p.attempt
                )
            ) AS item
        FROM
            plans p
            JOIN release_descriptions d USING (id)
            JOIN channels C ON C.id = p.channel_id
        UNION ALL
        SELECT
            d.created_at,
            d.id,
            JSONB_BUILD_OBJECT(
                'id',
                d.id,
                'createdAt',
                d.created_at,
                'version',
                d.version,
                'channelName',
                C.name
            )
        FROM
            drafts d
            JOIN channels C ON C.id = d.channel_id
        ORDER BY
            created_at DESC,
            id DESC
        LIMIT
            4
    ),
    notices AS (
        SELECT
            COUNT(*) AS total,
            COUNT(*) FILTER (
                WHERE
                    STATE = 'published'
            ) AS published,
            COUNT(*) FILTER (
                WHERE
                    STATE = 'draft'
            ) AS drafts
        FROM
            announcements
        WHERE
            project_id = $1
    )
SELECT
    JSONB_BUILD_OBJECT(
        'organization_id',
        p.organization_id,
        'pendingReleases',
        (
            SELECT
                COUNT(*)
            FROM
                drafts
        ),
        'readyReleases',
        t.ready,
        'totalReleases',
        t.plans + (
            SELECT
                COUNT(*)
            FROM
                drafts
        ),
        'failedReleases',
        (
            SELECT
                COUNT(*)
            FROM
                latest
            WHERE
                state = 'failed'
        ),
        'totalArtifacts',
        t.files,
        'verifiedArtifacts',
        t.verified,
        'releases',
        array(
            SELECT
                item
            FROM
                recent
            ORDER BY
                created_at DESC,
                id DESC
        ),
        'announcements',
        array(
            SELECT
                JSONB_BUILD_OBJECT('id', a.id, 'title', l.title, 'state', a.state)
            FROM
                announcements a
                LEFT JOIN announcement_translations l ON a.id = l.announcement_id
                AND l.locale = p.default_locale
            WHERE
                a.project_id = $1
            ORDER BY
                a.created_at DESC,
                a.id DESC
            LIMIT
                4
        ),
        'totalAnnouncements',
        n.total,
        'published',
        n.published,
        'draftAnnouncements',
        n.drafts,
        'activeKeys',
        array(
            SELECT
                JSONB_BUILD_OBJECT(
                    'usage',
                    CASE USAGE
                        WHEN 'sparkle' THEN 'sparkle_feed'
                        WHEN 'archive' THEN 'sparkle_archive'
                        WHEN 'apt' THEN 'apt_repo'
                        WHEN 'rpm' THEN 'rpm_repo'
                        WHEN 'rpm-package' THEN 'rpm_package'
                    END,
                    'scheme',
                    scheme
                )
            FROM
                distribution_keys
            WHERE
                project_id = $1
                AND revoked_at IS NULL
                AND retired_at IS NULL
        ),
        'mirrors',
        array(
            SELECT
                JSONB_BUILD_OBJECT('enabled', enabled, 'required', required)
            FROM
                mirrors
            WHERE
                project_id = $1
        ),
        'publications',
        array(
            SELECT
                JSONB_BUILD_OBJECT('format', format, 'state', 'verified', 'validUntil', valid_until)
            FROM
                repository_snapshots
            WHERE
                project_id = $1
                AND is_current
            ORDER BY
                published_at DESC
        ),
        'packages',
        array(
            SELECT
                JSONB_BUILD_OBJECT('format', format, 'total', COUNT(*))
            FROM
                repository_packages
            WHERE
                project_id = $1
            GROUP BY
                format
        ),
        'latestSparklePublication',
        (
            SELECT
                JSONB_BUILD_OBJECT('state', 'verified', 'expiresAt', expires_at)
            FROM
                sparkle_publications
            WHERE
                project_id = $1
                AND is_current
            ORDER BY
                published_at DESC
            LIMIT
                1
        )
    )
FROM
    projects p
    CROSS JOIN notices n
    CROSS JOIN totals t
WHERE
    p.id = $1
    AND p.organization_id = $2
