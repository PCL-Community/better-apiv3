use super::{
    catalog, feed, linux, pgp, publish,
    round::{self, invalid},
    trust::Authority,
    wire::{Index, Package},
};
use crate::{
    dsse::{self, Envelope},
    http::ApiError,
    jobs::Lease,
    release::{
        self, Result, files,
        model::Approval,
        runner::{self, Plan},
    },
    storage::Object,
    worker::Worker,
};
use base64::{Engine, engine::general_purpose::STANDARD};
use chrono::{DateTime, TimeDelta, Utc};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::collections::BTreeMap;
use tokio_postgres::{GenericClient, Transaction};
use uuid::Uuid;

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct History {
    pub head: Envelope,
    pub index: String,
    pub number: i64,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Stamp {
    pub action: String,
    pub arch: String,
    pub issued_at: DateTime<Utc>,
    pub expires_at: DateTime<Utc>,
    pub revision: i64,
    pub number: i64,
    pub earlier: Vec<History>,
}

fn error(e: impl std::fmt::Display) -> ApiError {
    eprintln!("Distribution validation: {e}");
    release::conflict(
        "DISTRIBUTION_INVALID",
        "请检查分发目标的安装包、签名和构建信息",
    )
}

pub fn names(a: &Approval) -> Vec<(String, String)> {
    let p = &a.snapshot.policy;
    let mut list = vec![];

    if p.sparkle {
        for target in p.targets.iter().filter(|t| t.platform == "macos") {
            list.push(("sparkle".into(), target.arch.clone()))
        }
    }

    for kind in &p.repositories {
        if kind == "apt" {
            list.push((kind.clone(), "all".into()))
        } else {
            for target in p.targets.iter().filter(|t| t.platform == "linux") {
                list.push((kind.clone(), target.arch.clone()))
            }
        }
    }

    list
}

pub async fn inspect(w: &Worker, plan: &Plan) -> Result<Vec<Package>> {
    let a = &plan.a;
    if plan.action != "publish"
        || !a.snapshot.policy.sparkle && a.snapshot.policy.repositories.is_empty()
    {
        return Ok(vec![]);
    }

    let number: i64 =
        w.db.get()
            .await?
            .query_one(
                "SELECT run_number FROM build_attempts WHERE plan_id = $1 AND attempt = $2",
                &[&a.id, &plan.attempt],
            )
            .await?
            .get(0);

    let list = files::load(&**w.db.get().await?, a.id, plan.attempt).await?;
    let mut packages = vec![];

    for f in &list {
        if f.meta.repository.is_none() && !f.meta.sparkle {
            continue;
        }

        let tmp = pgp::home().map_err(error)?;
        let path = tmp.path().join("package");
        let mut out = tokio::fs::File::create(&path).await.map_err(error)?;
        w.store.download(&f.object, &mut out).await?;
        drop(out);

        let arch = f.meta.arch.as_deref().ok_or_else(invalid)?;
        if f.meta.sparkle {
            let data = tokio::fs::read(&path).await.map_err(error)?;
            let sig = dsse::decode(f.meta.sparkle_signature.as_deref().ok_or_else(invalid)?, 64)
                .map_err(error)?;

            crate::signer::archive::verify(
                &data,
                &sig,
                &a.snapshot.delivery.key("archive")?.material,
            )
            .map_err(error)?;

            continue;
        }

        let name = if f.meta.repository.as_deref() == Some("apt") {
            linux::deb(&path, a, arch, number)
                .await
                .map_err(error)?
                .name
        } else {
            linux::verify_rpm(&path, &a.snapshot.delivery)
                .await
                .map_err(error)?;
            linux::rpm(&path, a, arch, number).await.map_err(error)?
        };

        packages.push(linux::metadata(a, &f.meta, &name, publish::base(w)?, number).map_err(error)?)
    }

    if !packages.is_empty()
        && let Some(prior) = round::previous(&**w.db.get().await?, a.channel_id).await?
    {
        let (_, index) = prior
            .verify(&prior.delegation.pins(), a.channel_id)
            .map_err(error)?;

        for old in index
            .targets
            .into_iter()
            .flat_map(|t| t.repository_packages)
        {
            if let Some(new) = packages.iter().find(|p| {
                p.repository == old.repository
                    && p.arch == old.arch
                    && p.package_name == old.package_name
            }) {
                linux::upgrade(&new.repository, &old.package_version, &new.package_version)
                    .await
                    .map_err(error)?;
            }
        }
    }

    Ok(packages)
}

pub async fn previous(
    db: &impl GenericClient,
    a: &Approval,
    kind: &str,
    arch: &str,
    count: usize,
) -> Result<Vec<History>> {
    if count == 0 {
        return Ok(vec![]);
    }

    let mut list = vec![];
    for row in db
        .query(
            "SELECT DISTINCT h.envelope, i.body, b.run_number, h.sequence
             FROM repository_snapshots s
             JOIN repository_snapshot_packages f ON f.snapshot_id = s.id
             JOIN release_plans p ON p.id = f.release_id
             JOIN build_attempts b ON b.plan_id = p.id AND b.attempt = p.attempt
             JOIN signed_heads h ON h.channel_id = s.channel_id
               AND h.release_id = p.release_id
               AND h.action = 'publish'
             JOIN release_indexes i ON h.project_id = i.project_id AND h.index_digest = i.digest
             WHERE s.channel_id = $1
               AND s.format = $2
               AND s.arch = $3
               AND s.is_current
               AND p.id <> $4
               AND h.epoch = $5
               AND h.policy_version = $6
             ORDER BY h.sequence DESC LIMIT $7",
            &[
                &a.channel_id,
                &kind,
                &arch,
                &a.id,
                &a.snapshot.policy.epoch,
                &a.snapshot.policy.policy_version,
                &(count as i64),
            ],
        )
        .await?
    {
        list.push(History {
            head: round::parse(row.get(0))?,
            index: STANDARD.encode(row.get::<_, &[u8]>(1)),
            number: row.get(2),
        });
    }

    Ok(list)
}

fn repo_arch(kind: &str, arch: &str) -> Result<String> {
    Ok(if kind == "rpm" {
        linux::native(kind, arch).map_err(error)?
    } else {
        "all"
    }
    .into())
}

struct Material {
    kind: String,
    name: String,
    stamp: Stamp,
    body: Vec<u8>,
    keys: Vec<String>,
    documents: BTreeMap<String, Vec<u8>>,
    files: Vec<(catalog::Item, Object)>,
}

async fn material(
    w: &Worker,
    plan: &Plan,
    p: &Authority,
    index: &Index,
    kind: String,
    arch: String,
) -> Result<Material> {
    let a = &plan.a;
    let name = format!("{kind}:{arch}");

    let db = w.db.get().await?;
    let row = db
        .query_one(
            "SELECT
                 1 + coalesce(
                     (
                         SELECT max((context->>'revision')::bigint) FROM signing_rounds
                         WHERE channel_id = $1 AND name = $2
                     ),
                     0
                 ),
                 (
                     SELECT b.run_number FROM build_attempts b
                     JOIN release_plans p ON p.id = b.plan_id AND p.attempt = b.attempt
                     WHERE p.id = $3
                 )",
            &[&a.channel_id, &name, &a.id],
        )
        .await?;

    let number = row.get::<_, Option<i64>>(1).ok_or_else(invalid)?;
    let issued_at = Utc::now();
    let mut stamp = Stamp {
        action: plan.action.clone(),
        arch: arch.clone(),
        issued_at,
        expires_at: issued_at + TimeDelta::hours(a.snapshot.policy.lifetime_hours.into()),
        revision: row.get(0),
        number,
        earlier: vec![],
    };

    if kind == "sparkle" {
        let body = feed::xml(a, index, p, publish::base(w)?, &stamp).map_err(error)?;
        let keys = p
            .sparkle_keys
            .as_ref()
            .ok_or_else(invalid)?
            .iter()
            .map(|k| k.key_id.clone())
            .collect();

        return Ok(Material {
            kind,
            name,
            stamp,
            body,
            keys,
            documents: BTreeMap::new(),
            files: vec![],
        });
    }

    let settings = a.snapshot.delivery.settings.repo(&kind)?;
    stamp.expires_at = stamp.issued_at + TimeDelta::hours(settings.valid_hours.into());
    stamp.earlier = previous(
        &**db,
        a,
        &kind,
        &repo_arch(&kind, &arch)?,
        settings.max_versions - usize::from(plan.action != "pause"),
    )
    .await?;

    drop(db);
    let items = catalog::select(index, a, p, &kind, &stamp).map_err(error)?;
    let dir = pgp::home().map_err(error)?;
    let mut files = vec![];

    for item in &items {
        let pkg = &item.package;
        let row =
            w.db.get()
                .await?
                .query_one(
                    "SELECT o.* FROM storage_objects o
                     JOIN build_files f ON f.object_id = o.id
                     JOIN release_plans p ON p.id = f.plan_id AND p.attempt = f.attempt
                     WHERE p.id = $1
                       AND p.project_id = $2
                       AND o.state = 'ready'
                       AND o.digest = $3
                       AND o.bytes = $4
                       AND f.name = $5",
                    &[
                        &item.release,
                        &a.project_id,
                        &pkg.sha256,
                        &item.bytes,
                        &pkg.file,
                    ],
                )
                .await?;

        let obj = Object::read(&row);
        let mut file = tokio::fs::File::create(dir.path().join(&pkg.sha256))
            .await
            .map_err(error)?;
        w.store.download(&obj, &mut file).await?;
        files.push((item.clone(), obj));
    }

    let keys = vec![a.snapshot.delivery.key(&kind)?.key_id.clone()];
    let built = catalog::generate(dir.path(), a, &kind, &stamp, &items)
        .await
        .map_err(error)?;

    Ok(Material {
        kind,
        name,
        stamp,
        body: built.statement,
        keys,
        documents: built.documents,
        files,
    })
}

impl Material {
    async fn register(&self, tx: &Transaction<'_>, plan: &Plan, sequence: i64) -> Result<()> {
        let a = &plan.a;
        let deadline = if plan.action == "publish" {
            self.stamp.expires_at.min(a.expires_at)
        } else {
            self.stamp.expires_at
        };

        let round = round::Round {
            plan: plan.id,
            purpose: &self.kind,
            name: &self.name,
            channel: a.channel_id,
            epoch: a.snapshot.policy.epoch,
            sequence,
            body: &self.body,
            context: json!(self.stamp),
            deadline,
        };

        let id = round
            .register(
                tx,
                &self.keys.iter().map(String::as_str).collect::<Vec<_>>(),
            )
            .await?;

        if self.kind != "sparkle" {
            let arch = repo_arch(&self.kind, &self.stamp.arch)?;
            tx.execute(
                "INSERT INTO repository_snapshots (
                     id, project_id, channel_id, format, arch, valid_until, plan_id
                 )
                 VALUES ($1, $2, $3, $4, $5, $6, $7)",
                &[
                    &id,
                    &a.project_id,
                    &a.channel_id,
                    &self.kind,
                    &arch,
                    &self.stamp.expires_at,
                    &plan.id,
                ],
            )
            .await?;

            for (file, object) in &self.files {
                let path = linux::path(&file.package);
                if tx
                    .execute(
                        "INSERT INTO repository_packages AS p (
                             project_id, format, path, sha256, size_bytes, verified_at,
                             object_id, package_name, package_version, native_arch
                         )
                         VALUES ($1, $2, $3, $4, $5, clock_timestamp(), $6, $7, $8, $9)
                         ON CONFLICT (project_id, format, path) DO UPDATE
                         SET verified_at = clock_timestamp()
                         WHERE p.sha256 = $4
                           AND p.size_bytes = $5
                           AND p.object_id = $6
                           AND p.package_name = $7
                           AND p.package_version = $8
                           AND p.native_arch = $9",
                        &[
                            &a.project_id,
                            &self.kind,
                            &path,
                            &object.digest,
                            &object.bytes,
                            &object.id,
                            &file.package.package_name,
                            &file.package.package_version,
                            &file.package.native_arch,
                        ],
                    )
                    .await?
                    != 1
                {
                    return Err(invalid());
                }

                tx.execute(
                    "INSERT INTO repository_snapshot_packages (
                         snapshot_id, project_id, format, path, release_id
                     )
                     VALUES ($1, $2, $3, $4, $5)",
                    &[&id, &a.project_id, &self.kind, &path, &file.release],
                )
                .await?;

                object
                    .attach(tx, &format!("repository:{id}:{path}"))
                    .await?;
            }

            for (name, data) in &self.documents {
                tx.execute(
                    "INSERT INTO repository_documents (snapshot_id, path, body)
                     VALUES ($1, $2, $3)",
                    &[&id, &name, &data],
                )
                .await?;
            }
        }

        tx.execute(
            "INSERT INTO publication_destinations (plan_id, destination, state, detail)
             VALUES ($1, $2, 'signing', $3)",
            &[
                &plan.id,
                &self.name,
                &json!({
                    "id": id,
                    "revision": self.stamp.revision,
                    "expiresAt": self.stamp.expires_at
                }),
            ],
        )
        .await?;

        Ok(())
    }
}

