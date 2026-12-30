use super::{
    round,
    wire::{self, Patch, Target},
};
use crate::{
    release::{
        files::{self, Saved},
        runner::Plan,
    },
    storage::{Object, Reservation, Upload},
    worker::Worker,
};
use anyhow::{Result, ensure};
use axum::body::Body;
use sha2::{Digest, Sha256};
use std::{path::Path, process::Stdio, time::Duration};
use tokio::{fs::File, io::AsyncReadExt, process::Command, sync::Semaphore};
use tokio_util::io::ReaderStream;
use uuid::Uuid;

pub struct Derived {
    pub base: Uuid,
    pub target: String,
    pub patch: Patch,
    pub storage: Reservation,
}

static DELTA: Semaphore = Semaphore::const_new(1);

pub async fn digest(path: &Path) -> Result<String> {
    let mut f = File::open(path).await?;
    let mut buf = vec![0u8; 65536];
    let mut hasher = Sha256::new();

    loop {
        let n = f.read(&mut buf).await?;
        if n == 0 {
            return Ok(hex::encode(hasher.finalize()));
        }

        hasher.update(&buf[..n]);
    }
}

pub async fn create(dir: &Path) -> Result<()> {
    let status = tokio::time::timeout(
        Duration::from_secs(180),
        Command::new("bsdiff")
            .args(["base", "target", "delta"])
            .current_dir(dir)
            .stdin(Stdio::null())
            .stderr(Stdio::null())
            .kill_on_drop(true)
            .status(),
    )
    .await??;

    ensure!(status.success(), "bsdiff failed");
    Ok(())
}

async fn patch(
    w: &Worker,
    plan: &Plan,
    base: Uuid,
    old: &Target,
    next: &Saved,
) -> Result<Option<Derived>> {
    let _permit = DELTA.acquire().await?;
    let a = &plan.a;

    let obj = Object::read(
        &w.db
            .get()
            .await?
            .query_one(
                "SELECT o.* FROM published_objects f
                 JOIN storage_objects o ON f.object_id = o.id
                 WHERE f.project_id = $1
                   AND f.release_id = $2
                   AND f.name = $3
                   AND o.state = 'ready'
                   AND o.digest = $4",
                &[&a.project_id, &base, &old.name, &old.sha256],
            )
            .await?,
    );

    let tmp = tempfile::tempdir()?;
    let dir = tmp.path();

    for (o, name) in [(&obj, "base"), (&next.object, "target")] {
        let mut f = File::create(dir.join(name)).await?;
        w.store.download(o, &mut f).await?;
    }

    create(dir).await?;
    let path = dir.join("delta");
    let size = tokio::fs::metadata(&path).await?.len() as i64;
    if size >= next.object.bytes || size == 0 {
        return Ok(None);
    }

    let status = tokio::time::timeout(
        Duration::from_secs(45),
        Command::new("bspatch")
            .args(["base", "applied", "delta"])
            .current_dir(dir)
            .stdin(Stdio::null())
            .stderr(Stdio::null())
            .kill_on_drop(true)
            .status(),
    )
    .await??;

    ensure!(
        status.success() && digest(&dir.join("applied")).await? == next.object.digest,
        "Delta verification failed"
    );

    let sha256 = digest(&path).await?;
    let name = format!("{}_{}.patch", old.sha256, next.object.digest);
    let urls = vec![wire::url(super::publish::base(w)?, a, &sha256, &name)];

    let file = Upload {
        project: a.project_id,
        plan: a.id,
        reference: format!("patch:{}:{name}", a.id),
        digest: sha256.clone(),
        bytes: size,
    };
    let data = Body::from_stream(ReaderStream::new(File::open(path).await?));
    let storage = w.store.receive(&w.db, file, data).await?;

    let patch = Patch {
        name,
        size,
        sha256,
        base_sha256: old.sha256.clone(),
        target_sha256: next.object.digest.clone(),
        urls,
    };

    Ok(Some(Derived {
        base,
        target: next.meta.name.clone(),
        patch,
        storage,
    }))
}

pub async fn derive(w: &Worker, plan: &Plan) -> crate::release::Result<Vec<Derived>> {
    let a = &plan.a;
    let db = w.db.get().await?;
    let Some(current) = round::previous(&**db, a.channel_id).await? else {
        return Ok(vec![]);
    };

    let (h, i) = current
        .verify(&current.delegation.pins(), a.channel_id)
        .map_err(|_| round::invalid())?;

    if h.operation == "pause"
        || h.epoch != a.snapshot.policy.epoch
        || h.policy_version != a.snapshot.policy.policy_version
        || i.repository_id != a.repository_id
    {
        return Ok(vec![]);
    }

    let files = files::load(&**db, a.id, plan.attempt).await?;
    drop(db);
    let mut patches: Vec<Derived> = vec![];

    for next in &files {
        let Some(t) = &next.meta.target else { continue };
        if t.platform != "windows" || t.format != "single_file" {
            continue;
        }

        let Some(old) = i.targets.iter().find(|v| {
            v.arch == t.arch
                && v.platform == t.platform
                && v.format == t.format
                && v.package_format == t.package_format
        }) else {
            continue;
        };

        let name = format!("{}_{}.patch", old.sha256, next.meta.sha256);
        if old.sha256 == next.meta.sha256
            || old.bytes.max(next.meta.bytes) > 256 << 20
            || files.iter().any(|f| f.meta.name == name)
            || patches.iter().any(|v| v.patch.name == name)
        {
            continue;
        }

        match patch(w, plan, i.release_id, old, next).await {
            Ok(Some(v)) => patches.push(v),
            Ok(None) => {}
            Err(e) => eprintln!("Skipping optional delta for {}: {e}", a.id),
        }
    }

    Ok(patches)
}
