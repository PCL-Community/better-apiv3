mod common;

use axum::{
    Router,
    body::{Body, to_bytes},
    http::{HeaderMap, Request},
};
use deadpool_postgres::Pool;
use sha2::{Digest, Sha256, Sha512};
use tower::ServiceExt;

const BASE: &str = "/v3/lab/desktop";
const RELEASE: &str = "11111111-1111-4111-8111-111111111111";

const SEED: &str = "
                       INSERT INTO organizations (slug) VALUES ('lab');
                       INSERT INTO projects (organization_id, slug)
                       SELECT id, 'desktop'
                       FROM organizations
                       WHERE slug = 'lab';
                       INSERT INTO channels (project_id, slug)
                       SELECT id, 'stable'
                       FROM projects
                       WHERE slug = 'desktop';";

async fn fetch(app: &Router, url: &str, etag: Option<&str>, status: u16) -> (HeaderMap, Vec<u8>) {
    let mut request = Request::get(format!("{BASE}/{url}"));

    if let Some(tag) = etag {
        request = request.header("if-none-match", tag);
    }

    let response = app
        .clone()
        .oneshot(request.body(Body::empty()).unwrap())
        .await
        .unwrap();
    let (parts, body) = response.into_parts();
    let data = to_bytes(body, 4 << 20).await.unwrap().to_vec();

    assert_eq!(
        parts.status,
        status,
        "GET {url}: {}",
        String::from_utf8_lossy(&data)
    );

    (parts.headers, data)
}

async fn ok(app: &Router, url: &str) -> Vec<u8> {
    fetch(app, url, None, 200).await.1
}

async fn missing(app: &Router, url: &str, reason: &str) {
    let (_, body) = fetch(app, url, Some("*"), 404).await;
    assert_eq!(
        serde_json::from_slice::<serde_json::Value>(&body).unwrap()["code"],
        reason
    );
}

async fn seed_sparkle(pool: &Pool) {
    let db = pool.get().await.unwrap();
    db.batch_execute(SEED).await.unwrap();

    db.batch_execute(
        "INSERT INTO sparkle_feeds
         SELECT id, true, 'Updates' FROM projects WHERE slug = 'desktop';

         INSERT INTO release_descriptions (id, project_id, version, version_code)
         SELECT '11111111-1111-4111-8111-111111111111', id, '1.0', 1
         FROM sparkle_feeds f
         JOIN projects p ON p.id = f.project_id;

         INSERT INTO release_notes VALUES (
             '11111111-1111-4111-8111-111111111111', 'en-US',
             '<summary>Brief</summary>\n\n## Full\n\n<script>forbidden</script>'
         );

         INSERT INTO sparkle_publications (
             project_id, channel_id, release_id, arch, package_format,
             revision, kind, xml, mldsa, rsa, expires_at, verified_at
         )
         SELECT c.project_id, c.id, r.id, 'arm64', 'macos-app', 1, 'release', '<rss />',
                repeat('m', 4627)::bytea, repeat('r', 512)::bytea,
                now() + interval '24 hours', now()
         FROM channels c
         JOIN release_descriptions r ON r.project_id = c.project_id;",
    )
    .await
    .unwrap();
}

