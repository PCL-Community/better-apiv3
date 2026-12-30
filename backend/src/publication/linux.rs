use super::{
    delivery::{Delivery, package_name},
    pgp,
    wire::Package,
};
use crate::release::{files::Artifact, model::Approval, sha};
use anyhow::{Context, Result, bail, ensure};
use std::{
    collections::{BTreeMap, HashSet},
    path::Path,
};
use tokio::{fs, process::Command};

pub fn native(repo: &str, arch: &str) -> Result<&'static str> {
    Ok(match (repo, arch) {
        ("apt", "x64") => "amd64",
        ("apt", "arm64") => "arm64",
        ("rpm", "x64") => "x86_64",
        ("rpm", "arm64") => "aarch64",
        _ => bail!("Unsupported package architecture"),
    })
}

pub fn version(a: &Approval, number: i64) -> Result<String> {
    ensure!(number > 0, "Missing GitHub Actions run number");

    let v = if let Some(schedule) = &a.snapshot.policy.schedule {
        a.version.replace(
            &format!("-{}.", schedule.suffix),
            &format!("+{}.{number}.", schedule.suffix),
        )
    } else {
        a.version.replacen('-', "~", 1)
    };

    ensure!(
        v.len() <= 124
            && v.bytes()
                .all(|b| b.is_ascii_alphanumeric() || b".+~_".contains(&b)),
        "Unsupported package version"
    );

    Ok(v)
}

pub async fn verify_rpm(path: &Path, delivery: &Delivery) -> Result<()> {
    let tmp = pgp::home()?;
    let key = delivery.key("rpm-package")?;
    let file = tmp.path().join("package.asc");
    fs::write(&file, &key.material).await?;

    let db = tmp.path().join("db");
    fs::create_dir(&db).await?;

    let command = || {
        let mut cmd = Command::new("rpmkeys");
        cmd.arg("--dbpath")
            .arg(&db)
            .args(["--define", "_keyring rpmdb"]);
        cmd
    };
    pgp::run(command().arg("--import").arg(&file)).await?;

    let out = pgp::run(
        command()
            .args([
                "--define",
                "_pkgverify_level all",
                "--checksig",
                "--verbose",
            ])
            .arg(path),
    )
    .await?;

    let output = format!(
        "{}\n{}",
        String::from_utf8_lossy(&out.stdout),
        String::from_utf8_lossy(&out.stderr)
    )
    .to_ascii_lowercase();

    ensure!(
        output.contains("signature")
            && output.contains("ok")
            && !output.contains("not ok")
            && !output.contains("notfound")
            && !output.contains("nokey"),
        "RPM signature verification failed"
    );

    Ok(())
}

pub async fn rpm(path: &Path, a: &Approval, arch: &str, number: i64) -> Result<String> {
    let out = pgp::run(
        Command::new("rpm")
            .args([
                "--noplugins",
                "-qp",
                "--nosignature",
                "--queryformat",
                "%{NAME}\\n%{ARCH}\\n%{EPOCHNUM}\\n%{VERSION}\\n%{RELEASE}",
            ])
            .arg(path),
    )
    .await?;

    let raw = std::str::from_utf8(&out.stdout)?;
    let lines = raw.lines().collect::<Vec<_>>();
    let [name, cpu, epoch, v, release] = lines.as_slice() else {
        bail!("Malformed RPM header")
    };

    ensure!(
        package_name(name)
            && a.snapshot
                .delivery
                .settings
                .repo("rpm")?
                .package_names
                .iter()
                .any(|n| n == name)
            && *cpu == native("rpm", arch)?
            && *epoch == "0"
            && *v == version(a, number)?
            && *release == "1",
        "RPM does not match approved build"
    );

    Ok((*name).into())
}

pub struct Deb {
    pub name: String,
    pub control: String,
}

