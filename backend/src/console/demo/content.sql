INSERT INTO
    identities (github_id, login, display_name, email)
VALUES
    (72, 'preview-maintainer', '豊川 祥子', 'togawasakiko@preview.invalid'),
    (73, 'preview-editor', '若葉 睦', 'wakabamutsumi@preview.invalid'),
    (74, 'preview-viewer', '三角 初華', 'misumiuika@preview.invalid'),
    (75, 'preview-desktop', '八幡 海鈴', 'yahataumiri@preview.invalid'),
    (76, 'preview-l10n', '祐天寺 にゃむ', 'yutenjinyamu@preview.invalid'),
    (77, 'preview-archive', '柿本 広大', 'kakimotokoudai@preview.invalid');

UPDATE identities
SET
    display_name = '林澈',
    email = 'lin@preview.invalid'
WHERE
    github_id = 71;

INSERT INTO
    memberships (organization_id, identity_id, role, disabled)
SELECT
    o.id,
    i.id,
    m.role::access_role,
    i.github_id = 77
FROM
    organizations o
    CROSS JOIN (
        VALUES
            (72, 'maintainer'),
            (73, 'editor'),
            (74, 'viewer'),
            (75, 'maintainer'),
            (76, 'editor'),
            (77, 'viewer')
    ) AS m (id, role)
    JOIN identities i ON i.github_id = m.id
WHERE
    o.slug = 'pcl-lab';

INSERT INTO
    access_rules (organization_id, kind, role, github_id, org_slug, team_slug)
SELECT
    o.id,
    r.kind,
    r.role::access_role,
    r.github_id,
    r.org_slug,
    r.team_slug
FROM
    organizations o
    CROSS JOIN (
        VALUES
            ('github_org', 'viewer', NULL, 'pcl-preview', NULL),
            ('github_team', 'editor', NULL, 'pcl-preview', 'translators'),
            ('github_team', 'maintainer', NULL, 'pcl-preview', 'desktop'),
            ('github_user', 'maintainer', 72, NULL, NULL)
    ) AS r (kind, role, github_id, org_slug, team_slug)
WHERE
    o.slug = 'pcl-lab';

INSERT INTO
    access_grants (organization_id, identity_id, rule_id)
SELECT
    r.organization_id,
    i.id,
    r.id
FROM
    access_rules r
    JOIN identities i ON r.github_id = i.github_id
WHERE
    r.github_id = 72;

INSERT INTO
    projects (organization_id, name, slug, default_locale, locales)
SELECT
    id,
    p.name,
    p.slug,
    'zh-CN',
    ARRAY['zh-CN', 'zh-TW', 'en-US', 'ja-JP']
FROM
    organizations
    CROSS JOIN (
        VALUES
            ('PCL CE 启动器', 'pcl-ce'),
            ('PCL 诊断工具箱', 'toolkit'),
            ('Repository setup', 'guide')
    ) AS p (name, slug)
WHERE
    organizations.slug = 'pcl-lab';

DO $$
DECLARE
pid uuid := (SELECT id FROM projects WHERE slug = 'pcl-ce');
    item
uuid;
BEGIN
INSERT INTO announcements (project_id, state, pinned, published_at)
VALUES (pid, 'published', true, now() - interval '1 day') RETURNING id
INTO item;

INSERT INTO announcement_translations (announcement_id, locale, title, body_markdown, reviewed_at)
VALUES (item, 'zh-CN', '新版启动器现已发布',
        '这次更新缩短了首次加载游戏列表的时间。你可以在「设置」的「软件更新」中查看详细说明。',
        now()),
       (item, 'en-US', 'A faster start',
        'Your game list now loads faster. Open **Settings → Software Update** for details.',
        now()),
       (item, 'ja-JP', '起動時間を短縮しました',
        'ゲーム一覧の読み込みが速くなりました。',
        NULL);

INSERT INTO announcements (project_id, state, scope_platforms, published_at)
VALUES (pid, 'published', ARRAY['linux'], now() - interval '2 days') RETURNING id
INTO item;

INSERT INTO announcement_translations (announcement_id, locale, title, body_markdown, reviewed_at)
VALUES (item, 'zh-CN', 'Linux 软件源已开放',
        '在软件更新页面复制配置命令后，即可使用系统包管理器更新启动器。',
        now());

INSERT INTO announcements (project_id, starts_at)
VALUES (pid, now() + interval '1 day') RETURNING id
INTO item;

INSERT INTO announcement_translations (announcement_id, locale, title, body_markdown)
VALUES (item, 'zh-CN', '联机大厅维护预告',
        '维护期间将暂停创建新房间，已连接的游戏不受影响。');

INSERT INTO announcements (project_id, state, published_at)
VALUES (pid, 'archived', now() - interval '2 weeks') RETURNING id
INTO item;

INSERT INTO announcement_translations (announcement_id, locale, title, body_markdown)
VALUES (item, 'zh-CN', '新频道开放体验',
        '欢迎试用开发版，在软件更新页面选择 Nightly 即可。');

INSERT INTO announcements (project_id, state, published_at)
VALUES (pid, 'published', now() - interval '6 days') RETURNING id
INTO item;

INSERT INTO announcement_translations (announcement_id, locale, title, body_markdown, reviewed_at)
VALUES (item, 'zh-CN', '欢迎参与翻译',
        '如果你想帮助更多人使用启动器，欢迎参与界面和公告的翻译。',
        now()),
       (item, 'zh-TW', '歡迎參與翻譯',
        '如果你想幫助更多人使用啟動器，歡迎參與介面與公告的翻譯。',
        now());

INSERT INTO channels (project_id, slug, name)
VALUES (pid, 'stable', '稳定版'),
       (pid, 'beta', '测试版'),
       (pid, 'nightly', '每日构建'),
       (pid, 'canary', '小范围试用');

INSERT INTO lobby_services (project_id, slug, name, critical, maintenance, stale_after_seconds)
VALUES (pid, 'lobby', '联机大厅', true, false, 3600),
       (pid, 'auth', '身份验证', true, false, 3600),
       (pid, 'relay', '中继服务', false, true, 3600);

INSERT INTO mirrors (project_id, name, mode, public_url, priority, group_name, required, enabled)
VALUES (pid, 'Download CDN', 'http', 'https://download.example.invalid/releases/',
        10, 'global', false, true),
       (pid, 'Mirror 2', 'http', 'https://mirror.example.invalid/releases/',
        20, 'global', false, false);

INSERT INTO release_counters (project_id, manual_code, mac_build)
VALUES (pid, 525, 526);

INSERT INTO release_devices (project_id, identity_id, label, spki, fingerprint, revoked_at)
SELECT pid, id, 'Preview device', 'demo', encode(sha256('preview'::bytea), 'hex'), now()
FROM identities
WHERE github_id = 71;
END $$;
