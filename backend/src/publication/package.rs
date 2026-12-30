use super::{broker, round::invalid, wire::Authorization};
use crate::{
    AppState,
    release::{Result, files, missing, model::Approval, plans},
    storage::valid_digest,
};
use axum::{
    Json,
    extract::{Path, State},
    http::{HeaderMap, header},
    response::{IntoResponse, Response},
};
use base64::{Engine, engine::general_purpose::STANDARD};
use serde::{Deserialize, Serialize};
use serde_json::json;
use uuid::Uuid;

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Request {
    pub kind: String,
    pub arch: String,
    pub channel: String,
    pub version: String,
    pub sparkle_version: Option<String>,
    pub plan: Uuid,
    pub approval: String,
    pub bytes: i64,
    pub sha256: String,
}

impl Request {
    pub fn usage(&self) -> Result<&'static str> {
        match self.kind.as_str() {
            "rpm" => Ok("rpm-package"),
            "sparkle" => Ok("archive"),
            _ => Err(invalid()),
        }
    }

    pub fn check(&self, a: &Approval, approval: &str) -> Result<()> {
        let rpm = self.usage()? == "rpm-package";
        let policy = &a.snapshot.policy;

        if self.bytes < 4
            || self.bytes > 512 << 20
            || !valid_digest(&self.sha256)
            || self.plan != a.id
            || self.approval != approval
            || self.channel != a.channel
            || self.version != a.version
            || !policy
                .targets
                .iter()
                .any(|t| t.arch == self.arch && t.platform == if rpm { "linux" } else { "macos" })
            || (rpm
                && (!policy.repositories.iter().any(|k| k == "rpm")
                    || self.sparkle_version.is_some()))
            || (!rpm
                && (!policy.sparkle
                    || self.sparkle_version != a.mac_build_number.map(|v| v.to_string())))
        {
            return Err(invalid());
        }

        Ok(())
    }
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Report {
    pub request: Request,
    pub request_digest: String,
    pub signed_digest: String,
    pub signature: Option<String>,
    pub attempt: i32,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Grant {
    pub authorization: Authorization,
    pub delegation: super::trust::Bundle,
}

pub async fn authorize(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path((plan, run)): Path<(Uuid, i64)>,
) -> Result<Response> {
    let mut db = s.db.get().await?;
    let tx = db.transaction().await?;
    let key = broker::identity(&*tx, &headers).await?;

    let row = tx
        .query_opt(
            "SELECT p.attempt FROM release_plans p
             JOIN distribution_keys k ON k.project_id = p.project_id
             WHERE p.id = $1
               AND k.key_id = $2
               AND k.usage IN ('archive', 'rpm-package')
               AND k.revoked_at IS NULL AND k.retired_at IS NULL
             FOR SHARE OF p, k",
            &[&plan, &key],
        )
        .await?
        .ok_or_else(missing)?;

    files::active(&*tx, plan, row.get(0), run).await?;
    let a = plans::authorized(&tx, plan).await?;
    if !a.snapshot.delivery.keys.iter().any(|k| k.key_id == key) {
        return Err(invalid());
    }

    let (_, delegation, _) = super::trust::current(&*tx, a.project_id, a.channel_id).await?;
    let response = Grant {
        authorization: broker::auth(&tx, plan, false).await?,
        delegation,
    };

    tx.commit().await?;
    Ok(([(header::CACHE_CONTROL, "no-store")], Json(response)).into_response())
}

pub async fn record(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path((id, run)): Path<(Uuid, i64)>,
    Json(data): Json<Report>,
) -> Result<Response> {
    let mut db = s.db.get().await?;
    let tx = db.transaction().await?;
    let key = broker::identity(&*tx, &headers).await?;

    let row = tx
        .query_opt(
            "SELECT approval_digest FROM release_plans WHERE id = $1 FOR SHARE",
            &[&id],
        )
        .await?
        .ok_or_else(missing)?;

    files::active(&*tx, id, data.attempt, run).await?;
    let a = plans::authorized(&tx, id).await?;
    let r = &data.request;
    r.check(&a, row.get(0))?;

    if a.snapshot.delivery.key(r.usage()?)?.key_id != key
        || !valid_digest(&data.request_digest)
        || !valid_digest(&data.signed_digest)
    {
        return Err(invalid());
    }

    let signature = if r.kind == "sparkle" {
        let sig = crate::dsse::decode(data.signature.as_deref().ok_or_else(invalid)?, 64)
            .map_err(|_| invalid())?;
        if sig.len() != 64 || data.signed_digest != r.sha256 {
            return Err(invalid());
        }

        Some(sig)
    } else {
        if data.signature.is_some() {
            return Err(invalid());
        }
        None
    };

    let count = tx
        .execute(
            "INSERT INTO package_receipts AS p (
                 plan_id, attempt, key_id, kind, arch, request_digest, content_digest,
                 signed_digest, signature
             )
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
             ON CONFLICT (plan_id, attempt, kind, arch) DO UPDATE SET kind = excluded.kind
             WHERE p.request_digest = excluded.request_digest
               AND p.key_id = excluded.key_id
               AND p.content_digest = excluded.content_digest
               AND p.signed_digest = excluded.signed_digest
               AND p.signature IS NOT DISTINCT FROM excluded.signature",
            &[
                &id,
                &data.attempt,
                &key,
                &r.kind,
                &r.arch,
                &data.request_digest,
                &r.sha256,
                &data.signed_digest,
                &signature,
            ],
        )
        .await?;
    if count != 1 {
        return Err(invalid());
    }

    tx.commit().await?;

    Ok((
        [(header::CACHE_CONTROL, "no-store")],
        Json(json!({"digest": data.signed_digest})),
    )
        .into_response())
}

pub async fn verify(
    db: &impl tokio_postgres::GenericClient,
    id: Uuid,
    attempt: i32,
    f: &files::Artifact,
) -> Result<()> {
    let kind = if f.sparkle {
        "sparkle"
    } else if f.repository.as_deref() == Some("rpm") {
        "rpm"
    } else {
        return Ok(());
    };

    let r = db
        .query_opt(
            "SELECT signature FROM package_receipts
             WHERE plan_id = $1
               AND attempt = $2
               AND kind = $3
               AND arch = $4
               AND signed_digest = $5",
            &[&id, &attempt, &kind, &f.arch, &f.sha256],
        )
        .await?
        .ok_or_else(invalid)?;
    if r.get::<_, Option<&[u8]>>(0).map(|v| STANDARD.encode(v)) != f.sparkle_signature {
        return Err(invalid());
    }

    Ok(())
}
