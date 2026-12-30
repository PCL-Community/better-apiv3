use super::{
    round::{self, invalid},
    trust,
    wire::*,
};
use crate::{
    AppState, dsse,
    http::ApiError,
    release::{Result, files, missing, plans, sha},
    storage::Object,
};
use axum::{
    Json, Router,
    body::Body,
    extract::{Path, State},
    http::{HeaderMap, header},
    response::{IntoResponse, Response},
    routing::get,
};
use base64::{Engine, engine::general_purpose::STANDARD};
use chrono::Utc;
use tokio_postgres::{GenericClient, Transaction};
use uuid::Uuid;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/internal/signing/next", get(next))
        .route(
            "/internal/signing/packages/{plan}/{run}",
            get(super::package::authorize).post(super::package::record),
        )
        .route("/internal/signing/{id}", get(status).post(submit))
        .route("/internal/signing/{id}/files/{digest}", get(download))
}

fn denied() -> ApiError {
    ApiError::new(403, "SIGNER_DENIED", "签名身份无效")
}

pub async fn identity(db: &impl GenericClient, headers: &HeaderMap) -> Result<String> {
    let raw = headers
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer "))
        .filter(|v| (32..=256).contains(&v.len()) && v.bytes().all(|b| b.is_ascii_graphic()))
        .ok_or_else(denied)?;

    let rows = db
        .query(
            "SELECT key_id FROM signing_identities
             WHERE token_digest = $1
             UNION ALL
             SELECT key_id FROM distribution_keys
             WHERE token_digest = $1 AND revoked_at IS NULL AND retired_at IS NULL",
            &[&sha(raw)],
        )
        .await?;
    if rows.len() != 1 {
        return Err(denied());
    }

    Ok(rows[0].get(0))
}

fn response(value: impl serde::Serialize) -> Response {
    ([(header::CACHE_CONTROL, "no-store")], Json(value)).into_response()
}

async fn next(State(s): State<AppState>, headers: HeaderMap) -> Result<Response> {
    let mut db = s.db.get().await?;
    let tx = db.transaction().await?;
    let key = identity(&*tx, &headers).await?;

    let r = tx
        .query_opt(
            "SELECT r.id FROM signing_rounds r
             JOIN signing_assignments s ON r.id = s.round_id
             JOIN release_plans p ON p.id = r.plan_id
             WHERE s.key_id = $1
               AND s.result IS NULL
               AND r.expires_at > clock_timestamp()
               AND p.state IN ('signing', 'distributing', 'preparing')
             ORDER BY r.created_at, r.id LIMIT 1",
            &[&key],
        )
        .await?;
    let Some(r) = r else {
        return Ok(response(Option::<Assignment>::None));
    };

    Ok(response(assignment(&tx, r.get(0), &key).await?))
}

pub async fn auth(tx: &Transaction<'_>, plan: Uuid, proof: bool) -> Result<Authorization> {
    let r = tx
        .query_one(
            "SELECT p.approval, d.spki, p.approval_sig, p.attempt, b.run_id FROM release_plans p
             LEFT JOIN release_devices d ON d.id = p.device_id
             LEFT JOIN build_attempts b ON b.plan_id = p.id AND b.attempt = p.attempt
             WHERE p.id = $1",
            &[&plan],
        )
        .await?;

    let a = crate::release::approval(r.get(0))?;
    let baseline = if let Some(id) = a.baseline_release {
        let c = tx
            .query_opt(
                "SELECT channel_id FROM channel_heads WHERE project_id = $1 AND release_id = $2",
                &[&a.project_id, &id],
            )
            .await?
            .ok_or_else(plans::revoked)?;

        round::previous(tx, c.get(0)).await?
    } else {
        None
    };

    let mut evidence = vec![];
    if proof {
        let files = files::load(tx, a.id, r.get(3)).await?;
        files::complete(&a, &files)?;

        for f in files {
            evidence.push(Evidence {
                metadata: STANDARD.encode(f.raw),
                evidence: f.origin["evidence"].as_str().ok_or_else(invalid)?.into(),
                received_at: serde_json::from_value(f.origin["receivedAt"].clone())
                    .map_err(|_| invalid())?,
            });
        }
    }

    Ok(Authorization {
        approval: STANDARD.encode(r.get::<_, &[u8]>(0)),
        device: r.get(1),
        signature: r.get::<_, Option<&[u8]>>(2).map(|v| STANDARD.encode(v)),
        attempt: r.get(3),
        run_id: r.get::<_, Option<i64>>(4).ok_or_else(invalid)?,
        files: evidence,
        baseline,
    })
}

