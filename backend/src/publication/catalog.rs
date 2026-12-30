use super::{
    linux, pgp,
    targets::Stamp,
    trust::Authority,
    wire::{Head, Index, Package},
};
use crate::{
    dsse,
    release::{model::Approval, sha},
    storage::valid_digest,
};
use anyhow::{Context, Result, ensure};
use sha2::{Digest, Sha512};
use std::{
    collections::{BTreeMap, HashSet},
    io::Write,
    path::Path,
};
use tokio::{fs, io::AsyncReadExt, process::Command};
use uuid::Uuid;

#[derive(Clone)]
pub struct Item {
    pub package: Package,
    pub release: Uuid,
    pub bytes: i64,
    pub version: String,
    pub number: i64,
}

pub fn select(
    index: &Index,
    a: &Approval,
    policy: &Authority,
    kind: &str,
    stamp: &Stamp,
) -> Result<Vec<Item>> {
    let settings = a.snapshot.delivery.settings.repo(kind)?;
    let mut releases = HashSet::new();
    let mut unique = HashSet::new();
    let mut result = vec![];

    let mut add = |i: &Index, number: i64| -> Result<()> {
        ensure!(
            i.repository_id == index.repository_id
                && releases.insert(i.release_id)
                && releases.len() <= settings.max_versions,
            "Invalid repository history"
        );

        for target in &i.targets {
            if target.platform != "linux"
                || kind == "rpm" && target.arch != stamp.arch
                || !a
                    .snapshot
                    .policy
                    .targets
                    .iter()
                    .any(|x| x.platform == "linux" && x.arch == target.arch)
            {
                continue;
            }

            let Some(p) = target
                .repository_packages
                .iter()
                .find(|p| p.repository == kind)
            else {
                continue;
            };

            ensure!(
                settings.package_names.contains(&p.package_name)
                    && p.arch == target.arch
                    && p.native_arch == linux::native(kind, &p.arch)?
                    && p.channel == a.channel
                    && valid_digest(&p.sha256)
                    && unique.insert((
                        p.package_name.clone(),
                        p.native_arch.clone(),
                        p.package_version.clone()
                    )),
                "Unexpected package in repository"
            );

            let f = i
                .files
                .iter()
                .find(|f| {
                    f.name == p.file
                        && f.sha256 == p.sha256
                        && f.repository.as_deref() == Some(kind)
                })
                .context("Missing repository source")?;

            ensure!((1..=512 << 20).contains(&f.bytes), "Invalid package size");
            result.push(Item {
                package: p.clone(),
                release: i.release_id,
                bytes: f.bytes,
                version: i.version.clone(),
                number,
            });
        }

        Ok(())
    };

    if stamp.action != "pause" {
        add(index, stamp.number)?
    }

    for earlier in &stamp.earlier {
        let head = Head::verify(&earlier.head, policy)?;
        let i = Index::parse(&dsse::decode(&earlier.index, 16 << 20)?, &head)?;
        ensure!(
            head.operation == "publish"
                && head.release_id != a.id
                && i.version_code <= index.version_code,
            "Invalid repository base"
        );

        add(&i, earlier.number)?;
    }

    Ok(result)
}

pub struct Catalog {
    pub statement: Vec<u8>,
    pub documents: BTreeMap<String, Vec<u8>>,
}

async fn sha512(path: &Path) -> Result<String> {
    let mut f = fs::File::open(path).await?;
    let mut buf = vec![0u8; 65536];
    let mut digest = Sha512::new();

    loop {
        let n = f.read(&mut buf).await?;
        if n == 0 {
            return Ok(hex::encode(digest.finalize()));
        }

        digest.update(&buf[..n]);
    }
}

