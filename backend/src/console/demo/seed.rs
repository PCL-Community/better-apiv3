use super::{github::COMMIT, keys};
use crate::{
    access,
    publication::{
        delivery::{self, Feed, Repository, Settings},
        wire::Index,
    },
    release::{
        github::{Connection, Git},
        model::{Approval, Policy, Schedule, Snapshot, Source},
        settings, sha,
    },
};
use anyhow::Result;
use chrono::{Duration, Utc};
use deadpool_postgres::Pool;
use serde_json::json;
use tokio_postgres::Transaction;
use uuid::Uuid;

pub struct Projects {
    pub actor: Uuid,
    pub org: Uuid,
    pub main: Uuid,
    pub guide: Uuid,
    pub toolkit: Uuid,
}

pub async fn initialize(db: &Pool, git: &Git) -> Result<Projects> {
    let mut conn = db.get().await?;
    let actor = conn
        .query_one(
            "INSERT INTO identities (github_id, login)
             VALUES (71, 'preview-owner')
             ON CONFLICT (github_id) DO UPDATE SET login = EXCLUDED.login
             RETURNING id",
            &[],
        )
        .await?
        .get(0);

    let org = match conn
        .query_opt("SELECT id FROM organizations WHERE slug = 'pcl-lab'", &[])
        .await?
    {
        Some(row) => row.get(0),
        None => access::bootstrap_owner(db, 71, "pcl-lab", "PCL 社区（本机演示）").await?,
    };

    let tx = conn.transaction().await?;

    if tx
        .query_opt(
            "SELECT FROM projects WHERE organization_id = $1 AND slug = 'pcl-ce'",
            &[&org],
        )
        .await?
        .is_none()
    {
        let source = git
            .inspect(
                &Connection {
                    repository: "pcl-preview/pcl-ce".into(),
                    branch: "main".into(),
                    github: true,
                },
                71,
            )
            .await?;

        tx.batch_execute(include_str!("content.sql")).await?;

        let main = tx
            .query_one(
                "SELECT id FROM projects WHERE slug = 'pcl-ce' AND organization_id = $1",
                &[&org],
            )
            .await?
            .get(0);

        settings::bind(&tx, main, 0, &source).await?;
        distribution(&tx, main).await?;
        keys::distribution(&tx, main).await?;

        for row in tx
            .query(
                "SELECT id, slug FROM channels WHERE project_id = $1 AND slug <> 'canary'",
                &[&main],
            )
            .await?
        {
            let id = row.get(0);
            let slug = row.get(1);
            history(&tx, &source, org, main, id, slug).await?;
        }

        tx.execute(
            "INSERT INTO release_drafts (
                 id, project_id, channel_id, version, version_code, translations, creator
             )
             SELECT
                 gen_random_uuid(), $1, id,
                 CASE WHEN slug = 'stable' THEN '2.16.0' ELSE '2.16.0-beta.2' END,
                 CASE WHEN slug = 'stable' THEN 527 ELSE 526 END,
                 $2, $3
             FROM channels
             WHERE project_id = $1 AND slug IN ('stable', 'beta')",
            &[
                &main,
                &json!({
                    "zh-CN": "新版整合包管理页面支持按游戏版本筛选。",
                    "en-US": "Filter modpacks by game version."
                }),
                &actor,
            ],
        )
        .await?;
    }

    let row = tx
        .query_one(
            "SELECT
                 (SELECT id FROM projects WHERE organization_id = $1 AND slug = 'pcl-ce'),
                 (SELECT id FROM projects WHERE organization_id = $1 AND slug = 'guide'),
                 (SELECT id FROM projects WHERE organization_id = $1 AND slug = 'toolkit')",
            &[&org],
        )
        .await?;

    let projects = Projects {
        actor,
        org,
        main: row.try_get(0)?,
        guide: row.try_get(1)?,
        toolkit: row.try_get(2)?,
    };

    tx.commit().await?;
    Ok(projects)
}