async fn assignment(tx: &Transaction<'_>, id: Uuid, key: &str) -> Result<Assignment> {
    let r = tx
        .query_opt(
            "SELECT
                 r.plan_id, r.purpose, r.channel_id, r.sequence, r.body, r.digest, r.context,
                 r.expires_at, i.body, p.action, p.approval
             FROM signing_rounds r
             JOIN signing_assignments s ON r.id = s.round_id
             JOIN release_plans p ON p.id = r.plan_id
             JOIN publication_material m ON m.plan_id = p.id
             JOIN release_indexes i ON m.project_id = i.project_id AND m.index_digest = i.digest
             WHERE r.id = $1
               AND s.key_id = $2
               AND s.result IS NULL
               AND p.state IN ('signing', 'distributing', 'preparing')
               AND r.expires_at > clock_timestamp()",
            &[&id, &key],
        )
        .await?
        .ok_or_else(missing)?;
    let plan: Uuid = r.get(0);
    let purpose: String = r.get(1);

    let a = plans::authorized(tx, plan).await?;
    let (p, _) = round::validate(tx, plan, &a).await?;
    let (_, delegation, _) = trust::current(tx, a.project_id, a.channel_id).await?;
    let previous = round::previous(tx, a.channel_id).await?;
    let fresh = r.get::<_, &str>(9) == "publish";

    let prepare = if fresh && purpose != "prepare" && round::external(&a) {
        Some(round::envelope(tx, plan, "prepare", &p).await?)
    } else {
        None
    };

    let authorization = if fresh {
        auth(tx, a.id, true).await?
    } else {
        Authorization {
            approval: STANDARD.encode(r.get::<_, &[u8]>(10)),
            device: None,
            signature: None,
            attempt: 0,
            run_id: 0,
            files: vec![],
            baseline: None,
        }
    };

    Ok(Assignment {
        id,
        key_id: key.to_owned(),
        purpose,
        channel_id: r.get(2),
        sequence: r.get(3),
        body: STANDARD.encode(r.get::<_, &[u8]>(4)),
        digest: r.get(5),
        context: r.get(6),
        expires_at: r.get(7),
        index: STANDARD.encode(r.get::<_, &[u8]>(8)),
        delegation,
        previous,
        authorization,
        prepare,
    })
}

async fn status(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
) -> Result<Response> {
    let db = s.db.get().await?;
    let key = identity(&**db, &headers).await?;
    Ok(response(check(&**db, id, &key).await?))
}

async fn check(db: &impl GenericClient, id: Uuid, key: &str) -> Result<Status> {
    let row = db
        .query_opt(
            "SELECT r.digest, encode(sha256(s.result), 'hex'), s.result IS NULL
               AND r.expires_at > clock_timestamp()
               AND p.state IN ('signing', 'distributing', 'preparing')
             FROM signing_rounds r
             JOIN signing_assignments s ON s.round_id = r.id
             JOIN release_plans p ON p.id = r.plan_id
             WHERE r.id = $1 AND s.key_id = $2",
            &[&id, &key],
        )
        .await?
        .ok_or_else(missing)?;

    Ok(Status {
        digest: row.get(0),
        result_sha256: row.get(1),
        pending: row.get(2),
    })
}