#[tokio::test]
#[ignore = "requires APIV3_TEST_DATABASE_URL"]
async fn sparkle_release_scope_pinning_signatures_and_expiry() {
    let (app, pool) = common::setup().await;
    seed_sparkle(&pool).await;
    let db = pool.get().await.unwrap();

    let digest = hex::encode(Sha256::digest(b"<rss />"));
    let endpoint = "sparkle/stable/appcast.xml";
    let pinned = format!("sparkle/publications/{digest}.xml");
    let query = format!("{endpoint}?arch=arm64&package_format=macos-app&release_id={RELEASE}");
    let notes = format!("sparkle/notes/{RELEASE}/en_us.html");

    missing(&app, endpoint, "NO_DEPLOYMENT").await;
    missing(&app, &pinned, "MANIFEST_NOT_FOUND").await;
    missing(&app, &notes, "RELEASE_NOT_PUBLIC").await;

    db.batch_execute("UPDATE sparkle_publications SET published_at = now(), is_current = true")
        .await
        .unwrap();

    let (h, data) = fetch(&app, &query, None, 200).await;
    assert_eq!(data, b"<rss />");
    assert_eq!(ok(&app, endpoint).await, data);
    assert_eq!(h["etag"], format!("\"{digest}\""));
    assert_eq!(ok(&app, &pinned).await, data);

    for (suffix, bytes) in [("mldsa", vec![b'm'; 4627]), ("rsa", vec![b'r'; 512])] {
        let file = format!("{pinned}.{suffix}");

        assert!(
            h["link"]
                .to_str()
                .unwrap()
                .contains(&format!("<{BASE}/{file}>; rel=\"signature\""))
        );

        assert_eq!(ok(&app, &file).await, bytes);
    }

    let (revalidated, empty) = fetch(&app, &query, Some(&format!("W/\"{digest}\"")), 304).await;
    assert!(empty.is_empty());
    assert_eq!(revalidated["link"], h["link"]);
    assert_eq!(revalidated["content-digest"], h["content-digest"]);

    missing(&app, &format!("{endpoint}?arch=x64"), "NO_DEPLOYMENT").await;

    missing(
        &app,
        &format!("{endpoint}?release_id=22222222-2222-4222-8222-222222222222"),
        "NO_DEPLOYMENT",
    )
    .await;

    fetch(&app, &format!("{endpoint}?arch=amd64"), None, 400).await;

    let (headers, html) = fetch(&app, &notes, None, 200).await;
    assert_eq!(headers["content-language"], "en-US");

    assert!(
        headers["content-security-policy"]
            .to_str()
            .unwrap()
            .contains("default-src 'none'")
    );

    let html = String::from_utf8(html).unwrap();
    assert!(
        html.contains("<h2>Full</h2>") && !html.contains("Brief") && !html.contains("<script>")
    );

    missing(
        &app,
        &format!("sparkle/notes/{RELEASE}/fr.html"),
        "RELEASE_NOTES_NOT_FOUND",
    )
    .await;

    db.batch_execute("UPDATE sparkle_publications SET expires_at = now()")
        .await
        .unwrap();
    missing(&app, endpoint, "NO_DEPLOYMENT").await;
    assert_eq!(ok(&app, &pinned).await, data);
    db.batch_execute("UPDATE projects SET visibility = 'private'")
        .await
        .unwrap();
    missing(&app, &pinned, "PROJECT_NOT_FOUND").await;
    missing(&app, &notes, "PROJECT_NOT_FOUND").await;
}

#[tokio::test]
#[ignore = "requires APIV3_TEST_DATABASE_URL"]
async fn sparkle_picks_the_requested_release_and_rejects_ambiguous_architectures() {
    let (app, pool) = common::setup().await;
    seed_sparkle(&pool).await;
    let db = pool.get().await.unwrap();

    db.batch_execute(
        "
            UPDATE sparkle_publications SET published_at = now();

            INSERT INTO release_descriptions (id, project_id, version, version_code)
            SELECT gen_random_uuid(), project_id, '2.0', 2
            FROM sparkle_feeds;

            INSERT INTO sparkle_publications (
                project_id, channel_id, release_id, arch, package_format, revision, kind, xml,
                mldsa, rsa, expires_at, verified_at, published_at, is_current
            )
            SELECT s.project_id, s.channel_id, r.id, a.name, s.package_format, 2, 'release',
                   a.name::bytea, s.mldsa, s.rsa, s.expires_at, now(), now(), true
            FROM sparkle_publications s
            JOIN release_descriptions r ON r.project_id = s.project_id
            CROSS JOIN (VALUES ('arm64'), ('x64')) a(name)
            WHERE r.version_code = 2;",
    )
    .await
    .unwrap();

    let endpoint = "sparkle/stable/appcast.xml";
    fetch(&app, endpoint, None, 400).await;
    assert_eq!(ok(&app, &format!("{endpoint}?arch=arm64")).await, b"arm64");
    assert_eq!(ok(&app, &format!("{endpoint}?arch=x64")).await, b"x64");
    assert_eq!(
        ok(&app, &format!("{endpoint}?arch=arm64&release_id={RELEASE}")).await,
        b"<rss />"
    );

    db.batch_execute(
        "
            UPDATE sparkle_publications SET arch = 'universal' WHERE arch = 'x64';

            INSERT INTO release_indexes (project_id, channel_id, release_id, body, published_at)
            SELECT project_id, channel_id, release_id, '{}', now()
            FROM sparkle_publications
            WHERE arch = 'universal';

            INSERT INTO signed_heads
            SELECT project_id, channel_id, 1, 1, 1, 'pause', release_id, digest, '{}'
            FROM release_indexes;

            INSERT INTO active_heads (channel_id, project_id, epoch, sequence)
            SELECT channel_id, project_id, 1, 1
            FROM signed_heads;",
    )
    .await
    .unwrap();

    missing(&app, endpoint, "NO_DEPLOYMENT").await;

    db.batch_execute(
        "UPDATE sparkle_publications
         SET kind = 'pause', xml = 'paused'
         WHERE arch = 'universal'",
    )
    .await
    .unwrap();

    assert_eq!(ok(&app, endpoint).await, b"paused");
}