async fn distribution(tx: &Transaction<'_>, project: Uuid) -> Result<()> {
    let repo = Repository {
        enabled: true,
        label: "PCL Preview".into(),
        origin: Some("pcl-ce".into()),
        require_package_sig: true,
        component: "main".into(),
        package_names: vec!["pcl-ce".into()],
        valid_hours: 168,
        retain_days: 14,
        keep_snapshots: 10,
        max_versions: 3,
    };

    let settings = Settings {
        apt: Some(repo.clone()),
        rpm: Some(repo),
        sparkle: Some(Feed {
            enabled: true,
            title: "PCL CE for macOS".into(),
            description: "PCL CE updates".into(),
            language: "zh-CN".into(),
            link: None,
            enclosure_base_url: None,
            bundle_identifier: "invalid.example.pcl".into(),
            minimum_system_version: Some("13.0".into()),
            maximum_system_version: None,
            apple_team_id: None,
            critical_update: false,
            rollout_seconds: Some(86400),
            inline_notes: true,
            mirrors: false,
        }),
    };

    delivery::save(tx, project, 0, Some(&settings), None).await?;
    Ok(())
}

async fn history(
    tx: &Transaction<'_>,
    source: &Source,
    org: Uuid,
    project: Uuid,
    channel: Uuid,
    slug: &str,
) -> Result<()> {
    let nightly = slug == "nightly";
    let stable = slug == "stable";

    let policy = Policy {
        enabled: true,
        epoch: 1,
        policy_version: 1,
        lifetime_hours: 48,
        renew_hours: 12,
        retention: 30,
        targets: source.descriptor.targets(),
        repositories: if stable {
            source.descriptor.repositories()
        } else {
            vec![]
        },
        sparkle: stable,
        mirrors: false,
        github: !nightly,
        prerelease: slug == "beta",
        follow_ups: Default::default(),
        schedule: nightly.then(|| Schedule {
            cron: "0 2 * * *".into(),
            timezone: "Asia/Shanghai".into(),
            suffix: "nightly".into(),
        }),
    };

    settings::policy(tx, project, channel, 0, &policy).await?;

    let keys = keys::Pair::generate().await?;
    keys.enroll(tx, project, channel).await?;

    let snapshot = Snapshot {
        source: source.clone(),
        delivery: delivery::load(tx, project).await?.1.for_policy(&policy),
        policy,
        source_revision: 1,
        policy_revision: 1,
        settings_revision: 1,
    };

    let series = Series {
        org,
        project,
        channel,
        slug,
        keys,
        snapshot,
    };

    let mut releases = Vec::new();

    if stable {
        for (i, version) in [
            "2.13.0", "2.13.1", "2.13.2", "2.14.0", "2.14.1", "2.14.2", "2.15.0",
        ]
        .into_iter()
        .enumerate()
        {
            releases.push((
                version,
                517 + i as i32,
                517 + i as i32,
                168 * (8 - i as i64),
                "改善了游戏实例的启动体验。",
                "Improved the game launch experience.",
                "published",
            ));
        }

        releases.push((
            "2.15.2",
            526,
            527,
            18,
            "调整了下载队列。",
            "Revised the download queue.",
            "cancelled",
        ));
    } else if nightly {
        releases.push((
            "2.15.1-nightly.62d88b0549d1",
            524,
            525,
            8,
            "同步上游更改。",
            "Sync upstream changes.",
            "failed",
        ));
    } else {
        releases.push((
            "2.16.0-beta.0",
            525,
            525,
            36,
            "改进了整合包筛选。",
            "Filter modpacks.",
            "failed",
        ));
    }

    let current = match slug {
        "stable" => (
            "2.15.1",
            524,
            524,
            72,
            "启动器打开得更快了。即使安装了很多游戏实例，切换版本时也能保持流畅。",
            "Your game list loads faster, even with hundreds of installations.",
            "published",
        ),
        "beta" => (
            "2.16.0-beta.1",
            525,
            525,
            24,
            "整合包页面新增游戏版本筛选。",
            "Filter modpacks by game version.",
            "published",
        ),
        _ => (
            "2.15.1-nightly.d43a12b7b931",
            524,
            526,
            3,
            "修复了切换配置后实例列表没有刷新的问题。",
            "Refresh the instance list after switching profiles.",
            "published",
        ),
    };

    releases.push(current);

    for (version, code, build, hours, zh, en, state) in releases {
        series
            .add(
                tx,
                Entry {
                    version,
                    code,
                    build,
                    hours,
                    zh,
                    en,
                    state,
                    active: (stable || nightly) && version == current.0,
                },
            )
            .await?;
    }

    Ok(())
}

struct Series<'a> {
    org: Uuid,
    project: Uuid,
    channel: Uuid,
    slug: &'a str,
    keys: keys::Pair,
    snapshot: Snapshot,
}

