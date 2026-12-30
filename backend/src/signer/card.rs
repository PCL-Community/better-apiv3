use crate::publication::pgp;
use anyhow::{Result, ensure};
use std::path::{Path, PathBuf};
use tokio::process::Command;

#[derive(Clone)]
pub struct Card {
    pub home: PathBuf,
    pub fingerprint: String,
    #[cfg(test)]
    pub test: bool,
}

impl Card {
    pub fn new(home: PathBuf, fingerprint: String) -> Self {
        Self {
            home,
            fingerprint,
            #[cfg(test)]
            test: false,
        }
    }

    pub async fn check(&self) -> Result<()> {
        use std::os::unix::fs::MetadataExt;

        let metadata = std::fs::symlink_metadata(&self.home)?;
        ensure!(
            pgp::valid(&self.fingerprint)
                && self.home.is_absolute()
                && metadata.is_dir()
                && metadata.mode() & 0o077 == 0
                && metadata.uid() == rustix::process::geteuid().as_raw(),
            "Invalid GnuPG device home"
        );

        #[cfg(test)]
        if self.test {
            return Ok(());
        }

        let out = pgp::run(pgp::gpg(&self.home).args([
            "--with-colons",
            "--list-secret-keys",
            &self.fingerprint,
        ]))
        .await?;
        let mut available = false;

        for line in std::str::from_utf8(&out.stdout)?
            .lines()
            .filter(|l| l.starts_with("sec:") || l.starts_with("ssb:"))
        {
            let fields = line.split(':').collect::<Vec<_>>();
            if fields.get(11).is_some_and(|s| s.contains('s')) {
                ensure!(
                    fields
                        .get(14)
                        .is_some_and(|s| s.len() >= 8 && s.bytes().all(|c| c.is_ascii_hexdigit())),
                    "Expected a hardware signing key"
                );

                available = true;
            }
        }

        ensure!(available, "No card signing key available");
        Ok(())
    }

    pub async fn rpm(&self, file: &Path) -> Result<()> {
        self.check().await?;
        pgp::run(
            Command::new("rpmsign")
                .env("GNUPGHOME", &self.home)
                .args([
                    "--define",
                    "_openpgp_sign gpg",
                    "--define",
                    &format!("_gpg_name {}", self.fingerprint),
                    "--define",
                    &format!("_openpgp_sign_id {}", self.fingerprint),
                    "--resign",
                ])
                .arg(file),
        )
        .await?;

        Ok(())
    }

    pub async fn sign(&self, data: &[u8], clear: bool) -> Result<Vec<u8>> {
        self.check().await?;

        let dir = pgp::home()?;
        let input = dir.path().join("statement");
        tokio::fs::write(&input, data).await?;

        let output = pgp::run(
            pgp::gpg(&self.home)
                .args([
                    "--armor",
                    "--digest-algo",
                    "SHA512",
                    "--local-user",
                    &self.fingerprint,
                    "--output",
                    "-",
                    if clear {
                        "--clearsign"
                    } else {
                        "--detach-sign"
                    },
                ])
                .arg(input),
        )
        .await?;

        Ok(output.stdout)
    }
}
