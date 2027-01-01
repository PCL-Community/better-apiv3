use crate::http::ApiError;
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use deadpool_postgres::Pool;
use openssl::{
    rand::rand_bytes,
    symm::{Cipher, decrypt_aead, encrypt_aead},
};
use secrecy::{ExposeSecret, SecretBox, SecretString};
use serde::Serialize;
use sha2::{Digest, Sha256};
use tokio_postgres::Transaction;
use uuid::Uuid;

#[derive(Clone, Debug, Serialize)]
pub struct Session {
    pub id: Uuid,
    pub identity_id: Uuid,
    pub login: String,
    pub github_id: i64,
}

pub fn unauthenticated() -> ApiError {
    ApiError::new(401, "UNAUTHENTICATED", "登录状态无效或已过期")
}

pub async fn lock_session(tx: &Transaction<'_>, session: &Session) -> Result<(), ApiError> {
    tx.query_opt(
        "SELECT id FROM identities WHERE id = $1 AND github_id = $2 FOR UPDATE",
        &[&session.identity_id, &session.github_id],
    )
    .await?
    .ok_or_else(unauthenticated)?;

    tx.query_opt(
        "SELECT id FROM sessions
         WHERE id = $1
           AND identity_id = $2
           AND expires_at > clock_timestamp()
           AND created_at > clock_timestamp() - interval '12 hours'
         FOR SHARE",
        &[&session.id, &session.identity_id],
    )
    .await?
    .ok_or_else(unauthenticated)?;

    Ok(())
}

fn internal() -> ApiError {
    ApiError::new(500, "SESSION_ERROR", "无法处理登录会话")
}

pub(crate) fn random() -> Result<String, ApiError> {
    let mut bytes = [0u8; 32];
    rand_bytes(&mut bytes).map_err(|_| internal())?;
    Ok(URL_SAFE_NO_PAD.encode(bytes))
}

pub(crate) fn digest(input: &str) -> Vec<u8> {
    Sha256::digest(input.as_bytes()).to_vec()
}

pub struct Sessions(SecretBox<[u8; 32]>);

impl Sessions {
    pub fn new(key: [u8; 32]) -> Self {
        Self(SecretBox::new(Box::new(key)))
    }

    pub async fn issue(
        &self,
        tx: &Transaction<'_>,
        identity_id: Uuid,
        grant: &str,
        agent: Option<&str>,
    ) -> Result<String, ApiError> {
        let token = random()?;
        let id = Uuid::new_v4();
        let mut nonce = [0u8; 12];
        let mut tag = [0u8; 16];
        rand_bytes(&mut nonce).map_err(|_| internal())?;

        let binding = [id.as_bytes().as_slice(), identity_id.as_bytes()].concat();
        let encrypted = encrypt_aead(
            Cipher::aes_256_gcm(),
            self.0.expose_secret(),
            Some(&nonce),
            &binding,
            grant.as_bytes(),
            &mut tag,
        )
        .map_err(|_| internal())?;

        let sealed = [nonce.as_slice(), &tag, &encrypted].concat();
        tx.execute(
            "INSERT INTO sessions (id, identity_id, token_digest, provider_grant, user_agent)
             VALUES ($1, $2, $3, $4, $5)",
            &[&id, &identity_id, &digest(&token), &sealed, &agent],
        )
        .await?;

        tx.execute(
            "INSERT INTO audit_events (actor_id, action, target_id)
             VALUES ($1, 'auth.signed_in', $2)",
            &[&identity_id, &id],
        )
        .await?;

        Ok(token)
    }

