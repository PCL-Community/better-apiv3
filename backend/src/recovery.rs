use crate::{
    db,
    publication::{
        feed,
        trust::Bundle,
        wire::{Head, Index, Reference},
    },
    storage::{Object, Store, valid_digest},
};
use anyhow::{Context, Result, ensure};
use deadpool_postgres::Pool;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{path::Path, time::Duration};
use tokio::{
    fs::{self, File},
    io::{AsyncReadExt, AsyncWriteExt},
    process::Command,
};
use tokio_postgres::{
    GenericClient, IsolationLevel, Transaction,
    config::{Host, SslMode},
};
use uuid::Uuid;

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Manifest {
    format: u32,
    checkpoint: String,
    database_sha256: String,
    objects: Vec<Object>,
}

fn pg(tool: &str, url: &str) -> Result<Command> {
    let cfg = url.parse::<tokio_postgres::Config>()?;
    let [host] = cfg.get_hosts() else {
        anyhow::bail!("Use a database URL with exactly one host")
    };

    ensure!(
        cfg.get_dbname().is_some_and(|name| !name.is_empty()
            && name
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"_-.".contains(&b))),
        "Expected a database name with letters, digits, underscores, dots or hyphens"
    );

    let mut cmd = Command::new(tool);
    cmd.env_clear().kill_on_drop(true);

    for name in ["PATH", "LD_LIBRARY_PATH", "LANG"] {
        if let Some(value) = std::env::var_os(name) {
            cmd.env(name, value);
        }
    }

    match host {
        Host::Tcp(name) => cmd.env("PGHOST", name),
        #[cfg(unix)]
        Host::Unix(dir) => cmd.env("PGHOST", dir),
    };

    cmd.env(
        "PGDATABASE",
        cfg.get_dbname().context("Include a database name")?,
    )
    .env("PGUSER", cfg.get_user().context("Include a database role")?)
    .env(
        "PGPORT",
        cfg.get_ports().first().unwrap_or(&5432).to_string(),
    )
    .env("PGCONNECT_TIMEOUT", "10")
    .args([
        "--no-password",
        "--no-owner",
        "--no-privileges",
        "--no-tablespaces",
    ]);

    match cfg.get_ssl_mode() {
        SslMode::Require => {
            cmd.env("PGSSLMODE", "verify-full");
            cmd.env(
                "PGSSLROOTCERT",
                std::env::var_os("SSL_CERT_FILE").unwrap_or_else(|| "system".into()),
            );
        }
        SslMode::Disable => {
            cmd.env("PGSSLMODE", "disable");
        }
        _ => {}
    }

    if let Some(pw) = cfg.get_password() {
        cmd.env("PGPASSWORD", std::str::from_utf8(pw)?);
    }

    Ok(cmd)
}

async fn invoke(mut cmd: Command) -> Result<()> {
    let tool = cmd.as_std().get_program().to_string_lossy().to_string();
    let status = tokio::time::timeout(Duration::from_secs(12 * 3600), cmd.status())
        .await
        .with_context(|| format!("{tool} timed out"))?
        .with_context(|| format!("Could not run {tool}"))?;
    ensure!(status.success(), "{tool} failed with {status}");

    Ok(())
}

async fn file_hash(path: &Path) -> Result<String> {
    let mut f = File::open(path).await?;
    let mut h = Sha256::new();
    let mut buf = vec![0; 128 * 1024];

    loop {
        let n = f.read(&mut buf).await?;
        if n == 0 {
            break;
        }
        h.update(&buf[..n]);
    }

    Ok(hex::encode(h.finalize()))
}