async fn repositories() -> (Router, Pool, tempfile::TempDir) {
    let pool = common::database().await;
    let root = tempfile::tempdir().unwrap();

    let state = apiv3::AppState::new(
        pool.clone(),
        apiv3::config::Config {
            object_root: Some(root.path().to_owned()),
            ..Default::default()
        },
        None,
    )
    .unwrap();
    let db = pool.get().await.unwrap();
    db.batch_execute(SEED).await.unwrap();

    db.batch_execute(
        "
            INSERT INTO package_repositories (project_id, format, enabled)
            SELECT id, f.name, true
            FROM projects
            CROSS JOIN (VALUES ('apt'), ('rpm')) f(name)
            WHERE slug = 'desktop';

            INSERT INTO repository_keyrings (
                project_id, format, armored, binary_keys, is_current
            )
            SELECT project_id, format, format::bytea,
                   CASE WHEN format = 'apt' THEN 'binary'::bytea END, true
            FROM package_repositories;

            INSERT INTO repository_snapshots (
                project_id, channel_id, format, arch, verified_at, published_at, is_current,
                valid_until
            )
            SELECT c.project_id, c.id, r.format,
                   CASE r.format WHEN 'apt' THEN 'all' ELSE 'x86_64' END, now(), now(), true,
                   now() + interval '1 hour'
            FROM package_repositories r
            JOIN channels c USING (project_id);

            INSERT INTO repository_documents (snapshot_id, path, body)
            SELECT s.id, d.path, d.body::bytea
            FROM repository_snapshots s
            JOIN (VALUES
                ('apt', 'InRelease', 'clear'),
                ('apt', 'Release', 'release'),
                ('apt', 'Release.gpg', 'sig'),
                ('apt', 'main/binary-amd64/Packages', 'amd64-index'),
                ('apt', 'main/binary-arm64/Packages.xz', 'xz'),
                ('rpm', 'repodata/repomd.xml', 'rpm-md'),
                ('rpm', 'repodata/repomd.xml.asc', 'rpm-sig'),
                ('rpm', 'repodata/f-primary.xml.gz', 'primary')
            ) d(format, path, body) USING (format);

            INSERT INTO storage_objects (project_id, digest, bytes, state)
            SELECT project_id, encode(sha256(format::bytea), 'hex'), 3, 'ready'
            FROM package_repositories;

            INSERT INTO repository_packages (
                project_id, format, path, sha256, size_bytes, verified_at, object_id,
                package_name, package_version, native_arch
            )
            SELECT r.project_id, format,
                   CASE format
                       WHEN 'apt' THEN 'pool/main/liba/liba/liba.deb'
                       ELSE 'Packages/demo.rpm'
                   END,
                   digest, bytes, now(), o.id, 'demo', '1.0', 'all'
            FROM package_repositories r
            JOIN storage_objects o USING (project_id)
            WHERE digest = encode(sha256(format::bytea), 'hex');

            INSERT INTO repository_snapshot_packages
            SELECT s.id, s.project_id, s.format, p.path
            FROM repository_snapshots s
            JOIN repository_packages p USING (project_id, format);",
    )
    .await
    .unwrap();

    for row in db
        .query(
            "SELECT o.*, p.format
             FROM storage_objects o
             JOIN repository_packages p ON o.id = p.object_id",
            &[],
        )
        .await
        .unwrap()
    {
        let file = root.path().join(apiv3::storage::Object::read(&row).key());
        tokio::fs::create_dir_all(file.parent().unwrap())
            .await
            .unwrap();

        tokio::fs::write(file, row.get::<_, &str>("format"))
            .await
            .unwrap();
    }

    (apiv3::router(state), pool, root)
}

