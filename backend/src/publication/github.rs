use super::round;
use crate::{
    http::ApiError,
    jobs::Lease,
    release::{
        Result, conflict,
        files::{self, Saved},
        github::{self, Git, Purpose},
        runner::{self, Plan},
    },
    worker::Worker,
};
use chrono::Utc;
use reqwest::Method;
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::BTreeSet;

fn collision() -> ApiError {
    conflict(
        "RELEASE_CONFLICT",
        "GitHub 上已有同名版本，或发布内容已被更改",
    )
}

fn uncertain() -> ApiError {
    conflict(
        "RELEASE_UNCERTAIN",
        "无法确认 GitHub 是否已经受理，请核实后再恢复发布",
    )
}

#[derive(Deserialize)]
struct Release {
    id: i64,
    tag_name: String,
    name: String,
    target_commitish: String,
    body: String,
    draft: bool,
    prerelease: bool,
}

#[derive(Deserialize)]
struct Asset {
    id: i64,
    name: String,
    state: String,
    size: i64,
    digest: Option<String>,
}

impl Asset {
    fn matches(&self, f: &Saved) -> bool {
        self.id > 0
            && self.name == f.meta.name
            && self.state == "uploaded"
            && self.size == f.meta.bytes
            && self.digest.as_ref() == Some(&format!("sha256:{}", f.meta.sha256))
    }
}

fn parse<T: serde::de::DeserializeOwned>(v: Value) -> Result<T> {
    serde_json::from_value(v).map_err(|_| collision())
}

pub fn release_body(a: &crate::release::model::Approval) -> String {
    format!("{}\n\n<!-- apiv3-{} -->", markdown(&a.changes), a.id)
}

fn markdown(notes: &str) -> String {
    let text = notes.trim_start();
    if text
        .get(..9)
        .is_some_and(|s| s.eq_ignore_ascii_case("<summary>"))
        && let Some(n) = text.to_ascii_lowercase().find("</summary>")
    {
        let raw = &text[n + 10..];
        let trimmed = raw
            .strip_prefix("\r\n\r\n")
            .or_else(|| raw.strip_prefix("\n\n"))
            .unwrap_or(raw);

        if !trimmed.trim().is_empty() {
            return trimmed.into();
        }

        let mut out = String::new();
        for c in text[9..n]
            .replace("&lt;", "<")
            .replace("&gt;", ">")
            .replace("&amp;", "&")
            .chars()
        {
            if c.is_ascii_punctuation() {
                out.push('\\')
            }
            out.push(c);
        }

        return out;
    }

    notes.to_owned()
}

struct External<'a> {
    w: &'a Worker,
    lease: &'a Lease,
    git: &'a Git,
    plan: &'a Plan,
    files: Vec<Saved>,
    tag: String,
    body: String,
}