async fn check_heads(tx: &Transaction<'_>) -> Result<()> {
    for row in tx
        .query(
            "SELECT h.*, c.slug AS channel, p.slug AS project, p.organization_id,
                    i.body, d.bundle, d.revision, d.expires_at
             FROM channel_heads h
             JOIN projects p ON p.id = h.project_id
             JOIN channels c ON c.id = h.channel_id
             LEFT JOIN delegations d
                 ON (d.project_id, d.digest) = (p.id, h.delegation_digest)
             LEFT JOIN release_indexes i
                 ON (i.project_id, i.digest) = (p.id, h.index_digest)
             ORDER BY h.channel_id",
            &[],
        )
        .await?
    {
        let ch: Uuid = row.try_get("channel_id")?;
        let raw: &[u8] = row.try_get("bundle").context("Missing active delegation")?;
        let bundle: Bundle = serde_json::from_slice(raw)?;
        let policy = bundle.verify(&bundle.pins())?;
        let auth = policy.channel(ch)?;
        let head = Head::verify(&serde_json::from_slice(row.try_get("envelope")?)?, auth)?;
        let body: &[u8] = row.try_get("body")?;
        let index: Index = serde_json::from_slice(body)?;

        ensure!(
            policy.revision == row.get::<_, i32>("revision")
                && policy.expires_at == row.get::<_, chrono::DateTime<chrono::Utc>>("expires_at")
                && head.channel == row.get::<_, &str>("channel")
                && head.org_id == row.get::<_, Uuid>("organization_id")
                && head.project == row.get::<_, &str>("project")
                && head.project_id == row.get::<_, Uuid>("project_id")
                && head.release_id == row.get::<_, Uuid>("release_id")
                && head.epoch == row.get::<_, i64>("epoch")
                && head.policy_version == row.get::<_, i64>("policy_version")
                && head.sequence == row.get::<_, i64>("sequence")
                && head.operation == row.get::<_, &str>("action")
                && head.index == Reference::new(body)
                && head.index.sha256 == row.get::<_, &str>("index_digest")
                && index.org_id == head.org_id
                && index.project_id == head.project_id
                && index.project == head.project
                && index.channel == head.channel
                && index.channel_id == ch
                && index.release_id == head.release_id,
            "Inconsistent active release on channel {ch}"
        );

        for f in tx
            .query(
                "SELECT release_id, xml, mldsa, rsa
                 FROM sparkle_publications
                 WHERE channel_id = $1 AND is_current",
                &[&ch],
            )
            .await?
        {
            ensure!(
                f.get::<_, Uuid>(0) == head.release_id,
                "Current Sparkle feed belongs to another release"
            );

            for key in auth
                .sparkle_keys
                .as_ref()
                .context("Missing active Sparkle authority")?
            {
                let sig = if key.scheme == "ml-dsa-87" {
                    "mldsa"
                } else {
                    "rsa"
                };

                feed::verify(key, f.get("xml"), f.get(sig)).await?;
            }
        }
    }

    ensure!(
        tx.query_opt(
            "SELECT 1
             FROM (
                 SELECT channel_id FROM repository_snapshots WHERE is_current
                 UNION
                 SELECT channel_id FROM sparkle_publications WHERE is_current
             ) d
             LEFT JOIN channel_heads h USING (channel_id)
             WHERE h.channel_id IS NULL
             LIMIT 1",
            &[]
        )
        .await?
        .is_none(),
        "A current distribution has no channel head"
    );

    Ok(())
}

async fn state(tx: &Transaction<'_>) -> Result<String> {
    check_heads(tx).await?;

    let mut digest = Sha256::new();

    for q in [
        "SELECT project_id,revision,digest FROM delegations",
        "SELECT channel_id,epoch,sequence,delegation_digest FROM active_heads",
        "SELECT channel_id,epoch,sequence,release_id,index_digest,sha256(envelope) \
         FROM signed_heads",
        "SELECT channel_id,epoch,sequence,name,digest FROM signing_rounds",
        "SELECT round_id,key_id,sha256(result) FROM signing_assignments",
        "SELECT channel_id,arch,package_format,revision,digest,\
         sha256(mldsa),sha256(rsa),is_current FROM sparkle_publications",
        "SELECT id,channel_id,format,arch,is_current FROM repository_snapshots",
        "SELECT snapshot_id,path,sha256 FROM repository_documents",
        "SELECT p.snapshot_id,p.path,f.sha256 FROM repository_snapshot_packages p \
         JOIN repository_packages f USING(project_id,format,path)",
        "SELECT project_id,format,digest,is_current FROM repository_keyrings",
        "SELECT project_id,manual_code,mac_build FROM release_counters",
        "SELECT id,approval_digest,state,attempt,retained FROM release_plans",
        "SELECT plan_id,name,state,external_id,sha256(convert_to(detail::text,'UTF8')) \
         FROM release_effects",
        "SELECT id,project_id,digest,bytes FROM storage_objects WHERE state='ready'",
        "SELECT project_id,object_id,ref_key FROM object_refs",
    ] {
        let statement = format!(
            "SELECT to_jsonb(r)::text FROM ({q}) r ORDER BY to_jsonb(r)::text COLLATE \"C\""
        );

        digest.update(q.as_bytes());

        for row in tx.query(&statement, &[]).await? {
            digest.update(row.try_get::<_, &str>(0)?.as_bytes());
            digest.update([0]);
        }
    }

    Ok(hex::encode(digest.finalize()))
}

