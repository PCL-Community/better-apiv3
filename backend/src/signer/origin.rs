use crate::dsse;
use crate::publication::wire::Authorization;
use crate::release::{
    files::Artifact,
    github::{self, ISSUER, Run},
    model::{self, Approval, Baseline, Descriptor},
    sha,
};
use anyhow::{Context, Result, ensure};
use base64::{Engine, engine::general_purpose::STANDARD};
use jsonwebtoken::jwk::JwkSet;
use reqwest::Client;
use secrecy::{ExposeSecret, SecretString};
use serde_json::Value;
use std::collections::HashSet;

pub struct Origin {
    client: Client,
    token: SecretString,
    api: String,
    jwks: String,
}

impl Origin {
    pub fn new(client: Client, token: SecretString) -> Self {
        Self {
            client,
            token,
            api: "https://api.github.com".into(),
            jwks: format!("{ISSUER}/.well-known/jwks"),
        }
    }

    #[cfg(test)]
    pub(crate) fn fixture(client: Client, url: &str) -> Self {
        Self {
            client,
            token: "fixture-app".into(),
            api: url.into(),
            jwks: format!("{url}/.well-known/jwks"),
        }
    }

    async fn get(&self, a: &Approval, path: &str) -> Result<Value> {
        let res = self
            .client
            .get(format!("{}/repos/{}/{}", self.api, a.repository, path))
            .bearer_auth(self.token.expose_secret())
            .header("X-GitHub-Api-Version", "2026-03-10")
            .header("Accept", "application/vnd.github+json")
            .send()
            .await?
            .error_for_status()?;

        Ok(serde_json::from_slice(
            &github::limited(res, 2 << 20).await?,
        )?)
    }

    async fn file(&self, a: &Approval, path: &str) -> Result<Vec<u8>> {
        ensure!(
            model::path(path) && model::commit(&a.commit),
            "Invalid repository path or commit"
        );

        let v = self
            .get(a, &format!("contents/{path}?ref={}", a.commit))
            .await?;

        ensure!(
            v["type"] == "file" && v["encoding"] == "base64",
            "Expected a repository file"
        );

        let raw = STANDARD.decode(
            v["content"]
                .as_str()
                .context("Missing content")?
                .replace(['\n', '\r'], ""),
        )?;

        ensure!(
            raw.len() <= 1 << 20 && v["size"] == raw.len(),
            "Source file size mismatch"
        );

        Ok(raw)
    }

    pub async fn workflow(
        &self,
        a: &Approval,
        auth: &Authorization,
        completed: bool,
    ) -> Result<Run> {
        let source = &a.snapshot.source;
        ensure!(auth.run_id > 0 && auth.attempt > 0, "Missing run");
        let run: Run = serde_json::from_value(
            self.get(a, &format!("actions/runs/{}", auth.run_id))
                .await?,
        )?;

        ensure!(
            run.id == auth.run_id
                && run.matches(
                    source,
                    &a.workflow,
                    &a.run_title(auth.attempt),
                    Some(&a.commit)
                )
                && run.run_started_at.timestamp() >= a.issued_at.timestamp() - 10
                && if completed {
                    run.status == "completed" && run.conclusion.as_deref() == Some("success")
                } else {
                    run.status == "in_progress" && run.conclusion.is_none()
                },
            "Unexpected GitHub Actions run"
        );

        let branch = self
            .get(a, &format!("branches/{}", github::segment(&a.branch)))
            .await?;

        ensure!(
            branch["protected"] == true,
            "Release branch is not protected"
        );

        if branch["commit"]["sha"] != a.commit {
            let cmp = self
                .get(
                    a,
                    &format!("compare/{}...{}", a.commit, github::segment(&a.branch)),
                )
                .await?;

            ensure!(
                matches!(cmp["status"].as_str(), Some("ahead" | "identical")),
                "Commit is no longer on the protected branch"
            );
        }

        ensure!(
            Descriptor::parse(&self.file(a, ".apiv3/release.yml").await?)? == source.descriptor,
            "Build descriptor changed"
        );

        for (file, digest) in &source.workflows {
            ensure!(
                model::workflow(file)
                    && sha(self.file(a, &format!(".github/workflows/{file}")).await?) == *digest,
                "Workflow differs from local policy"
            )
        }

        Ok(run)
    }