    pub async fn grant(&self, db: &Pool, session: &Session) -> Result<SecretString, ApiError> {
        let row = db
            .get()
            .await?
            .query_opt(
                "SELECT provider_grant FROM sessions
                 WHERE id = $1
                   AND identity_id = $2
                   AND expires_at > now()
                   AND created_at > now() - interval '12 hours'",
                &[&session.id, &session.identity_id],
            )
            .await?
            .ok_or_else(unauthenticated)?;

        let sealed = row
            .try_get::<_, Option<&[u8]>>(0)?
            .filter(|s| s.len() > 28)
            .ok_or_else(unauthenticated)?;

        let binding = [
            session.id.as_bytes().as_slice(),
            session.identity_id.as_bytes(),
        ]
        .concat();

        let raw = decrypt_aead(
            Cipher::aes_256_gcm(),
            self.0.expose_secret(),
            Some(&sealed[..12]),
            &binding,
            &sealed[28..],
            &sealed[12..28],
        )
        .map_err(|_| unauthenticated())?;

        Ok(SecretString::from(
            String::from_utf8(raw).map_err(|_| unauthenticated())?,
        ))
    }

    pub async fn resolve(&self, db: &Pool, token: &str, renew: bool) -> Result<Session, ApiError> {
        if token.len() != 43 {
            return Err(unauthenticated());
        }

        let conn = db.get().await?;
        let row = conn
            .query_opt(
                "SELECT
                     s.id, s.identity_id, i.github_id, i.login,
                     s.refreshed_at <= statement_timestamp() - interval '5 minutes' AS refresh
                 FROM sessions s
                 JOIN identities i ON i.id = s.identity_id
                 WHERE s.token_digest = $1
                   AND s.expires_at > statement_timestamp()
                   AND s.created_at > statement_timestamp() - interval '12 hours'",
                &[&digest(token)],
            )
            .await?
            .ok_or_else(unauthenticated)?;

        let session = Session {
            id: row.try_get(0)?,
            identity_id: row.try_get(1)?,
            github_id: row.try_get(2)?,
            login: row.try_get(3)?,
        };

        if renew && row.try_get::<_, bool>(4)? {
            conn.query_opt(
                "UPDATE sessions
                 SET
                     refreshed_at = clock_timestamp(),
                     expires_at = least(
                         created_at + interval '12 hours',
                         clock_timestamp() + interval '30 minutes'
                     )
                 WHERE id = $1
                   AND expires_at > clock_timestamp()
                   AND created_at > clock_timestamp() - interval '12 hours'
                 RETURNING id",
                &[&session.id],
            )
            .await?
            .ok_or_else(unauthenticated)?;
        }

        Ok(session)
    }
}

pub async fn logout(db: &Pool, session: &Session) -> Result<(), ApiError> {
    let mut db = db.get().await?;
    let tx = db.transaction().await?;
    lock_session(&tx, session).await?;

    tx.execute("DELETE FROM sessions WHERE id = $1", &[&session.id])
        .await?;

    tx.execute(
        "INSERT INTO audit_events (actor_id, action, target_id)
         VALUES ($1, 'auth.signed_out', $2)",
        &[&session.identity_id, &session.id],
    )
    .await?;

    tx.commit().await?;
    Ok(())
}

pub async fn revoke_others(
    db: &Pool,
    session: &Session,
    other: Option<Uuid>,
) -> Result<u64, ApiError> {
    let mut db = db.get().await?;
    let tx = db.transaction().await?;
    lock_session(&tx, session).await?;

    let count = tx
        .execute(
            "DELETE FROM sessions
             WHERE identity_id = $1 AND id <> $2 AND ($3::uuid IS NULL OR id = $3)",
            &[&session.identity_id, &session.id, &other],
        )
        .await?;

    if count > 0 {
        crate::passkeys::sudo::security_changed(&tx, session.identity_id).await?;
    }

    if other.is_some() && count == 0 {
        return Err(ApiError::new(404, "NOT_FOUND", "找不到指定会话"));
    }

    tx.execute(
        "INSERT INTO audit_events (actor_id, action, details)
         VALUES ($1, 'security.sessions_revoked', $2)",
        &[&session.identity_id, &serde_json::json!({"count": count})],
    )
    .await?;

    tx.commit().await?;
    Ok(count)
}
