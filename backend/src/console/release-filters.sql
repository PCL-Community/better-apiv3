SELECT
    c.id,
    c.name,
    $2
    AND COALESCE(
        policy.enabled
        AND policy.scheduled,
        FALSE
    ) AS scheduled,
    EXISTS (
        SELECT
        FROM
            release_plans p
        WHERE
            p.project_id = $1
            AND p.channel_id = c.id
            AND p.action = 'publish'
    )
    OR (
        $3
        AND EXISTS (
            SELECT
            FROM
                release_drafts d
            WHERE
                d.project_id = $1
                AND d.channel_id = c.id
        )
    ) AS visible,
    (
        $4::uuid IS NULL
        OR c.id = $4
    )
    AND EXISTS (
        SELECT
        FROM
            release_plans a
            JOIN release_plans p ON p.id = a.release_id
            JOIN release_descriptions d ON d.id = p.release_id
        WHERE
            a.project_id = $1
            AND a.channel_id = c.id
            AND a.state NOT IN ('cancelled', 'published', 'failed', 'uncertain')
            AND (
                $5 = ''
                OR STRPOS(LOWER(d.version), LOWER($5)) > 0
                OR (
                    (
                        $2
                        OR p.scheduled
                    )
                    AND STRPOS(p.commit_sha, LOWER($5)) > 0
                )
            )
    ) AS active
FROM
    channels c
    LEFT JOIN channel_policies policy ON policy.channel_id = c.id
WHERE
    c.project_id = $1
ORDER BY
    c.created_at,
    c.id
