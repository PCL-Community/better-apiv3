use super::{
    BINARY, IMMUTABLE, Reply, TEXT, XML, hex_digest, invalid, project_missing, representation,
    respond, valid_component,
};
use crate::{AppState, http::ApiError};
use axum::extract::{Path, Query, State, rejection::QueryRejection};
use serde::Deserialize;
use sha2::{Digest, Sha256};

#[derive(Deserialize)]
pub(super) struct KeyQuery {
    sha256: Option<String>,
}

type KeyRequest = Result<Query<KeyQuery>, QueryRejection>;

pub(super) async fn apt(
    State(state): State<AppState>,
    Path((org, project, path)): Path<(String, String, String)>,
    query: KeyRequest,
    headers: axum::http::HeaderMap,
) -> Reply {
    let repo = Repo {
        state: &state,
        org: &org,
        project: &project,
        format: "apt",
        arch: "all",
    };

    match path.split('/').collect::<Vec<_>>().as_slice() {
        ["key.gpg"] => repo.keyring(true, query).await,
        ["key.asc"] => repo.keyring(false, query).await,
        [
            "dists",
            channel,
            file @ ("Release" | "Release.gpg" | "InRelease"),
        ] => {
            repo.document(channel, None, &[*file], Lookup::Current)
                .await
        }
        [
            "dists",
            channel,
            component,
            binary,
            file @ ("Packages" | "Packages.gz" | "Packages.xz"),
        ] => {
            apt_index(component, binary)?;
            let key = format!("{component}/{binary}/{file}");
            repo.document(channel, Some(component), &[&key], Lookup::Current)
                .await
        }
        [
            "dists",
            channel,
            component,
            binary,
            "by-hash",
            algorithm,
            digest,
        ] => {
            apt_index(component, binary)?;

            let lookup = match *algorithm {
                "SHA256" if hex_digest(digest, 64) => Lookup::Sha256(digest),
                "SHA512" if hex_digest(digest, 128) => Lookup::Sha512(digest),
                _ => return Err(invalid()),
            };

            let key = format!("{component}/{binary}/Packages");
            let names = [key.as_str(), &format!("{key}.gz"), &format!("{key}.xz")];

            repo.document(channel, Some(component), &names, lookup)
                .await
        }
        ["pool", component, prefix, name, file] => {
            if !valid_component(component) || !filename(file) || !package_name(name) {
                return Err(invalid());
            }

            let expected = if name.starts_with("lib") && name.len() >= 4 {
                &name[..4]
            } else {
                &name[..1]
            };

            if *prefix != expected {
                return Err(package_missing());
            }

            repo.package(None, Some(component), &path, &headers).await
        }
        _ => Err(ApiError::new(404, "ROUTE_NOT_FOUND", "接口不存在")),
    }
}

pub(super) async fn rpm(
    State(state): State<AppState>,
    Path((org, project, path)): Path<(String, String, String)>,
    query: KeyRequest,
    headers: axum::http::HeaderMap,
) -> Reply {
    let mut repo = Repo {
        state: &state,
        org: &org,
        project: &project,
        format: "rpm",
        arch: "",
    };

    match path.split('/').collect::<Vec<_>>().as_slice() {
        ["key.asc"] => repo.keyring(false, query).await,
        [channel, arch, dir @ ("repodata" | "Packages"), file] => {
            if !matches!(*arch, "x86_64" | "aarch64") || !filename(file) {
                return Err(invalid());
            }

            repo.arch = arch;
            let key = format!("{dir}/{file}");

            if *dir == "Packages" {
                return repo.package(Some(channel), None, &key, &headers).await;
            }

            let mode = match *file {
                "repomd.xml" | "repomd.xml.asc" => Lookup::Current,
                _ => Lookup::Retained,
            };

            repo.document(channel, None, &[&key], mode).await
        }
        _ => Err(ApiError::new(404, "ROUTE_NOT_FOUND", "接口不存在")),
    }
}

fn apt_index(component: &str, arch: &str) -> Result<(), ApiError> {
    if valid_component(component) && matches!(arch, "binary-amd64" | "binary-arm64") {
        Ok(())
    } else {
        Err(invalid())
    }
}

fn filename(name: &str) -> bool {
    (1..=255).contains(&name.len())
        && !matches!(name, "." | "..")
        && name
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"._+-".contains(&c))
}