pub async fn generate(
    dir: &Path,
    a: &Approval,
    kind: &str,
    stamp: &Stamp,
    items: &[Item],
) -> Result<Catalog> {
    let repo = a.snapshot.delivery.settings.repo(kind)?;
    let mut control = BTreeMap::<String, String>::new();
    let mut documents = BTreeMap::new();
    let work = dir.join("repository");
    fs::create_dir_all(work.join("Packages")).await?;

    if kind == "apt" {
        for target in &a.snapshot.policy.targets {
            if target.platform == "linux" {
                control
                    .entry(linux::native(kind, &target.arch)?.into())
                    .or_default();
            }
        }
    }

    for item in items {
        let package = &item.package;
        let path = dir.join(&package.sha256);
        let expected = linux::path(package);
        let mut original = a.clone();
        original.version = item.version.clone();

        ensure!(
            package.package_version == format!("{}-1", linux::version(&original, item.number)?),
            "Package version mismatch"
        );

        if kind == "apt" {
            let deb = linux::deb(&path, &original, &package.arch, item.number).await?;
            ensure!(deb.name == package.package_name, "Unexpected APT package");

            let record = control
                .get_mut(&package.native_arch)
                .context("No such APT architecture")?;

            record.push_str(&format!(
                "{}Filename: {expected}\nSize: {}\nSHA256: {}\nSHA512: {}\n\n",
                deb.control,
                item.bytes,
                package.sha256,
                sha512(&path).await?
            ));
        } else {
            linux::verify_rpm(&path, &a.snapshot.delivery).await?;
            ensure!(
                linux::rpm(&path, &original, &package.arch, item.number).await?
                    == package.package_name,
                "Unexpected RPM package"
            );

            let out = work.join(expected);
            fs::rename(&path, &out).await?;
            let raw = std::fs::File::open(&out)?;
            raw.set_modified(stamp.issued_at.into())?;
        }
    }

    if kind == "rpm" {
        let revision = stamp.issued_at.timestamp().to_string();
        pgp::run(
            Command::new("createrepo_c")
                .args([
                    "--no-database",
                    "--unique-md-filenames",
                    "--general-compress-type",
                    "gz",
                    "--checksum",
                    "sha256",
                    "--revision",
                    &revision,
                    "--set-timestamp-to-revision",
                ])
                .arg(&work),
        )
        .await?;

        let mut files = fs::read_dir(work.join("repodata")).await?;
        while let Some(child) = files.next_entry().await? {
            let name = child
                .file_name()
                .into_string()
                .map_err(|_| anyhow::anyhow!("Unexpected repository document name"))?;

            if name == "repomd.xml" {
                continue;
            }
            ensure!(
                child.metadata().await?.len() <= 75_497_472,
                "Repository document too large"
            );

            let bytes = fs::read(child.path()).await?;
            ensure!(
                name.starts_with(&sha(&bytes)),
                "Unexpected repository metadata"
            );

            documents.insert(format!("repodata/{name}"), bytes);
        }

        let statement = fs::read(work.join("repodata/repomd.xml")).await?;

        return Ok(Catalog {
            statement,
            documents,
        });
    }

    let arches = control.keys().cloned().collect::<Vec<_>>().join(" ");
    for (arch, records) in control {
        let name = format!("{}/binary-{arch}/Packages", repo.component);
        let raw = records.into_bytes();
        let mut gzip = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::default());
        gzip.write_all(&raw)?;
        documents.insert(format!("{name}.gz"), gzip.finish()?);
        fs::write(dir.join("plain"), &raw).await?;

        let compressed = pgp::run(
            Command::new("xz")
                .args(["--threads=1", "--stdout"])
                .arg(dir.join("plain")),
        )
        .await?;
        documents.insert(format!("{name}.xz"), compressed.stdout);
        documents.insert(name, raw);
    }

    let date = |v: chrono::DateTime<chrono::Utc>| v.format("%a, %d %b %Y %H:%M:%S UTC").to_string();
    let mut statement = format!(
        "Origin: {}\n\
         Label: {}\n\
         Suite: {}\n\
         Codename: {}\n\
         Date: {}\n\
         Valid-Until: {}\n\
         Architectures: {arches}\n\
         Components: {}\n\
         Acquire-By-Hash: yes\n",
        repo.origin.as_deref().unwrap_or(&repo.label),
        repo.label,
        a.channel,
        a.channel,
        date(stamp.issued_at),
        date(stamp.expires_at),
        repo.component
    );

    for algo in ["SHA256", "SHA512"] {
        statement.push_str(&format!("{algo}:\n"));
        for (name, bytes) in &documents {
            let hash = if algo == "SHA256" {
                sha(bytes)
            } else {
                hex::encode(Sha512::digest(bytes))
            };
            statement.push_str(&format!(" {hash} {} {name}\n", bytes.len()));
        }
    }

    Ok(Catalog {
        statement: statement.into_bytes(),
        documents,
    })
}
