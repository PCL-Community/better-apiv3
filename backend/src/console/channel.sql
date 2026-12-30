SELECT
    JSONB_BUILD_OBJECT(
        'orgId',
        p.organization_id,
        'organization',
        o.slug,
        'project',
        p.slug,
        'members',
        array(
            SELECT
                JSONB_BUILD_OBJECT('id', i.github_id, 'login', i.login)
            FROM
                identities i
                JOIN organization_access a ON i.id = a.identity_id
            WHERE
                $2
                AND a.organization_id = p.organization_id
                AND a.effective >= 'maintainer'
            ORDER BY
                i.login
        ),
        'targets',
        array(
            SELECT
                JSONB_BUILD_OBJECT('id', id, 'platform', platform, 'arch', arch, 'packageFormat', package_format)
            FROM
                project_targets
            WHERE
                project_id = p.id
                AND delivery = 'direct'
            ORDER BY
                platform,
                arch,
                package_format
        ),
        'heads',
        array(
            SELECT
                JSONB_BUILD_OBJECT(
                    'channelId',
                    h.channel_id,
                    'releaseId',
                    h.release_id,
                    'paused',
                    h.action = 'pause',
                    'version',
                    d.version,
                    'publishedAt',
                    d.published_at
                )
            FROM
                channel_heads h
                JOIN release_descriptions d ON d.id = h.release_id
            WHERE
                h.project_id = p.id
        ),
        'status',
        (
            SELECT
                JSONB_OBJECT_AGG(
                    c.id,
                    JSONB_BUILD_OBJECT(
                        'busy',
                        EXISTS (
                            SELECT
                            FROM
                                release_plans r
                            WHERE
                                r.channel_id = c.id
                                AND r.state NOT IN ('published', 'cancelled', 'failed')
                        ),
                        'versionRule',
                        COALESCE(cp.version_rule, 'custom'),
                        'lastCommit',
                        (
                            SELECT
                                r.commit_sha
                            FROM
                                release_plans r
                            WHERE
                                r.channel_id = c.id
                                AND r.action = 'publish'
                                AND r.state = 'published'
                            ORDER BY
                                r.published_at DESC
                            LIMIT
                                1
                        ),
                        'hashes',
                        (
                            SELECT
                                JSONB_OBJECT_AGG(k.key_id, k.token_digest)
                            FROM
                                signing_identities k
                            WHERE
                                $2
                                AND k.channel_id = C.id
                                AND k.epoch = (cp.settings ->> 'epoch')::bigint
                        )
                    )
                )
            FROM
                channels c
                LEFT JOIN channel_policies cp ON cp.channel_id = c.id
            WHERE
                c.project_id = p.id
        ),
        'devices',
        (
            SELECT
                JSONB_OBJECT_AGG(d.id, JSONB_BUILD_OBJECT('spki', d.spki, 'githubId', u.github_id))
            FROM
                release_devices d
                JOIN identities u ON u.id = d.identity_id
            WHERE
                d.project_id = p.id
                AND d.revoked_at IS NULL
        )
    )
FROM
    projects p
    JOIN organizations o ON p.organization_id = o.id
WHERE
    p.id = $1