fn package_name(name: &str) -> bool {
    filename(name)
        && name.len() <= 128
        && name.as_bytes()[0].is_ascii_alphanumeric()
        && !name.bytes().any(|c| c.is_ascii_uppercase())
}

fn package_missing() -> ApiError {
    ApiError::new(404, "REPO_PACKAGE_NOT_FOUND", "软件包不存在或已过保留期")
}

fn repo_missing() -> ApiError {
    ApiError::new(404, "REPO_NOT_FOUND", "软件仓库不存在或未启用")
}

fn asset_unavailable() -> ApiError {
    ApiError::new(503, "REPO_PACKAGE_UNAVAILABLE", "暂时无法读取软件包")
}

fn media_type(path: &str) -> &'static str {
    match path.rsplit('.').next() {
        Some("gpg" | "asc") => "application/pgp-signature",
        Some("xml") => XML,
        Some("gz") => "application/gzip",
        Some("xz") => "application/x-xz",
        Some("zst") => "application/zstd",
        _ if path == "InRelease" || path == "Release" || path.ends_with("/Packages") => TEXT,
        _ => BINARY,
    }
}

enum Lookup<'a> {
    Current,
    Retained,
    Sha256(&'a str),
    Sha512(&'a str),
}

struct Repo<'a> {
    state: &'a AppState,
    org: &'a str,
    project: &'a str,
    format: &'static str,
    arch: &'a str,
}