struct Entry<'a> {
    version: &'a str,
    code: i32,
    build: i32,
    hours: i64,
    zh: &'a str,
    en: &'a str,
    state: &'a str,
    active: bool,
}

impl Series<'_> {
    async fn add(&self, tx: &Transaction<'_>, entry: Entry<'_>) -> Result<()> {
        let Entry {
            version,
            code,
            build,
            hours,
            zh,
            en,
            state,
            active,
        } = entry;

        let (org, project, channel, slug) = (self.org, self.project, self.channel, self.slug);
        let nightly = self.slug == "nightly";
        let source = &self.snapshot.source;

        let published = Utc::now() - Duration::hours(hours);
        let id = Uuid::new_v4();
        let snapshot = self.snapshot.clone();

        let a = Approval {
            id,
            org_id: org,
            organization: "pcl-lab".into(),
            project_id: project,
            project: "pcl-ce".into(),
            channel_id: channel,
            channel: slug.into(),
            repository_id: source.repository_id,
            repository: source.repository.clone(),
            branch: "main".into(),
            commit: if nightly {
                if active {
                    COMMIT.into()
                } else {
                    format!(
                        "{}{}",
                        version.split('.').next_back().unwrap(),
                        &sha(version.as_bytes())[12..40]
                    )
                }
            } else {
                sha(version.as_bytes())[..40].into()
            },
            workflow: "publish.yml".into(),
            version: version.into(),
            version_code: code,
            mac_build_number: Some(build),
            draft_revision: None,
            baseline_release: None,
            translations: [("zh-CN".into(), zh.into()), ("en-US".into(), en.into())].into(),
            changes: zh.into(),
            snapshot,
            issued_at: published - Duration::minutes(8),
            expires_at: published + Duration::hours(2),
        };

        tx.execute(
            "INSERT INTO release_descriptions (
                 id, project_id, version, version_code, published_at, github_published_at
             )
             VALUES ($1, $2, $3, $4, $5, $6)",
            &[
                &id,
                &project,
                &version,
                &code,
                &(state == "published").then_some(published),
                &(!nightly && state == "published").then_some(published),
            ],
        )
        .await?;

        tx.execute(
            "INSERT INTO release_notes (release_id, locale, markdown)
             VALUES ($1, 'zh-CN', $2), ($1, 'en-US', $3)",
            &[&id, &zh, &en],
        )
        .await?;

        let index = serde_json::to_vec(&Index::new(&a))?;
        if state == "published" {
            tx.execute(
                "INSERT INTO release_indexes (
                     project_id, channel_id, release_id, body, published_at
                 )
                 VALUES ($1, $2, $3, $4, $5)",
                &[&project, &channel, &id, &index, &published],
            )
            .await?;
        }

        tx.execute(
            "INSERT INTO release_plans (
                 id, project_id, channel_id, release_id, state, approval, policy_revision,
                 source_revision, config, commit_sha, scheduled, repository_id, created_at,
                 updated_at, published_at, approved_by, device_id, approval_sig, access_version
             )
             SELECT
                 $1, $2, $3, $1, $11, $4, 1, 1, $5, $6, $7, $8, $9, $10,
                 CASE WHEN $11 = 'published' THEN $10::timestamptz END,
                 CASE WHEN NOT $7 THEN identity_id END,
                 CASE WHEN NOT $7 THEN id END,
                 CASE WHEN NOT $7 THEN 'demo'::bytea END,
                 CASE WHEN NOT $7 THEN 1 END
             FROM release_devices
             WHERE project_id = $2",
            &[
                &id,
                &project,
                &channel,
                &serde_json::to_vec(&a)?,
                &json!(a.snapshot),
                &a.commit,
                &nightly,
                &source.repository_id,
                &a.issued_at,
                &published,
                &state,
            ],
        )
        .await?;

        tx.execute(
            "UPDATE plan_events SET created_at = $2 WHERE plan_id = $1",
            &[&id, &published],
        )
        .await?;

        tx.execute(
            "INSERT INTO build_attempts (
                 plan_id, attempt, dispatched_at, completed_at, conclusion
             )
             VALUES ($1, 1, $2, $3, $4)",
            &[
                &id,
                &a.issued_at,
                &published,
                &match state {
                    "published" => "success",
                    "failed" => "failure",
                    _ => "cancelled",
                },
            ],
        )
        .await?;

        if state != "published" {
            if state == "failed" {
                tx.execute(
                    "UPDATE release_plans
                     SET failure_stage = 'building', error_code = 'BUILD_FAILED'
                     WHERE id = $1",
                    &[&id],
                )
                .await?;
            }

            return Ok(());
        }

        for target in &a.snapshot.policy.targets {
            let name = format!(
                "PCL-CE-{version}-{}-{}.{}",
                target.platform,
                target.arch,
                match target.platform.as_str() {
                    "windows" => "exe",
                    "linux" => "tar.gz",
                    _ => "zip",
                }
            );

            let object: Uuid = tx
                .query_one(
                    "INSERT INTO storage_objects (project_id, digest, bytes, state)
                     VALUES ($1, $2, 87654321, 'ready')
                     RETURNING id",
                    &[&project, &sha(name.as_bytes())],
                )
                .await?
                .get(0);

            tx.execute(
                "INSERT INTO build_files (
                     plan_id, attempt, project_id, name, object_id, metadata, origin
                 )
                 VALUES ($1, 1, $2, $3, $4, '{}', '{}')",
                &[&id, &project, &name, &object],
            )
            .await?;
        }

        if active {
            self.keys.activate(tx, &a, &index).await?;

            if !nightly {
                samples(tx, &a, published).await?;
            }
        }

        Ok(())
    }
}

