use anyhow::{Context, Result, ensure};
use base64::{Engine, engine::general_purpose::STANDARD};
use std::{
    os::unix::fs::PermissionsExt,
    path::Path,
    process::{Output, Stdio},
    time::Duration,
};
use tokio::{fs, process::Command};

pub fn home() -> Result<tempfile::TempDir> {
    let tmp = tempfile::tempdir()?;
    std::fs::set_permissions(tmp.path(), std::fs::Permissions::from_mode(0o700))?;
    Ok(tmp)
}

pub fn gpg(home: &Path) -> Command {
    let mut c = Command::new("gpg");
    c.args([
        "--no-options",
        "--batch",
        "--no-tty",
        "--no-auto-key-retrieve",
        "--no-auto-check-trustdb",
        "--homedir",
    ])
    .arg(home)
    .env("LC_ALL", "C");

    c
}

pub async fn run(cmd: &mut Command) -> Result<Output> {
    cmd.stdin(Stdio::null())
        .kill_on_drop(true)
        .env("LC_ALL", "C");

    let out = tokio::time::timeout(Duration::from_secs(90), cmd.output())
        .await
        .context("Distribution command timed out")??;

    #[cfg(test)]
    if !out.status.success() {
        eprintln!(
            "{}: {}",
            cmd.as_std().get_program().to_string_lossy(),
            String::from_utf8_lossy(&out.stderr)
                .chars()
                .take(700)
                .collect::<String>()
        )
    }

    ensure!(
        out.status.success(),
        "Distribution command failed ({})",
        cmd.as_std().get_program().to_string_lossy()
    );

    Ok(out)
}

pub fn dearmor(armor: &str) -> Result<Vec<u8>> {
    let mut data = String::new();
    for line in armor.lines().skip(1) {
        if line.starts_with('-') || line.starts_with('=') {
            break;
        }

        if !line.contains(':') {
            data.push_str(line)
        }
    }

    ensure!(!data.is_empty(), "Empty key block");
    Ok(STANDARD.decode(data)?)
}

pub struct OpenKey {
    pub scheme: &'static str,
    pub armor: String,
    pub fingerprint: String,
}

pub async fn public(armored: &str) -> Result<OpenKey> {
    let key = armored.trim();
    ensure!(
        key.len() <= 32768
            && key.starts_with("-----BEGIN PGP PUBLIC KEY BLOCK-----")
            && key.ends_with("-----END PGP PUBLIC KEY BLOCK-----")
            && key.matches("-----BEGIN").count() == 1
            && key.matches("-----END").count() == 1,
        "Supply one armored public key"
    );

    let temp = home()?;
    let dir = temp.path();
    let input = dir.join("input");
    fs::write(&input, key).await?;

    let list = run(gpg(dir)
        .args(["--no-autostart", "--with-colons", "--show-keys"])
        .arg(&input))
    .await?;
    let list = std::str::from_utf8(&list.stdout)?;
    let mut keys = list.lines().filter(|l| l.starts_with("pub:"));

    let row = keys
        .next()
        .context("No primary public key")?
        .split(':')
        .collect::<Vec<_>>();

    ensure!(
        keys.next().is_none()
            && !list
                .lines()
                .any(|s| s.starts_with("sec:") || s.starts_with("ssb:"))
            && !matches!(row.get(1), Some(&"e" | &"r" | &"d" | &"i"))
            && row
                .get(11)
                .is_some_and(|v| v.contains('S') || v.contains('s')),
        "Unusable signing key"
    );

    let scheme = match row.get(3).copied() {
        Some("1" | "3")
            if row
                .get(2)
                .and_then(|v| v.parse::<usize>().ok())
                .is_some_and(|bits| bits >= 4096) =>
        {
            "openpgp-rsa4096"
        }
        Some("36") => "openpgp-pqc-mldsa87",
        _ => anyhow::bail!("Unsupported OpenPGP signing scheme"),
    };
    let fingerprint = list
        .lines()
        .find(|l| l.starts_with("fpr:"))
        .and_then(|l| l.split(':').nth(9))
        .context("Missing primary fingerprint")?;
    ensure!(valid(fingerprint), "Unexpected fingerprint");

    let binary = dearmor(key)?;
    let mut armor = String::from("-----BEGIN PGP PUBLIC KEY BLOCK-----\n\n");

    for line in STANDARD.encode(&binary).as_bytes().chunks(64) {
        armor.push_str(std::str::from_utf8(line)?);
        armor.push('\n');
    }

    if let Some(crc) = key.lines().find(|l| l.starts_with('=')) {
        ensure!(crc.len() == 5, "Invalid checksum");
        armor.push_str(crc);
        armor.push('\n');
    }

    armor.push_str("-----END PGP PUBLIC KEY BLOCK-----\n");

    Ok(OpenKey {
        scheme,
        armor,
        fingerprint: fingerprint.to_owned(),
    })
}

pub fn valid(value: &str) -> bool {
    matches!(value.len(), 40 | 64)
        && value
            .bytes()
            .all(|b| b.is_ascii_digit() || matches!(b, b'A'..=b'F'))
}

#[derive(serde::Serialize, serde::Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Signed {
    pub detached: String,
    pub inline: Option<String>,
}

pub async fn verify(key: &super::delivery::Public, data: &[u8], bytes: &[u8]) -> Result<Signed> {
    let signed: Signed = serde_json::from_slice(bytes)?;
    ensure!(
        signed.inline.is_some() == (key.usage == "apt")
            && signed.detached.starts_with("-----BEGIN PGP SIGNATURE-----"),
        "Invalid signature format"
    );

    let dir = home()?;
    let path = dir.path();
    fs::write(path.join("key.gpg"), dearmor(&key.material)?).await?;
    fs::write(path.join("unsigned"), data).await?;

    for (name, raw) in [
        ("sig", Some(&signed.detached)),
        ("inline", signed.inline.as_ref()),
    ] {
        let Some(raw) = raw else { continue };
        fs::write(path.join(name), raw).await?;
        let mut command = Command::new("gpgv");

        command.current_dir(path).args([
            "--homedir",
            ".",
            "--keyring",
            "./key.gpg",
            "--status-fd",
            "1",
        ]);

        if name == "sig" {
            command.args(["sig", "unsigned"]);
        } else {
            command.args(["--output", "clear", "inline"]);
        }

        let checked = run(&mut command).await?;
        let status = std::str::from_utf8(&checked.stdout)?;
        let sigs = status
            .lines()
            .filter_map(|s| s.strip_prefix("[GNUPG:] VALIDSIG "))
            .collect::<Vec<_>>();
        let fp = key.fingerprint()?;

        ensure!(
            sigs.len() == 1
                && sigs[0].split_ascii_whitespace().last() == Some(fp)
                && matches!(
                    sigs[0].split_ascii_whitespace().nth(7),
                    Some("8" | "9" | "10")
                ),
            "Unexpected signing key"
        );

        if name == "inline" {
            ensure!(
                fs::read(path.join("clear")).await? == data,
                "Clearsigned content differs from the verified release"
            )
        }
    }

    Ok(signed)
}