async fn submit(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
    Json(receipt): Json<Receipt>,
) -> Result<Response> {
    let mut db = s.db.get().await?;
    let tx = db.transaction().await?;
    let key = identity(&*tx, &headers).await?;
    let bytes = dsse::decode(&receipt.result, 1 << 20).map_err(|_| invalid())?;

    let object = tx
        .query_opt(
            "SELECT p.id FROM projects p
             JOIN publication_material m ON m.project_id = p.id
             JOIN signing_rounds r ON r.plan_id = m.plan_id
             JOIN signing_assignments a ON r.id = a.round_id
             WHERE r.id = $1 AND a.key_id = $2
             FOR NO KEY UPDATE OF p",
            &[&id, &key],
        )
        .await?;
    if object.is_none() {
        return Err(missing());
    }

    let r = tx
        .query_one(
            "SELECT p.id, p.job_id, r.name, r.purpose, r.body, r.expires_at, r.context
             FROM signing_rounds r
             JOIN release_plans p ON p.id = r.plan_id
             WHERE r.id = $1
             FOR UPDATE OF p, r",
            &[&id],
        )
        .await?;

    let status = check(&*tx, id, &key).await?;
    if status.digest != receipt.digest {
        return Err(invalid());
    }

    if let Some(hash) = &status.result_sha256 {
        if &sha(&bytes) != hash {
            return Err(invalid());
        }
        return Ok(response(status));
    }

    if !status.pending {
        return Err(plans::revoked());
    }

    let plan: Uuid = r.get(0);
    let a = plans::authorized(&tx, plan).await?;
    let (p, _) = round::validate(&*tx, plan, &a).await?;
    let purpose = r.get::<_, &str>(3);

    let result = async {
        match purpose {
            "sparkle" => {
                let k = p
                    .sparkle_keys
                    .as_ref()
                    .and_then(|ks| ks.iter().find(|k| k.key_id == key))
                    .ok_or_else(invalid)?;

                super::feed::verify(k, r.get(4), &bytes)
                    .await
                    .map_err(|_| invalid())?;
            }
            kind @ ("apt" | "rpm") => {
                let k = a.snapshot.delivery.key(kind)?;
                if k.key_id != key {
                    return Err(invalid());
                }

                super::pgp::verify(k, r.get(4), &bytes)
                    .await
                    .map_err(|_| invalid())?;
            }
            _ => round::verify_result(&p, &key, r.get(4), &bytes)?,
        }

        Ok(())
    }
    .await;

    crate::metrics::VERIFICATIONS
        .with_label_values(&[purpose, if result.is_ok() { "valid" } else { "invalid" }])
        .inc();
    result?;

    if r.get::<_, chrono::DateTime<Utc>>(5) <= Utc::now() {
        return Err(plans::expired());
    }

    tx.execute(
        "UPDATE signing_assignments SET result = $3, received_at = clock_timestamp()
         WHERE round_id = $1 AND key_id = $2",
        &[&id, &key, &bytes],
    )
    .await?;

    if tx
        .execute(
            "UPDATE signing_rounds SET completed_at = clock_timestamp()
             WHERE id = $1
               AND completed_at IS NULL
               AND NOT EXISTS (
                   SELECT FROM signing_assignments WHERE round_id = $1 AND result IS NULL
               )",
            &[&id],
        )
        .await?
        == 1
    {
        tx.execute(
            "UPDATE release_effects SET state = 'confirmed', updated_at = clock_timestamp()
             WHERE plan_id = $1 AND name = $2",
            &[&plan, &r.get::<_, &str>(2)],
        )
        .await?;

        tx.execute(
            "UPDATE jobs SET available_at = clock_timestamp()
             WHERE id = $1 AND state IN ('queued', 'retrying')",
            &[&r.get::<_, Uuid>(1)],
        )
        .await?;
    }

    tx.commit().await?;

    Ok(response(Status {
        digest: receipt.digest,
        result_sha256: Some(sha(bytes)),
        pending: false,
    }))
}

async fn download(
    State(s): State<AppState>,
    headers: HeaderMap,
    Path((id, digest)): Path<(Uuid, String)>,
) -> Result<Response> {
    let store = s.store.as_ref().ok_or_else(missing)?;
    let object = {
        let db = s.db.get().await?;
        let key = identity(&**db, &headers).await?;

        let row = db
            .query_opt(
                "SELECT o.* FROM signing_assignments s
                 JOIN signing_rounds r ON r.id = s.round_id
                 JOIN release_plans p ON p.id = r.plan_id
                 JOIN storage_objects o ON o.project_id = p.project_id
                 WHERE s.round_id = $1
                   AND s.key_id = $2
                   AND s.result IS NULL
                   AND r.expires_at > clock_timestamp()
                   AND p.state IN ('signing', 'distributing', 'preparing')
                   AND o.state = 'ready'
                   AND o.digest = $3
                   AND (
                       EXISTS (
                           SELECT FROM build_files f
                           JOIN release_plans b ON b.id = f.plan_id
                           WHERE b.id = p.release_id
                             AND f.attempt = b.attempt
                             AND f.object_id = o.id
                       )
                       OR EXISTS (
                           SELECT FROM release_patches f
                           WHERE f.plan_id = p.release_id AND f.object_id = o.id
                       )
                       OR EXISTS (
                           SELECT FROM published_objects f
                           WHERE f.channel_id = p.channel_id AND f.object_id = o.id
                       )
                   )
                 LIMIT 1",
                &[&id, &key, &digest],
            )
            .await?
            .ok_or_else(missing)?;

        Object::read(&row)
    };

    let body: Body = store.read(&object).await?;

    Ok((
        [
            (header::CACHE_CONTROL, "no-store"),
            (header::CONTENT_LENGTH, &object.bytes.to_string()),
        ],
        body,
    )
        .into_response())
}