impl Repo<'_> {
    async fn keyring(&self, binary: bool, query: KeyRequest) -> Reply {
        let Query(query) = query.map_err(|_| invalid())?;
        let digest = query
            .sha256
            .as_deref()
            .filter(|_| binary || self.format == "rpm");

        if digest.is_some_and(|d| !hex_digest(d, 64)) {
            return Err(invalid());
        }

        let row = self
            .state
            .db
            .get()
            .await?
            .query_opt(
                "SELECT CASE WHEN $5 THEN k.binary_keys ELSE k.armored END
                 FROM projects p
                 JOIN organizations o ON o.id = p.organization_id
                 LEFT JOIN repository_keyrings k ON k.project_id = p.id AND k.format = $3
                     AND (($4::text IS NULL AND k.is_current) OR k.digest = $4)
                 WHERE o.slug = $1 AND p.slug = $2 AND p.visibility = 'public'",
                &[&self.org, &self.project, &self.format, &digest, &binary],
            )
            .await?
            .ok_or_else(project_missing)?;

        let bytes = row.get::<_, Option<Vec<u8>>>(0).ok_or_else(|| {
            if digest.is_some() {
                ApiError::new(404, "KEYRING_NOT_FOUND", "软件源密钥包不存在")
            } else {
                ApiError::new(404, "SIGNING_KEYS_MISSING", "项目暂无有效的 OpenPGP 公钥")
            }
        })?;
        let sha = Sha256::digest(&bytes);
        let mime = if binary { "application/pgp-keys" } else { TEXT };

        respond(
            representation(
                mime,
                &sha,
                &hex::encode(sha),
                "public, max-age=300, must-revalidate",
            ),
            bytes,
        )
    }

    async fn document(
        &self,
        channel: &str,
        component: Option<&str>,
        paths: &[&str],
        lookup: Lookup<'_>,
    ) -> Reply {
        let current = matches!(lookup, Lookup::Current);
        let sha256 = if let Lookup::Sha256(d) = lookup {
            Some(d)
        } else {
            None
        };

        let sha512 = if let Lookup::Sha512(d) = lookup {
            Some(d)
        } else {
            None
        };

        let row = self
            .state
            .db
            .get()
            .await?
            .query_opt(
                "SELECT r.component,
                        m.id IS NOT NULL AS has_snapshot,
                        greatest(
                            0, least(60, floor(extract(epoch FROM m.valid_until - now())))
                        )::int AS ttl,
                        m.path, m.body, m.sha256
                 FROM projects p
                 JOIN organizations o ON o.id = p.organization_id
                 JOIN package_repositories r ON r.project_id = p.id AND r.format = $3 AND r.enabled
                 LEFT JOIN channels c ON c.project_id = p.id AND c.slug = $4
                 LEFT JOIN LATERAL (
                     SELECT s.id, s.valid_until, d.path, d.body, d.sha256
                     FROM repository_snapshots s
                     LEFT JOIN repository_documents d ON d.snapshot_id = s.id
                         AND d.path = ANY($6)
                         AND ($7::text IS NULL OR d.sha256 = $7)
                         AND ($8::text IS NULL OR d.sha512 = $8)
                     WHERE s.channel_id = c.id AND s.format = r.format AND s.arch = $5
                       AND s.published_at <= now()
                       AND (
                           s.is_current OR (
                               NOT $9 AND (s.retain_until IS NULL OR s.retain_until > now())
                           )
                       )
                       AND ($9 OR d.path IS NOT NULL)
                     ORDER BY s.published_at DESC
                     LIMIT 1
                 ) m ON true
                 WHERE o.slug = $1 AND p.slug = $2 AND p.visibility = 'public'",
                &[
                    &self.org,
                    &self.project,
                    &self.format,
                    &channel,
                    &self.arch,
                    &paths,
                    &sha256,
                    &sha512,
                    &current,
                ],
            )
            .await?
            .ok_or_else(repo_missing)?;

        if current && !row.get::<_, bool>("has_snapshot") {
            return Err(ApiError::new(
                404,
                "REPO_SNAPSHOT_NOT_FOUND",
                "仓库当前频道暂无可用快照",
            ));
        }

        if component.is_some_and(|c| row.get::<_, &str>("component") != c) {
            return Err(ApiError::new(404, "REPO_FILE_NOT_FOUND", "APT 组件不存在"));
        }

        let age = row.get::<_, i32>("ttl");

        if current && age == 0 {
            return Err(ApiError::new(
                503,
                "REPO_SNAPSHOT_EXPIRED",
                "软件仓库快照已过期",
            ));
        }

        let path = row
            .get::<_, Option<&str>>("path")
            .ok_or_else(|| ApiError::new(404, "REPO_FILE_NOT_FOUND", "仓库索引文件不存在"))?;

        let cache = if current {
            format!("public, max-age={age}, must-revalidate")
        } else {
            IMMUTABLE.into()
        };

        let sha: &str = row.get("sha256");
        let digest = hex::decode(sha).map_err(|_| asset_unavailable())?;

        respond(
            representation(media_type(path), &digest, sha, &cache),
            row.get::<_, Vec<u8>>("body"),
        )
    }

    async fn package(
        &self,
        channel: Option<&str>,
        component: Option<&str>,
        path: &str,
        headers: &axum::http::HeaderMap,
    ) -> Reply {
        let row = self
            .state
            .db
            .get()
            .await?
            .query_opt(
                "SELECT pkg.sha256, pkg.size_bytes, pkg.object_id, p.id
                 FROM projects p
                 JOIN organizations o ON o.id = p.organization_id
                 JOIN package_repositories r ON r.project_id = p.id AND r.format = $3 AND r.enabled
                 LEFT JOIN repository_packages pkg ON pkg.project_id = p.id
                     AND pkg.format = r.format AND pkg.path = $4 AND pkg.verified_at <= now()
                     AND ($5::text IS NULL OR r.component = $5)
                     AND EXISTS (
                         SELECT 1 FROM repository_snapshot_packages m
                         JOIN repository_snapshots s ON s.id = m.snapshot_id
                         JOIN channels c ON c.id = s.channel_id
                         WHERE m.project_id = pkg.project_id
                           AND m.format = pkg.format AND m.path = pkg.path
                           AND ($6::text IS NULL OR c.slug = $6) AND s.arch = $7
                           AND s.published_at <= now()
                           AND (s.retain_until IS NULL OR s.retain_until > now())
                     )
                 WHERE o.slug = $1 AND p.slug = $2 AND p.visibility = 'public'",
                &[
                    &self.org,
                    &self.project,
                    &self.format,
                    &path,
                    &component,
                    &channel,
                    &self.arch,
                ],
            )
            .await?
            .ok_or_else(repo_missing)?;

        let sha = row
            .get::<_, Option<&str>>("sha256")
            .ok_or_else(package_missing)?;
        let store = self.state.store.as_ref().ok_or_else(asset_unavailable)?;
        let object = crate::storage::Object::load(
            &**self.state.db.get().await?,
            row.get("id"),
            row.get("object_id"),
        )
        .await?;

        if object.digest != sha || object.bytes != row.get::<_, i64>("size_bytes") {
            return Err(asset_unavailable());
        }

        super::download::serve(store, &object, headers, BINARY, IMMUTABLE).await
    }
}