pub async fn stage(w: &Worker, lease: &Lease, plan: &Plan) -> Result<bool> {
    let destinations = names(&plan.a);
    if destinations.is_empty() {
        return Ok(true);
    }

    let (authority, index) = {
        let db = w.db.get().await?;
        let (p, reference) = round::validate(&**db, plan.id, &plan.a).await?;

        let row = db
            .query_one(
                "SELECT body FROM release_indexes WHERE project_id = $1 AND digest = $2",
                &[&plan.a.project_id, &reference.sha256],
            )
            .await?;

        (p, round::parse::<Index>(row.get(0))?)
    };

    let mut ready = true;
    for (kind, arch) in destinations {
        let name = format!("{kind}:{arch}");
        let saved =
            w.db.get()
                .await?
                .query_opt(
                    "SELECT state FROM publication_destinations
                     WHERE plan_id = $1 AND destination = $2",
                    &[&plan.id, &name],
                )
                .await?;

        if let Some(r) = saved {
            if r.get::<_, &str>(0) == "verified" {
                continue;
            }
            if !round::completed(&**w.db.get().await?, plan.id, &name).await? {
                ready = false;
                continue;
            }

            verify(w, lease, plan, &authority, &name).await?;
            continue;
        }

        let built = material(w, plan, &authority, &index, kind, arch).await?;
        let mut db = w.db.get().await?;
        let tx = db.transaction().await?;

        let p = runner::lock(&tx, lease).await?;
        round::validate(&*tx, p.id, &p.a).await?;
        let seq = round::sequence(&*tx, p.a.channel_id, authority.epoch).await?;
        built.register(&tx, &p, seq).await?;

        tx.commit().await?;
        ready = false;
    }

    Ok(ready)
}