#[tokio::test]
#[ignore = "requires APIV3_TEST_DATABASE_URL"]
async fn apt_keys_hashes_and_retention() {
    let (app, pool, _root) = repositories().await;
    let db = pool.get().await.unwrap();

    let sha256 = hex::encode(Sha256::digest(b"amd64-index"));
    let sha512 = hex::encode(Sha512::digest(b"amd64-index"));
    let key = hex::encode(Sha256::digest(b"binary"));

    assert_eq!(ok(&app, "deb/key.asc").await, b"apt");
    assert_eq!(ok(&app, "deb/key.gpg").await, b"binary");

    db.batch_execute("UPDATE repository_keyrings SET is_current = false WHERE format = 'apt'")
        .await
        .unwrap();
    missing(&app, "deb/key.gpg", "SIGNING_KEYS_MISSING").await;
    assert_eq!(
        ok(&app, &format!("deb/key.gpg?sha256={key}")).await,
        b"binary"
    );

    missing(
        &app,
        &format!("deb/key.gpg?sha256={sha256}"),
        "KEYRING_NOT_FOUND",
    )
    .await;

    let dist = "deb/dists/stable";
    let index = format!("{dist}/main/binary-amd64");
    let object = format!("{index}/by-hash/SHA256/{sha256}");
    let package = "deb/pool/main/liba/liba/liba.deb";

    assert_eq!(ok(&app, &format!("{dist}/InRelease")).await, b"clear");
    assert_eq!(ok(&app, &format!("{dist}/Release.gpg")).await, b"sig");
    assert_eq!(ok(&app, &format!("{index}/Packages")).await, b"amd64-index");
    assert_eq!(
        ok(&app, &format!("{dist}/main/binary-arm64/Packages.xz")).await,
        b"xz"
    );

    assert_eq!(
        ok(&app, &format!("{index}/by-hash/SHA512/{sha512}")).await,
        b"amd64-index"
    );

    let (headers, _) = fetch(&app, &object, None, 200).await;

    assert!(
        headers["cache-control"]
            .to_str()
            .unwrap()
            .contains("immutable")
    );

    assert_eq!(headers["etag"], format!("\"{sha256}\""));

    missing(
        &app,
        &format!("{dist}/main/binary-arm64/by-hash/SHA256/{sha256}"),
        "REPO_FILE_NOT_FOUND",
    )
    .await;

    missing(
        &app,
        "deb/pool/main/l/liba/liba.deb",
        "REPO_PACKAGE_NOT_FOUND",
    )
    .await;

    assert_eq!(ok(&app, package).await, b"apt");

    db.batch_execute("UPDATE repository_snapshots SET valid_until = now()")
        .await
        .unwrap();

    let expired = fetch(&app, &format!("{dist}/Release"), Some("*"), 503)
        .await
        .1;

    assert_eq!(
        serde_json::from_slice::<serde_json::Value>(&expired).unwrap()["code"],
        "REPO_SNAPSHOT_EXPIRED"
    );

    db.batch_execute(
        "UPDATE repository_snapshots
         SET is_current = false, retain_until = now() + interval '1 hour'",
    )
    .await
    .unwrap();

    missing(
        &app,
        &format!("{index}/Packages"),
        "REPO_SNAPSHOT_NOT_FOUND",
    )
    .await;

    assert_eq!(ok(&app, &object).await, b"amd64-index");
    assert_eq!(ok(&app, package).await, b"apt");
    db.batch_execute("UPDATE repository_snapshots SET retain_until = now()")
        .await
        .unwrap();
    missing(&app, &object, "REPO_FILE_NOT_FOUND").await;
    missing(&app, package, "REPO_PACKAGE_NOT_FOUND").await;
}

#[tokio::test]
#[ignore = "requires APIV3_TEST_DATABASE_URL"]
async fn rpm_never_exposes_unpublished_or_unrelated_content() {
    let (app, pool, _root) = repositories().await;
    let db = pool.get().await.unwrap();
    let prefix = "rpm/stable/x86_64";
    let package = format!("{prefix}/Packages/demo.rpm");
    let entry = format!("{prefix}/repodata/repomd.xml");
    let metadata = format!("{prefix}/repodata/f-primary.xml.gz");
    let key = hex::encode(Sha256::digest(b"rpm"));
    assert_eq!(ok(&app, &format!("rpm/key.asc?sha256={key}")).await, b"rpm");

    let (headers, body) = fetch(&app, &entry, None, 200).await;
    assert_eq!(body, b"rpm-md");
    assert_eq!(
        headers["cache-control"],
        "public, max-age=60, must-revalidate"
    );
    assert_eq!(ok(&app, &format!("{entry}.asc")).await, b"rpm-sig");
    assert_eq!(ok(&app, &metadata).await, b"primary");
    assert_eq!(ok(&app, &package).await, b"rpm");

    for path in [
        "rpm/beta/x86_64/Packages/demo.rpm",
        "rpm/stable/aarch64/Packages/demo.rpm",
    ] {
        missing(&app, path, "REPO_PACKAGE_NOT_FOUND").await;
    }

    db.batch_execute(
        "UPDATE repository_snapshots
         SET is_current = false, published_at = NULL
         WHERE format = 'rpm'",
    )
    .await
    .unwrap();

    missing(&app, &package, "REPO_PACKAGE_NOT_FOUND").await;
    missing(&app, &metadata, "REPO_FILE_NOT_FOUND").await;
    missing(&app, &entry, "REPO_SNAPSHOT_NOT_FOUND").await;
    db.batch_execute("UPDATE package_repositories SET enabled = false")
        .await
        .unwrap();
    missing(&app, &entry, "REPO_NOT_FOUND").await;
    db.batch_execute("UPDATE projects SET visibility = 'private'")
        .await
        .unwrap();
    missing(&app, "rpm/key.asc", "PROJECT_NOT_FOUND").await;
}
