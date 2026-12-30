mod common;

use apiv3::{
    config::Config,
    retention,
    storage::{Object, Store},
};
use std::collections::HashSet;
use uuid::Uuid;

#[tokio::test]
#[ignore = "PostgreSQL"]
async fn retained_nightlies_inflight_uploads_packages_and_failed_deletes() {
    let (_, pool) = common::setup().await;
    let root = tempfile::tempdir().unwrap();
    let store = Store::new(&Config {
        object_root: Some(root.path().to_owned()),
        ..Default::default()
    })
    .unwrap()
    .unwrap();
    let db = pool.get().await.unwrap();

    db.batch_execute(
        r#"
            INSERT INTO organizations (slug) VALUES ('test');
            INSERT INTO projects (organization_id, slug) SELECT id, 'editor' FROM organizations;
            INSERT INTO channels (project_id, slug) SELECT id, 'nightly' FROM projects;
            INSERT INTO release_sources (project_id, repository_id, profile)
            SELECT id, 1, '{}'
            FROM projects;

            INSERT INTO channel_policies (project_id, channel_id, settings, enabled, scheduled)
            SELECT project_id, id, '{"retention":2}', true, true
            FROM channels;

            INSERT INTO release_descriptions (
                id, project_id, version, version_code, published_at, github_published_at
            )
            SELECT gen_random_uuid(), id, 'nightly.' || n, n,
                   CASE WHEN n <= 9 THEN now() - make_interval(days => 15 - n) END,
                   CASE WHEN n = 12 THEN now() END
            FROM projects
            CROSS JOIN generate_series(1, 14) n;

            INSERT INTO release_plans (
                id, project_id, channel_id, release_id, state, approval, policy_revision,
                source_revision, config, commit_sha, scheduled, repository_id, published_at
            )
            SELECT r.id, project_id, c.id, r.id,
                   CASE
                       WHEN version_code <= 9 THEN 'published'
                       WHEN version_code = 11 THEN 'cancelled'
                       ELSE 'failed'
                   END,
                   convert_to(jsonb_build_object(
                       'expiresAt', now() + CASE
                           WHEN version_code = 11 THEN interval '1 day'
                           ELSE interval '-1 day'
                       END
                   )::text, 'UTF8'),
                   1, 1, '{"policy":{"github":false}}', lpad(version_code::text, 40, '0'),
                   true, 1, r.published_at
            FROM release_descriptions r
            JOIN channels c USING (project_id);

            INSERT INTO build_attempts (plan_id, attempt) SELECT id, 1 FROM release_plans;

            INSERT INTO storage_objects (id, project_id, digest, bytes, state)
            SELECT id, project_id, encode(sha256(version::bytea), 'hex'), length(version),
                   'ready'
            FROM release_descriptions;

            INSERT INTO object_refs (project_id, ref_key, object_id)
            SELECT project_id, 'build:' || id || ':1:test', id
            FROM release_plans;

            INSERT INTO build_files (
                project_id, plan_id, attempt, name, object_id, metadata, origin
            )
            SELECT project_id, id, 1, 'test', id, 'data', '{}'
            FROM release_plans;

            INSERT INTO published_objects (project_id, channel_id, release_id, object_id, name)
            SELECT project_id, channel_id, id, id, 'test'
            FROM release_plans
            WHERE state = 'published';

            INSERT INTO release_indexes (project_id, channel_id, release_id, body, published_at)
            SELECT project_id, channel_id, id, id::text::bytea, published_at
            FROM release_plans
            WHERE state = 'published';

            INSERT INTO signed_heads (
                project_id, channel_id, epoch, sequence, policy_version, action, release_id,
                index_digest, envelope
            )
            SELECT project_id, channel_id, 1, version_code, 1, 'publish', release_id, digest,
                   convert_to(jsonb_build_object(
                       'payload', encode(convert_to(jsonb_build_object(
                           'expiresAt', now() + CASE
                               WHEN version_code = 2 THEN interval '1 hour'
                               ELSE interval '-1 hour'
                           END
                       )::text, 'UTF8'), 'base64')
                   )::text, 'UTF8')
            FROM release_indexes i
            JOIN release_descriptions d USING (project_id)
            WHERE i.release_id = d.id;

            INSERT INTO active_heads (project_id, channel_id, epoch, sequence)
            SELECT project_id, id, 1, 1
            FROM channels;

            INSERT INTO sparkle_feeds (project_id, title) SELECT id, 'Feed' FROM projects;

            INSERT INTO sparkle_publications (
                project_id, channel_id, release_id, arch, package_format, revision, kind, xml,
                mldsa, rsa, expires_at
            )
            SELECT project_id, c.id, r.id, 'x64', 'macos-app', 1, 'release', 'xml',
                   repeat('a', 4627)::bytea, repeat('b', 512)::bytea, now() + interval '1 day'
            FROM release_descriptions r
            JOIN channels c USING (project_id)
            WHERE version_code = 3;

            INSERT INTO storage_reservations (
                id, project_id, plan_id, digest, bytes, ref_key, expires_at
            )
            SELECT gen_random_uuid(), project_id, d.id, o.digest, 1, 'upload',
                   now() + interval '1 hour'
            FROM release_descriptions d
            JOIN storage_objects o USING (id, project_id)
            WHERE version_code = 4;

            INSERT INTO mirrors (
                project_id, name, mode, public_url, priority, group_name, required
            )
            SELECT id, 'mirror', 'http', 'https://example.org', 1, 'a', true
            FROM projects;

            INSERT INTO jobs (
                organization_id, project_id, kind, task_key, priority, payload, max_attempts
            )
            SELECT organization_id, id, 'mirror', 'mirror', 1, '{}', 2
            FROM projects;

            INSERT INTO mirror_files (project_id, mirror_id, object_id, generation, job_id)
            SELECT project_id, m.id, r.id, 1, j.id
            FROM release_descriptions r
            JOIN mirrors m USING (project_id)
            JOIN jobs j USING (project_id)
            WHERE version_code = 5;

            INSERT INTO object_refs (project_id, ref_key, object_id)
            SELECT project_id, 'other', id
            FROM release_descriptions
            WHERE version_code = 6;

            INSERT INTO release_effects (plan_id, name, state)
            SELECT id, 'prepare', 'uncertain'
            FROM release_descriptions
            WHERE version_code = 13;

            INSERT INTO package_repositories (project_id, format, enabled)
            SELECT id, 'apt', true
            FROM projects;

            INSERT INTO distribution_settings (project_id, settings)
            SELECT id, '{"apt":{"keepSnapshots":2}}'
            FROM projects;

            INSERT INTO repository_snapshots (
                id, project_id, channel_id, format, arch, published_at, verified_at,
                is_current, retain_until, valid_until
            )
            SELECT d.id, project_id, c.id, 'apt', 'all', d.published_at, d.published_at,
                   version_code = 9,
                   CASE WHEN version_code <> 9 THEN now() - interval '1 day' END,
                   now() - interval '1 day'
            FROM release_descriptions d
            JOIN channels c USING (project_id)
            WHERE version_code BETWEEN 7 AND 9;

            INSERT INTO repository_packages (
                project_id, format, path, sha256, size_bytes, verified_at, object_id,
                package_name, package_version, native_arch
            )
            SELECT project_id, 'apt', d.version, o.digest, o.bytes, now(), o.id, 'app',
                   d.version, 'amd64'
            FROM storage_objects o
            JOIN release_descriptions d USING (id, project_id)
            WHERE version_code IN (7, 14);

            INSERT INTO repository_snapshot_packages (
                snapshot_id, project_id, format, path, release_id
            )
            SELECT s.id, s.project_id, 'apt', p.path, p.object_id
            FROM repository_snapshots s
            JOIN repository_packages p USING (project_id)
            WHERE p.path = 'nightly.14' OR s.id = p.object_id;

            INSERT INTO object_refs (project_id, ref_key, object_id)
            SELECT project_id, 'repository:' || snapshot_id || ':' || path, release_id
            FROM repository_snapshot_packages;
        "#,
    )
    .await
    .unwrap();

    let mut id = vec![Uuid::nil()];

    for row in db
        .query(
            "SELECT o.*, r.version
             FROM storage_objects o
             JOIN release_descriptions r USING (id)
             ORDER BY version_code",
            &[],
        )
        .await
        .unwrap()
    {
        let obj = Object::read(&row);
        id.push(obj.id);
        let file = root.path().join(obj.key());
        std::fs::create_dir_all(file.parent().unwrap()).unwrap();
        std::fs::write(file, row.get::<_, &str>("version")).unwrap();
    }

    let run = async |apply| retention::run(&pool, &store, apply).await.unwrap();

    for apply in [false, true] {
        let report = run(apply).await;
        assert_eq!(report.snapshots, [id[7]]);
        assert_eq!(
            report.nightlies.into_iter().collect::<HashSet<_>>(),
            HashSet::from([id[6], id[7], id[10]])
        );

        assert_eq!(
            report.grace_period.into_iter().collect::<HashSet<_>>(),
            HashSet::from([id[7], id[10]])
        );
        assert!(report.candidates.is_empty());

        assert_eq!(
            db.query_one("SELECT count(*) FROM release_plans WHERE NOT retained", &[])
                .await
                .unwrap()
                .get::<_, i64>(0),
            if apply { 3 } else { 0 }
        );
    }

    db.execute(
        "UPDATE storage_objects SET touched_at = now() - interval '3 days'",
        &[],
    )
    .await
    .unwrap();

    let bad = Object::read(
        &db.query_one("SELECT * FROM storage_objects WHERE id = $1", &[&id[10]])
            .await
            .unwrap(),
    );
    let path = root.path().join(bad.key());
    std::fs::remove_file(&path).unwrap();
    std::fs::create_dir(&path).unwrap();

    let report = run(true).await;
    assert!(report.nightlies.is_empty());
    assert_eq!(report.failed, [id[10]]);
    assert_eq!(report.deleted, [id[7]]);

    std::fs::remove_dir(&path).unwrap();
    assert_eq!(run(true).await.deleted, [id[10]]);
    assert!(run(true).await.candidates.is_empty());
    assert!(store.reconcile(&pool).await.unwrap().is_empty());
}