    pub async fn published(&self, a: &Approval, files: &[Artifact]) -> Result<()> {
        let tag = format!("v{}", a.version);
        let reference = self
            .get(a, &format!("git/ref/tags/{}", github::segment(&tag)))
            .await?;

        ensure!(
            reference["object"]["type"] == "commit" && reference["object"]["sha"] == a.commit,
            "Tag does not resolve to the approved commit"
        );

        let release = self
            .get(a, &format!("releases/tags/{}", github::segment(&tag)))
            .await?;
        let id = release["id"]
            .as_i64()
            .filter(|id| *id > 0)
            .context("Missing public release")?;

        ensure!(
            release["draft"] == false
                && release["tag_name"] == tag
                && release["name"] == tag
                && release["target_commitish"] == a.commit
                && release["prerelease"] == a.snapshot.policy.prerelease
                && release["body"] == crate::publication::github::release_body(a),
            "Public release differs from the approved release"
        );

        let mut seen = HashSet::new();
        for page in 1..=2 {
            let raw = self
                .get(a, &format!("releases/{id}/assets?per_page=100&page={page}"))
                .await?;
            let assets = raw.as_array().context("Missing release asset list")?;

            for item in assets {
                let expected = files
                    .iter()
                    .find(|f| f.publish && item["name"] == f.name)
                    .context("Unexpected asset")?;

                ensure!(
                    seen.insert(expected.name.as_str())
                        && item["state"] == "uploaded"
                        && item["size"] == expected.bytes
                        && item["digest"] == format!("sha256:{}", expected.sha256),
                    "Public asset differs from the proved build"
                );
            }

            if assets.len() < 100 {
                break;
            }
        }

        ensure!(
            seen.len() == files.iter().filter(|f| f.publish).count(),
            "Missing release assets"
        );

        Ok(())
    }

    pub async fn history(&self, a: &Approval, commit: &str) -> Result<()> {
        ensure!(
            model::commit(commit) && commit != a.commit,
            "Commit was already published"
        );

        let cmp = self
            .get(a, &format!("compare/{commit}...{}", a.commit))
            .await?;

        ensure!(
            cmp["status"] == "ahead",
            "Scheduled commit does not advance the published branch"
        );

        Ok(())
    }

    pub async fn baseline(&self, a: &Approval) -> Result<Baseline> {
        let d = &a.snapshot.source.descriptor;
        Ok(d.source_version(&self.file(a, &d.build.version_file).await?)?)
    }

    pub async fn keys(&self) -> Result<JwkSet> {
        let res = self
            .client
            .get(&self.jwks)
            .send()
            .await?
            .error_for_status()?;

        Ok(serde_json::from_slice(
            &github::limited(res, 256 << 10).await?,
        )?)
    }

    pub async fn evidence(
        &self,
        a: &Approval,
        auth: &Authorization,
    ) -> Result<(Vec<Artifact>, i64)> {
        let run = self.workflow(a, auth, true).await?;
        let keys = self.keys().await?;
        let mut files = vec![];
        let mut seen = HashSet::new();
        let plan = sha(dsse::decode(&auth.approval, 1 << 20)?);

        ensure!(
            (1..=128).contains(&auth.files.len()),
            "Invalid evidence count"
        );

        for item in &auth.files {
            let raw = dsse::decode(&item.metadata, 16384)?;
            let aud = format!("apiv3:v1:{}:{plan}:{}", a.id, sha(&raw));
            let c = github::archived(&keys, &item.evidence, &aud, a, &run, item.received_at)?;
            ensure!(seen.insert(c.jti), "Duplicate GitHub Actions receipt");

            files.push(serde_json::from_slice(&raw)?);
        }

        crate::release::files::manifest(a, files.iter())?;
        Ok((files, run.run_number))
    }
}