impl External<'_> {
    async fn api(&self, method: Method, path: &str, body: Option<&Value>) -> Result<Value> {
        self.git
            .request(
                &self.plan.a.snapshot.source,
                Purpose::Release,
                method,
                path,
                body,
            )
            .await
    }

    async fn tag(&self) -> Result<bool> {
        let result = self
            .api(
                Method::GET,
                &format!("/git/ref/tags/{}", github::segment(&self.tag)),
                None,
            )
            .await;

        match result {
            Err(e) if e.status() == 404 => Ok(false),
            Err(e) => Err(e),
            Ok(v)
                if v["object"]["type"] == "commit" && v["object"]["sha"] == self.plan.a.commit =>
            {
                Ok(true)
            }
            _ => Err(conflict("TAG_CONFLICT", "GitHub 标签指向的提交不匹配")),
        }
    }

    async fn validate(&self, tx: &tokio_postgres::Transaction<'_>) -> Result<()> {
        let plan = runner::lock(tx, self.lease).await?;
        if plan.id != self.plan.id || plan.state != self.plan.state {
            return Err(round::invalid());
        }

        round::validate(tx, plan.id, &plan.a).await?;
        if !round::completed(tx, plan.id, "prepare").await? {
            return Err(round::invalid());
        }

        Ok(())
    }

    async fn mark_incomplete(&self, name: &str) -> Result<()> {
        let mut db = self.w.db.get().await?;
        let tx = db.transaction().await?;
        self.validate(&tx).await?;

        if tx
            .execute(
                "UPDATE release_effects SET state = 'failed', updated_at = clock_timestamp()
                 WHERE plan_id = $1 AND name = $2 AND state = 'intent'",
                &[&self.plan.id, &name],
            )
            .await?
            != 1
        {
            return Err(uncertain());
        }

        tx.commit().await?;
        Ok(())
    }

    async fn intent(&self, name: &str, detail: Value) -> Result<bool> {
        let mut db = self.w.db.get().await?;
        let tx = db.transaction().await?;
        self.validate(&tx).await?;

        let n = tx
            .execute(
                "INSERT INTO release_effects (plan_id, name, state, detail)
                 VALUES ($1, $2, 'intent', $3)
                 ON CONFLICT (plan_id, name) DO UPDATE
                 SET state = 'intent', updated_at = clock_timestamp()
                 WHERE release_effects.state = 'failed'
                   AND release_effects.detail = EXCLUDED.detail",
                &[&self.plan.id, &name, &detail],
            )
            .await?;

        tx.commit().await?;
        Ok(n == 1)
    }

    async fn confirm(&self, name: &str, id: i64, detail: Value) -> Result<()> {
        let mut db = self.w.db.get().await?;
        let tx = db.transaction().await?;
        self.validate(&tx).await?;

        let r = tx
            .execute(
                "INSERT INTO release_effects (plan_id, name, state, external_id, detail)
                 VALUES ($1, $2, 'confirmed', $3, $4)
                 ON CONFLICT (plan_id, name) DO UPDATE
                 SET
                     state = 'confirmed',
                     external_id = $3,
                     detail = $4,
                     updated_at = clock_timestamp()
                 WHERE release_effects.external_id IS NULL OR release_effects.external_id = $3",
                &[&self.plan.id, &name, &id.to_string(), &detail],
            )
            .await?;
        if r != 1 {
            return Err(collision());
        }

        if name == "github.publish" {
            tx.execute(
                "UPDATE release_descriptions
                 SET github_published_at = coalesce(github_published_at, clock_timestamp())
                 WHERE id = $1",
                &[&self.plan.a.id],
            )
            .await?;
        }

        tx.commit().await?;
        Ok(())
    }

    async fn find(&self) -> Result<i64> {
        let existing = self
            .w
            .db
            .get()
            .await?
            .query_opt(
                "SELECT external_id FROM release_effects
                 WHERE plan_id = $1 AND name = 'github.draft'",
                &[&self.plan.id],
            )
            .await?;
        if let Some(id) = existing.as_ref().and_then(|r| r.get::<_, Option<&str>>(0)) {
            return id.parse().map_err(|_| collision());
        }

        if self.tag().await? {
            return Err(collision());
        }

        let mut candidates = vec![];
        for page in 1..=10 {
            let list = self
                .api(
                    Method::GET,
                    &format!("/releases?per_page=100&page={page}"),
                    None,
                )
                .await?;
            let entries = list.as_array().ok_or_else(uncertain)?;

            for item in entries.iter().filter(|r| r["tag_name"] == self.tag) {
                candidates.push(parse::<Release>(item.clone())?)
            }

            if entries.len() < 100 {
                break;
            }
            if page == 10 {
                return Err(uncertain());
            }
        }

        let record = match candidates.len() {
            0 => {
                let a = &self.plan.a;
                if !self
                    .intent("github.draft", json!({"tag": self.tag, "commit": a.commit}))
                    .await?
                {
                    return Err(uncertain());
                }

                let request = json!({
                    "tag_name": self.tag,
                    "name": self.tag,
                    "target_commitish": a.commit,
                    "body": self.body,
                    "draft": true,
                    "prerelease": a.snapshot.policy.prerelease
                });

                parse(self.api(Method::POST, "/releases", Some(&request)).await?)?
            }
            1 => candidates.pop().unwrap(),
            _ => return Err(collision()),
        };

        if !record.draft || !self.matches(&record) {
            return Err(collision());
        }

        self.confirm("github.draft", record.id, json!({"tag": self.tag}))
            .await?;
        Ok(record.id)
    }

    fn matches(&self, r: &Release) -> bool {
        r.id > 0
            && r.tag_name == self.tag
            && r.name == self.tag
            && r.target_commitish == self.plan.a.commit
            && r.body == self.body
            && r.prerelease == self.plan.a.snapshot.policy.prerelease
    }

    async fn get(&self, id: i64) -> Result<Release> {
        let r: Release = parse(
            self.api(Method::GET, &format!("/releases/{id}"), None)
                .await?,
        )?;

        if r.id != id || !self.matches(&r) {
            return Err(collision());
        }

        Ok(r)
    }

    async fn assets(&self, r: &Release, stage: bool) -> Result<()> {
        let id = r.id;
        let mut found = BTreeSet::new();

        for page in 1..=2 {
            let assets: Vec<Asset> = parse(
                self.api(
                    Method::GET,
                    &format!("/releases/{id}/assets?per_page=100&page={page}"),
                    None,
                )
                .await?,
            )?;

            for asset in &assets {
                if !found.insert(asset.name.clone()) {
                    return Err(collision());
                }

                let f = self
                    .files
                    .iter()
                    .find(|f| f.meta.name == asset.name)
                    .ok_or_else(collision)?;
                let effect = format!("github.asset:{}", asset.name);

                if asset.matches(f) {
                    if stage {
                        self.confirm(&effect, asset.id, json!({"sha256": f.meta.sha256}))
                            .await?
                    }
                } else if stage
                    && r.draft
                    && asset.id > 0
                    && asset.size == 0
                    && asset.state == "starter"
                {
                    let owned = self
                        .w
                        .db
                        .get()
                        .await?
                        .query_opt(
                            "SELECT FROM release_effects
                             WHERE plan_id = $1
                               AND name = $2
                               AND state = 'intent'
                               AND detail->>'sha256' = $3",
                            &[&self.plan.id, &effect, &f.meta.sha256],
                        )
                        .await?
                        .is_some();
                    if !owned {
                        return Err(collision());
                    }

                    self.intent(
                        &format!("github.incomplete:{}", asset.id),
                        json!({"name": asset.name}),
                    )
                    .await?;

                    self.api(
                        Method::DELETE,
                        &format!("/releases/assets/{}", asset.id),
                        None,
                    )
                    .await?;

                    self.mark_incomplete(&effect).await?;
                    found.remove(&asset.name);
                } else {
                    return Err(collision());
                }
            }

            if assets.len() < 100 {
                break;
            }
        }

        for f in self.files.iter().filter(|f| !found.contains(&f.meta.name)) {
            if !stage || !r.draft {
                return Err(collision());
            }

            let effect = format!("github.asset:{}", f.meta.name);
            let stream = self.w.store.read(&f.object).await?;
            let first = self
                .intent(&effect, json!({"sha256": f.meta.sha256}))
                .await?;

            if !first {
                return Err(uncertain());
            }

            let body = reqwest::Body::wrap_stream(stream.into_data_stream());
            let uploaded: Asset = parse(
                self.git
                    .upload_asset(
                        &self.plan.a.snapshot.source,
                        id,
                        &f.meta.name,
                        f.meta.bytes,
                        body,
                    )
                    .await?,
            )?;

            if !uploaded.matches(f) {
                return Err(collision());
            }

            self.confirm(&effect, uploaded.id, json!({"sha256": f.meta.sha256}))
                .await?;
        }

        Ok(())
    }

    async fn execute(&self, stage: bool) -> Result<()> {
        let id = self.find().await?;
        let r = self.get(id).await?;
        self.assets(&r, stage).await?;

        if stage {
            if !r.draft {
                return Err(collision());
            }

            self.assets(&r, false).await?;
            return Ok(());
        }

        if r.draft {
            if self.tag().await? {
                return Err(collision());
            }

            if !self
                .intent("github.publish", json!({"release": id}))
                .await?
            {
                return Err(uncertain());
            }

            self.api(
                Method::PATCH,
                &format!("/releases/{id}"),
                Some(&json!({
                    "draft": false,
                    "make_latest": if r.prerelease { "false" } else { "true" }
                })),
            )
            .await?;
        }

        let latest = self.get(id).await?;
        if latest.draft || !self.tag().await? {
            return Err(uncertain());
        }

        self.assets(&latest, false).await?;
        self.confirm(
            "github.publish",
            id,
            json!({
                "tag": self.tag,
                "commit": self.plan.a.commit,
                "verifiedAt": Utc::now()
            }),
        )
        .await
    }
}

pub async fn execute(w: &Worker, lease: &Lease, plan: &Plan, stage: bool) -> Result<()> {
    let a = &plan.a;
    if !a.snapshot.policy.github || a.scheduled() {
        return Err(round::invalid());
    }

    let git = w.git.as_deref().ok_or_else(crate::release::unavailable)?;
    let files = files::load(&**w.db.get().await?, a.id, plan.attempt).await?;
    files::complete(a, &files)?;

    let files = files
        .into_iter()
        .filter(|f| f.meta.publish)
        .collect::<Vec<_>>();
    let body = release_body(a);

    let work = External {
        w,
        lease,
        git,
        plan,
        files,
        tag: format!("v{}", a.version),
        body,
    };

    work.execute(stage).await
}
