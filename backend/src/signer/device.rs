use crate::{
    dsse::{self, DELEGATION, Envelope, Key, Signature},
    publication::trust::{Bundle, PolicyFile},
};
use anyhow::{Context, Result, ensure};
use base64::{Engine, engine::general_purpose::STANDARD};
use chrono::Utc;
use serde::{Deserialize, de::DeserializeOwned};
use std::{
    fs::{self, OpenOptions},
    io::{Read, Write},
    os::unix::fs::{MetadataExt, OpenOptionsExt},
    path::{Path, PathBuf},
    process::Stdio,
    time::Duration,
};
use tokio::{io::AsyncWriteExt, process::Command};

pub fn read(path: &Path, max: u64, secret: bool) -> Result<Vec<u8>> {
    let mut file = OpenOptions::new()
        .read(true)
        .custom_flags((rustix::fs::OFlags::NOFOLLOW | rustix::fs::OFlags::NONBLOCK).bits() as i32)
        .open(path)?;
    let metadata = file.metadata()?;

    ensure!(
        metadata.is_file() && metadata.len() <= max && metadata.len() > 0,
        "Invalid input file"
    );

    if secret {
        ensure!(
            (metadata.uid() == rustix::process::geteuid().as_raw() || metadata.uid() == 0)
                && metadata.mode() & 0o077 == 0,
            "Expected a private credential file"
        );
    }

    let mut bytes = Vec::with_capacity(metadata.len() as usize);
    Read::by_ref(&mut file)
        .take(max + 1)
        .read_to_end(&mut bytes)?;

    ensure!(
        bytes.len() as u64 == metadata.len(),
        "File changed during read"
    );

    Ok(bytes)
}

pub fn json<T: DeserializeOwned>(path: &Path) -> Result<T> {
    Ok(serde_json::from_slice(&read(path, 1 << 20, false)?)?)
}

pub fn save(path: &Path, bytes: &[u8]) -> Result<()> {
    let mut f = OpenOptions::new()
        .create_new(true)
        .write(true)
        .mode(0o600)
        .open(path)?;
    f.write_all(bytes)?;
    f.sync_all()?;

    Ok(())
}

pub fn yaml<T: DeserializeOwned>(path: &Path) -> Result<T> {
    trusted(path)?;
    let bytes = read(path, 1 << 20, false)?;
    if bytes.iter().find(|b| !b.is_ascii_whitespace()) == Some(&b'{') {
        return Ok(serde_json::from_slice(&bytes)?);
    }

    serde_saphyr::from_str(std::str::from_utf8(&bytes)?)
        .map_err(|_| anyhow::anyhow!("Invalid signer YAML"))
}

fn trusted(path: &Path) -> Result<()> {
    let m = fs::metadata(path)?;
    ensure!(
        m.is_file()
            && m.mode() & 0o022 == 0
            && (m.uid() == 0 || m.uid() == rustix::process::geteuid().as_raw()),
        "Untrusted file or executable"
    );

    Ok(())
}

#[derive(Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Hardware {
    pub helper: PathBuf,
    pub module: PathBuf,
    pub serial: String,
    pub object_id: String,
    pub pin_file: PathBuf,
}

impl Hardware {
    pub fn check(&self) -> Result<()> {
        ensure!(
            self.helper.is_absolute()
                && self.module.is_absolute()
                && self.pin_file.is_absolute()
                && (1..=16).contains(&self.serial.len())
                && self.serial.trim() == self.serial
                && (2..=256).contains(&self.object_id.len())
                && self.object_id.to_ascii_lowercase() == self.object_id
                && hex::decode(&self.object_id).is_ok(),
            "Invalid PKCS#11 settings"
        );

        ensure!(
            fs::metadata(&self.helper)?.mode() & 0o111 != 0,
            "The PKCS#11 helper is not executable"
        );

        let pin = fs::symlink_metadata(&self.pin_file)?;
        ensure!(
            pin.is_file()
                && (pin.uid() == 0 || pin.uid() == rustix::process::geteuid().as_raw())
                && pin.mode() & 0o077 == 0
                && (1..=1025).contains(&pin.len()),
            "Expected a private PIN file"
        );

        trusted(&self.helper)?;
        trusted(&self.module)?;
        Ok(())
    }

    pub async fn sign(&self, purpose: &str, bytes: &[u8]) -> Result<Vec<u8>> {
        self.check()?;

        let mut child = Command::new(&self.helper)
            .env_clear()
            .env("PATH", "/usr/bin:/bin")
            .arg(purpose)
            .arg(&self.module)
            .arg(&self.serial)
            .arg(&self.object_id)
            .arg(&self.pin_file)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .kill_on_drop(true)
            .spawn()?;

        tokio::time::timeout(Duration::from_secs(120), async {
            let mut stdin = child.stdin.take().context("No PKCS#11 helper input pipe")?;
            stdin.write_all(bytes).await?;
            drop(stdin);

            let out = child.wait_with_output().await?;
            ensure!(
                out.status.success() && (1..=4627).contains(&out.stdout.len()),
                "Device failed to return a signature"
            );

            Ok(out.stdout)
        })
        .await
        .context("Device request timed out")?
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Root {
    key_id: String,
    device: Hardware,
}

pub async fn root(args: &[&str]) -> Result<()> {
    let [op, policy, roots, parameters @ ..] = args else {
        anyhow::bail!("Expected root sign, combine or verify")
    };
    let pair: [Key; 2] = json(roots.as_ref())?;
    let raw = read(policy.as_ref(), 524288, false)?;
    let file: PolicyFile = serde_json::from_slice(&raw)?;

    file.check(&pair)?;
    ensure!(file.expires_at > Utc::now(), "Delegation expired");

    let message = dsse::pae(DELEGATION, &raw)?;
    match (*op, parameters) {
        ("sign", [config, output]) => {
            let config: Root = yaml(config.as_ref())?;
            let key = pair
                .iter()
                .find(|k| k.keyid == config.key_id)
                .context("Unrecognized offline root")?;
            ensure!(!Path::new(output).exists(), "Use a new output path");

            let result = config.device.sign(key.algorithm.name(), &message).await?;
            key.verify(&message, &result)?;
            save(
                output.as_ref(),
                &serde_json::to_vec(&Signature {
                    keyid: key.keyid.clone(),
                    sig: STANDARD.encode(result),
                })?,
            )?;
        }
        ("combine", [one, two, output]) => {
            let delegation = Envelope::seal(
                DELEGATION,
                &raw,
                [json(one.as_ref())?, json(two.as_ref())?],
                &pair,
            )?;

            let result = serde_json::to_vec(&Bundle {
                roots: pair,
                delegation,
            })?;
            ensure!(result.len() <= 524288, "Delegation file exceeds 512 KiB");

            save(output.as_ref(), &result)?;
        }
        ("verify", [input]) => {
            let bundle: Bundle = json(input.as_ref())?;
            let bytes = bundle.delegation.verify(DELEGATION, &pair)?;
            ensure!(
                bundle.roots == pair && bytes == raw,
                "Unexpected roots or policy"
            );
        }
        _ => anyhow::bail!(
            "Expected root sign POLICIES ROOTS DEVICE OUTPUT, \
             root combine POLICIES ROOTS FIRST SECOND OUTPUT, \
             or root verify POLICIES ROOTS BUNDLE"
        ),
    }

    println!(
        "Policy revision {} for {} channel(s), valid until {}",
        file.revision,
        file.policies.len(),
        file.expires_at
    );

    Ok(())
}