async fn samples(tx: &Transaction<'_>, a: &Approval, at: chrono::DateTime<Utc>) -> Result<()> {
    let project = a.project_id;
    let channel = a.channel_id;
    let id = a.id;

    for arch in ["x64", "arm64"] {
        let body = format!("<rss><channel><title>Preview {arch}</title></channel></rss>");

        tx.execute(
            "INSERT INTO sparkle_publications (
                 project_id, channel_id, release_id, arch, package_format, revision, kind, xml,
                 mldsa, rsa, expires_at, verified_at, published_at,
                 is_current, plan_id, build_number
             )
             VALUES (
                 $1, $2, $3, $4, 'macos-app', 1, 'release', $5, repeat('0', 4627)::bytea,
                 repeat('0', 512)::bytea, now() + interval '2 days', $6, $6, true, $3, $7
             )",
            &[
                &project,
                &channel,
                &id,
                &arch,
                &body.as_bytes(),
                &at,
                &a.mac_build_number,
            ],
        )
        .await?;
    }

    for (format, arch, arches) in [
        ("apt", "all", &["amd64", "arm64"][..]),
        ("rpm", "x86_64", &["x86_64"][..]),
        ("rpm", "aarch64", &["aarch64"][..]),
    ] {
        let snapshot: Uuid = tx
            .query_one(
                "INSERT INTO repository_snapshots (
                     project_id, channel_id, format, arch, verified_at, published_at, is_current,
                     valid_until, plan_id
                 )
                 VALUES ($1, $2, $3, $4, $5, $5, true, now() + interval '7 days', $6)
                 RETURNING id",
                &[&project, &channel, &format, &arch, &at, &id],
            )
            .await?
            .get(0);

        for native in arches {
            let path = if format == "apt" {
                format!("pool/main/p/pcl-ce/pcl-ce_2.15.1-1_{native}.deb")
            } else {
                format!("Packages/pcl-ce-2.15.1-1.{native}.rpm")
            };
            let hash = sha(path.as_bytes());

            tx.execute(
                "WITH added AS (
                     INSERT INTO storage_objects (project_id, digest, bytes, state)
                     VALUES ($1, $2, 87000000, 'ready')
                     RETURNING id, bytes
                 )
                 INSERT INTO repository_packages (
                     project_id, format, path, sha256, size_bytes, verified_at,
                     object_id, package_name, package_version, native_arch
                 )
                 SELECT $1, $3, $4, $2, bytes, $5, id, 'pcl-ce', '2.15.1-1', $6
                 FROM added",
                &[&project, &hash, &format, &path, &at, &native],
            )
            .await?;

            tx.execute(
                "INSERT INTO repository_snapshot_packages (
                     snapshot_id, project_id, format, path, release_id
                 )
                 VALUES ($1, $2, $3, $4, $5)",
                &[&snapshot, &project, &format, &path, &id],
            )
            .await?;
        }
    }

    Ok(())
}