pub async fn checkpoint(pool: &Pool) -> Result<String> {
    db::require_current(pool).await?;
    snapshot(pool).await
}

async fn snapshot(pool: &Pool) -> Result<String> {
    let mut conn = pool.get().await?;
    let tx = conn
        .build_transaction()
        .isolation_level(IsolationLevel::RepeatableRead)
        .read_only(true)
        .start()
        .await?;
    let result = state(&tx).await?;
    tx.commit().await?;

    Ok(result)
}

async fn inventory(tx: &impl GenericClient) -> Result<Vec<Object>> {
    Ok(tx
        .query(
            "SELECT * FROM storage_objects WHERE state = 'ready' ORDER BY id",
            &[],
        )
        .await?
        .iter()
        .map(Object::read)
        .collect())
}

async fn sync(path: &Path) -> Result<()> {
    File::open(path).await?.sync_all().await?;
    Ok(())
}

pub async fn backup(pool: &Pool, store: &Store, url: &str, dir: &Path) -> Result<(String, String)> {
    db::require_current(pool).await?;
    ensure!(dir.is_absolute(), "Choose a new absolute backup directory");
    let mut conn = pool.get().await?;
    let tx = conn
        .build_transaction()
        .isolation_level(IsolationLevel::RepeatableRead)
        .start()
        .await?;

    tx.batch_execute(
        "SET LOCAL idle_in_transaction_session_timeout = 0;
         LOCK TABLE storage_objects, storage_reservations, object_refs, jobs,
                    release_plans, release_effects, signing_assignments, signing_rounds,
                    active_heads, delegations
         IN SHARE MODE NOWAIT",
    )
    .await?;

    ensure!(
        tx.query_one(
            "SELECT current_schema() = 'public'
                AND NOT EXISTS (SELECT FROM jobs WHERE state IN ('running', 'uncertain'))
                AND NOT EXISTS (
                    SELECT FROM release_plans
                    WHERE state NOT IN ('failed', 'cancelled', 'published')
                )
                AND NOT EXISTS (
                    SELECT FROM release_effects WHERE state IN ('intent', 'uncertain')
                )
                AND NOT EXISTS (
                    SELECT FROM release_follow_ups WHERE state NOT IN ('succeeded', 'failed')
                )
                AND NOT EXISTS (SELECT FROM storage_reservations)
                AND NOT EXISTS (SELECT FROM storage_objects WHERE state <> 'ready')",
            &[]
        )
        .await?
        .get::<_, bool>(0),
        "Use the dedicated public schema. Stop writers and resolve incomplete releases, \
         transfers and external effects first"
    );

    let checkpoint = state(&tx).await?;
    let objects = inventory(&*tx).await?;
    let snapshot: String = tx
        .query_one("SELECT pg_export_snapshot()", &[])
        .await?
        .get(0);
    let mut mkdir = fs::DirBuilder::new();
    #[cfg(unix)]
    mkdir.mode(0o700);
    mkdir.create(dir).await?;
    let dump = dir.join("database.dump");
    let mut cmd = pg("pg_dump", url)?;

    cmd.args([
        "--schema=public",
        "--format=custom",
        "--exclude-table-data=public.sessions",
        "--exclude-table-data=public.sudo_grants",
        "--exclude-table-data=public.passkey_challenges",
        "--exclude-table-data=public.passkey_enrollments",
        "--exclude-table-data=public.oauth_pending",
        "--exclude-table-data=public.release_proposals",
        "--snapshot",
        &snapshot,
        "--file",
    ])
    .arg(&dump);

    invoke(cmd).await?;
    sync(&dump).await?;
    fs::create_dir(dir.join("objects")).await?;

    for object in &objects {
        let mut output = File::create_new(dir.join("objects").join(object.id.to_string())).await?;
        store
            .download(object, &mut output)
            .await
            .map_err(|e| anyhow::anyhow!("{}: {}", object.id, e.code()))?;

        output.sync_all().await?;
    }

    sync(&dir.join("objects")).await?;
    tx.commit().await?;

    let manifest = Manifest {
        format: 1,
        checkpoint: checkpoint.clone(),
        database_sha256: file_hash(&dump).await?,
        objects,
    };

    let bytes = serde_json::to_vec(&manifest)?;
    let mut output = File::create_new(dir.join("manifest.json")).await?;
    output.write_all(&bytes).await?;
    output.sync_all().await?;
    sync(dir).await?;
    sync(dir.parent().context("Expected a backup directory")?).await?;

    Ok((crate::release::sha(bytes), checkpoint))
}