enum Verified {
    Feed {
        ml: Vec<u8>,
        rsa: Vec<u8>,
        keys: Vec<String>,
    },
    Repo(pgp::Signed),
}

async fn verify(w: &Worker, lease: &Lease, plan: &Plan, p: &Authority, name: &str) -> Result<()> {
    let a = &plan.a;
    let row =
        w.db.get()
            .await?
            .query_one(
                "SELECT id, purpose, body, context FROM signing_rounds
                 WHERE plan_id = $1 AND name = $2 AND completed_at IS NOT NULL",
                &[&plan.id, &name],
            )
            .await?;
    let id: Uuid = row.get(0);
    let kind: &str = row.get(1);
    let body: &[u8] = row.get(2);
    let stamp: Stamp = serde_json::from_value(row.get(3)).map_err(error)?;

    if stamp.action != plan.action
        || format!("{kind}:{}", stamp.arch) != name
        || stamp.expires_at <= Utc::now()
    {
        return Err(invalid());
    }

    let mut signatures = BTreeMap::<String, Vec<u8>>::new();
    for r in
        w.db.get()
            .await?
            .query(
                "SELECT key_id, result FROM signing_assignments
                 WHERE round_id = $1 AND result IS NOT NULL",
                &[&id],
            )
            .await?
    {
        signatures.insert(r.get(0), r.get(1));
    }

    let verified = if kind == "sparkle" {
        let keys = p.sparkle_keys.as_ref().ok_or_else(invalid)?;
        let mut signed = BTreeMap::new();

        for k in keys {
            let sig = signatures.remove(&k.key_id).ok_or_else(invalid)?;
            feed::verify(k, body, &sig).await.map_err(error)?;
            signed.insert(k.scheme.as_str(), sig);
        }

        Verified::Feed {
            ml: signed.remove("ml-dsa-87").ok_or_else(invalid)?,
            rsa: signed.remove("rsa-4096").ok_or_else(invalid)?,
            keys: keys.iter().map(|k| k.key_id.clone()).collect(),
        }
    } else {
        let k = a.snapshot.delivery.key(kind)?;
        let sig = signatures.remove(&k.key_id).ok_or_else(invalid)?;
        Verified::Repo(pgp::verify(k, body, &sig).await.map_err(error)?)
    };

    if !signatures.is_empty() {
        return Err(invalid());
    }

    let mut db = w.db.get().await?;
    let tx = db.transaction().await?;
    let locked = runner::lock(&tx, lease).await?;

    if locked.state != "distributing"
        || locked.id != plan.id
        || !round::completed(&*tx, plan.id, name).await?
    {
        return Err(invalid());
    }

    round::validate(&*tx, plan.id, a).await?;
    match verified {
        Verified::Feed { ml, rsa, keys } => {
            let action = match plan.action.as_str() {
                "publish" => "release",
                "renew" => "renewal",
                "pause" => "pause",
                _ => return Err(invalid()),
            };

            let target = a
                .snapshot
                .policy
                .targets
                .iter()
                .find(|t| t.platform == "macos" && t.arch == stamp.arch)
                .ok_or_else(invalid)?;

            tx.execute(
                "INSERT INTO sparkle_publications (
                     project_id, channel_id, release_id, arch, package_format, revision, kind,
                     xml, mldsa, rsa, expires_at, verified_at, plan_id, keys, build_number
                 )
                 VALUES (
                     $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, clock_timestamp(), $12, $13,
                     $14
                 )",
                &[
                    &a.project_id,
                    &a.channel_id,
                    &a.id,
                    &stamp.arch,
                    &target.package_format,
                    &stamp.revision,
                    &action,
                    &body,
                    &ml,
                    &rsa,
                    &stamp.expires_at,
                    &plan.id,
                    &keys,
                    &a.mac_build_number,
                ],
            )
            .await?;
        }
        Verified::Repo(signed) => {
            let mut documents = if kind == "apt" {
                vec![
                    ("Release", body),
                    ("Release.gpg", signed.detached.as_bytes()),
                ]
            } else {
                vec![
                    ("repodata/repomd.xml", body),
                    ("repodata/repomd.xml.asc", signed.detached.as_bytes()),
                ]
            };

            if let Some(text) = &signed.inline {
                documents.push(("InRelease", text.as_bytes()))
            }

            for (path, data) in documents {
                tx.execute(
                    "INSERT INTO repository_documents (snapshot_id, path, body)
                     VALUES ($1, $2, $3)",
                    &[&id, &path, &data],
                )
                .await?;
            }

            if tx
                .execute(
                    "UPDATE repository_snapshots SET verified_at = clock_timestamp()
                     WHERE id = $1 AND plan_id = $2 AND published_at IS NULL",
                    &[&id, &plan.id],
                )
                .await?
                != 1
            {
                return Err(invalid());
            }
        }
    }

    tx.execute(
        "UPDATE publication_destinations SET state = 'verified', updated_at = clock_timestamp()
         WHERE plan_id = $1 AND destination = $2",
        &[&plan.id, &name],
    )
    .await?;
    lease.check(&tx).await?;

    tx.commit().await?;
    Ok(())
}