pub async fn deb(path: &Path, a: &Approval, arch: &str, number: i64) -> Result<Deb> {
    let out = pgp::run(Command::new("dpkg-deb").arg("--field").arg(path)).await?;
    ensure!(out.stdout.len() <= 512 * 1024, "DEB control file too large");

    let raw = std::str::from_utf8(&out.stdout)?;
    let mut fields = BTreeMap::new();
    let mut seen = HashSet::new();
    let mut control = String::new();

    for line in raw.lines() {
        if !line.starts_with([' ', '\t']) {
            let (key, value) = line
                .split_once(':')
                .context("Invalid Debian control record")?;
            let key = key.to_ascii_lowercase();

            ensure!(
                !key.is_empty()
                    && key.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-')
                    && seen.insert(key.clone())
                    && !matches!(
                        key.as_str(),
                        "size" | "filename" | "sha256" | "sha512" | "md5sum" | "sha1"
                    ),
                "Unexpected control field"
            );

            fields.insert(key, value.trim());
        }

        ensure!(
            !line.is_empty() && !line.contains('\0'),
            "Unexpected control line"
        );

        control.push_str(line);
        control.push('\n');
    }

    let expected = format!("{}-1", version(a, number)?);
    let name = *fields.get("package").context("Missing DEB package name")?;
    ensure!(
        package_name(name)
            && a.snapshot
                .delivery
                .settings
                .repo("apt")?
                .package_names
                .iter()
                .any(|v| v == name)
            && fields.get("architecture") == Some(&native("apt", arch)?)
            && fields.get("version").is_some_and(|v| *v == expected),
        "DEB does not match approved build"
    );

    Ok(Deb {
        name: name.to_string(),
        control,
    })
}

pub fn metadata(
    a: &Approval,
    f: &Artifact,
    package_name: &str,
    base: &str,
    number: i64,
) -> Result<Package> {
    let d = &a.snapshot.delivery;
    let kind = f.repository.as_deref().context("Missing repository")?;
    let arch = f.arch.as_deref().context("Missing arch")?;
    let repository = d.settings.repo(kind)?;

    ensure!(
        repository.package_names.iter().any(|v| v == package_name),
        "Unauthorized package name"
    );

    let apt = kind == "apt";
    let (_, keyring) = d.keyring(kind)?;

    let base_url = format!(
        "{base}/v3/{}/{}/{}",
        a.organization,
        a.project,
        if apt { "deb" } else { "rpm" }
    );

    Ok(Package {
        repository: kind.into(),
        arch: arch.into(),
        file: f.name.clone(),
        sha256: f.sha256.clone(),
        package_name: package_name.into(),
        package_version: format!("{}-1", version(a, number)?),
        native_arch: native(kind, arch)?.into(),
        base_url,
        channel: a.channel.clone(),
        component: apt.then(|| repository.component.clone()),
        repo_id: (!apt).then(|| {
            format!(
                "better-apiv3-{}-{}-{}",
                a.organization, a.project, a.channel
            )
        }),
        key_sha256: sha(keyring),
        fingerprints: vec![d.key(kind)?.fingerprint()?.into()],
        package_fingerprints: if !apt {
            vec![d.key("rpm-package")?.fingerprint()?.into()]
        } else {
            vec![]
        },
        require_package_sig: !apt && repository.require_package_sig,
    })
}

pub fn path(pkg: &Package) -> String {
    let n = &pkg.package_name;
    if let Some(component) = &pkg.component {
        let prefix = if n.starts_with("lib") && n.len() >= 4 {
            &n[..4]
        } else {
            &n[..1]
        };

        format!("pool/{component}/{prefix}/{n}/{}.deb", pkg.sha256)
    } else {
        format!("Packages/{}.rpm", pkg.sha256)
    }
}

pub async fn upgrade(kind: &str, old: &str, new: &str) -> Result<()> {
    if kind == "apt" {
        pgp::run(Command::new("dpkg").args(["--compare-versions", new, "gt", old])).await?;
    } else {
        let out = pgp::run(
            Command::new("rpm")
                .args([
                    "--eval",
                    r#"%{lua:print(rpm.vercmp(os.getenv("NEXT_EVR"), os.getenv("CURRENT_EVR")))}"#,
                ])
                .env("NEXT_EVR", new)
                .env("CURRENT_EVR", old),
        )
        .await?;

        ensure!(
            std::str::from_utf8(&out.stdout)?.trim() == "1",
            "RPM version must increase"
        )
    }

    Ok(())
}