async fn require_files(dir: &Path, digest: &str, expected: &str) -> Result<Manifest> {
    ensure!(
        dir.is_absolute() && valid_digest(digest) && valid_digest(expected),
        "Specify an absolute path and independently recorded manifest and checkpoint digests"
    );
    let raw = fs::read(dir.join("manifest.json")).await?;
    ensure!(
        crate::release::sha(&raw) == digest,
        "Manifest digest mismatch"
    );
    let contents: Manifest = serde_json::from_slice(&raw)?;
    ensure!(
        contents.format == 1 && contents.checkpoint == expected,
        "Backup does not match the trusted publication checkpoint"
    );

    ensure!(
        file_hash(&dir.join("database.dump")).await? == contents.database_sha256,
        "Database archive digest mismatch"
    );

    for obj in &contents.objects {
        let path = dir.join("objects").join(obj.id.to_string());

        ensure!(
            valid_digest(&obj.digest)
                && obj.bytes > 0
                && fs::metadata(&path).await?.len() == obj.bytes as u64
                && file_hash(&path).await? == obj.digest,
            "Backup object {} is incomplete or damaged",
            obj.id
        );
    }

    Ok(contents)
}

pub async fn restore(
    pool: &Pool,
    store: &Store,
    url: &str,
    dir: &Path,
    digest: &str,
    expected: &str,
) -> Result<()> {
    let contents = require_files(dir, digest, expected).await?;
    let mut conn = pool.get().await?;
    let tx = conn.transaction().await?;
    tx.execute("SELECT pg_advisory_xact_lock(73578872450466)", &[])
        .await?;

    ensure!(
        tx.query_one("SELECT current_schema() = 'public'", &[])
            .await?
            .get::<_, bool>(0),
        "Use an empty dedicated database"
    );

    if db::recovering(&*tx).await? {
        ensure!(
            tx.query_one("SELECT digest FROM apiv3_recovery.hold", &[])
                .await?
                .get::<_, &str>(0)
                == digest,
            "A different restore is in progress"
        );
    } else {
        ensure!(
            tx.query_one(
                "SELECT NOT EXISTS (
                     SELECT FROM pg_class c
                     JOIN pg_namespace n ON n.oid = c.relnamespace
                     WHERE n.nspname = 'public'
                 ) AND NOT EXISTS (
                     SELECT FROM pg_proc p
                     JOIN pg_namespace n ON n.oid = p.pronamespace
                     WHERE n.nspname = 'public'
                 )",
                &[]
            )
            .await?
            .get::<_, bool>(0),
            "Refusing to restore into a nonempty database"
        );

        tx.batch_execute(
            "CREATE SCHEMA apiv3_recovery;
             CREATE TABLE apiv3_recovery.hold(digest text PRIMARY KEY)",
        )
        .await?;

        tx.execute("INSERT INTO apiv3_recovery.hold VALUES ($1)", &[&digest])
            .await?;
    }

    tx.commit().await?;

    let tx = conn.transaction().await?;

    tx.batch_execute(
        "SET LOCAL idle_in_transaction_session_timeout = 0;
         LOCK TABLE apiv3_recovery.hold IN ACCESS EXCLUSIVE MODE NOWAIT",
    )
    .await?;

    if tx
        .query_one("SELECT to_regclass('public.apiv3_schema') IS NULL", &[])
        .await?
        .get::<_, bool>(0)
    {
        let mut cmd = pg("pg_restore", url)?;

        cmd.args([
            "--single-transaction",
            "--exit-on-error",
            "--schema=public",
            "--dbname",
        ])
        .arg(
            url.parse::<tokio_postgres::Config>()?
                .get_dbname()
                .context("Missing database name")?,
        )
        .arg(dir.join("database.dump"));

        invoke(cmd).await?;
    }

    db::check_schema(&*tx).await?;
    ensure!(
        state(&tx).await? == expected,
        "Restored state differs from the trusted publication checkpoint"
    );
    let objects = inventory(&*tx).await?;
    ensure!(objects == contents.objects, "Object inventory changed");
    store.init().await.map_err(|e| anyhow::anyhow!(e.code()))?;

    for obj in objects {
        let file = File::open(dir.join("objects").join(obj.id.to_string())).await?;
        store
            .restore(&obj, file)
            .await
            .map_err(|e| anyhow::anyhow!("{}: {}", obj.id, e.code()))?;
    }

    tx.batch_execute(
        "DROP TABLE apiv3_recovery.hold;
         DROP SCHEMA apiv3_recovery",
    )
    .await?;

    tx.commit().await?;

    Ok(())
}