pub async fn activate(
    tx: &Transaction<'_>,
    plan: &Plan,
    mut renewal: DateTime<Utc>,
) -> Result<DateTime<Utc>> {
    let a = &plan.a;
    let d = &a.snapshot.delivery;

    tx.execute(
        "UPDATE sparkle_publications SET is_current = false WHERE channel_id = $1 AND is_current",
        &[&a.channel_id],
    )
    .await?;

    for kind in ["apt", "rpm"] {
        let retain = d.settings.repo(kind).map(|s| s.retain_days).unwrap_or(7);
        tx.execute(
            "UPDATE repository_snapshots
             SET is_current = false, retain_until = clock_timestamp() + make_interval(days => $3)
             WHERE channel_id = $1 AND format = $2 AND is_current",
            &[&a.channel_id, &kind, &retain],
        )
        .await?;

        if a.snapshot.policy.repositories.iter().any(|r| r == kind) {
            let (armor, binary) = d.keyring(kind)?;
            let bytes = (kind == "apt").then_some(binary);

            tx.execute(
                "UPDATE repository_keyrings SET is_current = false
                 WHERE project_id = $1 AND format = $2 AND is_current",
                &[&a.project_id, &kind],
            )
            .await?;

            tx.execute(
                "INSERT INTO repository_keyrings (
                     project_id, format, armored, binary_keys, is_current
                 )
                 VALUES ($1, $2, $3, $4, true)
                 ON CONFLICT (project_id, format, digest) DO UPDATE SET is_current = true",
                &[&a.project_id, &kind, &armor.as_bytes(), &bytes],
            )
            .await?;
        }
    }

    for (kind, arch) in names(a) {
        let name = format!("{kind}:{arch}");
        if !round::completed(tx, plan.id, &name).await? {
            return Err(invalid());
        }

        let r = tx
            .query_opt(
                "UPDATE publication_destinations
                 SET state = 'published', updated_at = clock_timestamp()
                 WHERE plan_id = $1 AND destination = $2 AND state = 'verified'
                 RETURNING (detail->>'id')::uuid",
                &[&plan.id, &name],
            )
            .await?
            .ok_or_else(invalid)?;
        let id: Uuid = r.get(0);

        let (expires, hours) = if kind == "sparkle" {
            let row = tx
                .query_opt(
                    "UPDATE sparkle_publications
                     SET is_current = true, published_at = clock_timestamp()
                     WHERE plan_id = $1
                       AND arch = $2
                       AND verified_at IS NOT NULL
                       AND published_at IS NULL
                       AND expires_at > clock_timestamp()
                       AND digest = (SELECT digest FROM signing_rounds WHERE id = $3)
                     RETURNING expires_at",
                    &[&plan.id, &arch, &id],
                )
                .await?
                .ok_or_else(invalid)?;

            (
                row.get::<_, DateTime<Utc>>(0),
                a.snapshot.policy.lifetime_hours,
            )
        } else {
            let row = tx
                .query_opt(
                    "UPDATE repository_snapshots
                     SET is_current = true, published_at = clock_timestamp()
                     WHERE plan_id = $1
                       AND id = $2
                       AND verified_at IS NOT NULL
                       AND published_at IS NULL
                       AND valid_until > clock_timestamp()
                       AND EXISTS (
                           SELECT FROM repository_documents doc
                           JOIN signing_rounds s ON doc.snapshot_id = s.id
                           WHERE s.id = $2 AND doc.sha256 = s.digest
                       )
                     RETURNING valid_until",
                    &[&plan.id, &id],
                )
                .await?
                .ok_or_else(invalid)?;

            (row.get(0), d.settings.repo(&kind)?.valid_hours)
        };

        let ahead = a.snapshot.policy.renew_hours.min(hours / 2);
        renewal = renewal.min(expires - TimeDelta::hours(i64::from(ahead)));
    }

    Ok(renewal)
}
