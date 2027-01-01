pub mod sudo;

use crate::{
    access::{self, Manager, Role},
    http::ApiError,
    identity::{Session, lock_session},
};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use chrono::{DateTime, Utc};
use deadpool_postgres::Pool;
use openssl::{memcmp, rand::rand_bytes};
use serde::{Serialize, de::DeserializeOwned};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::time::{Duration, Instant};
use tokio_postgres::Transaction;
use url::Url;
use uuid::Uuid;
use webauthn_rs::prelude::{
    CreationChallengeResponse, Passkey, PasskeyAuthentication, PasskeyRegistration,
    PublicKeyCredential, RegisterPublicKeyCredential, RequestChallengeResponse, Webauthn,
    WebauthnBuilder,
};

type Result<T> = std::result::Result<T, ApiError>;

type Digest32 = [u8; 32];

const TIMEOUT: Duration = Duration::from_secs(120);

pub struct Passkeys {
    rp: Webauthn,
    required: bool,
    sudo_timeout: u16,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize)]
pub enum Level {
    Normal,
    Sensitive,
    Critical,
}

#[derive(Serialize)]
#[serde(tag = "status", content = "options", rename_all = "camelCase")]
pub enum Step<T> {
    Confirm(RequestChallengeResponse),
    Ready(T),
}

#[derive(Serialize, schemars::JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct Summary {
    pub keys: Vec<KeyInfo>,
    pub required: bool,
    pub setup_github_id: Option<String>,
}

#[derive(Serialize, schemars::JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct KeyInfo {
    pub id: Uuid,
    pub label: String,
    pub created_at: DateTime<Utc>,
    pub used_at: Option<DateTime<Utc>>,
}

#[derive(Serialize)]
pub struct Command<'a> {
    pub organization: Uuid,
    pub action: &'a str,
    pub target: Uuid,
    pub payload: &'a [u8],
    pub if_match: Option<&'a str>,
}

pub struct Approval {
    binding: Digest32,
    policy_version: i64,
    access_version: i64,
    level: Level,
    grant: Option<Uuid>,
    at: Instant,
}

struct KeySet {
    ids: Vec<Uuid>,
    credentials: Vec<Passkey>,
    grant: Option<Vec<u8>>,
}

fn invalid() -> ApiError {
    ApiError::new(403, "INVALID_PASSKEY", "无法验证通行密钥，请重新确认操作")
}

fn changed() -> ApiError {
    ApiError::new(409, "CHALLENGE_CHANGED", "确认已失效，请重试")
}

fn policy_changed() -> ApiError {
    ApiError::new(
        409,
        "POLICY_CHANGED",
        "账号安全设置或组织权限已变更，请重新确认",
    )
}

fn required() -> ApiError {
    ApiError::new(428, "PASSKEY_REQUIRED", "请先在账号安全中登记通行密钥")
}

fn unavailable() -> ApiError {
    ApiError::new(503, "PASSKEY_UNAVAILABLE", "通行密钥服务暂时不可用")
}

fn encode(input: impl Serialize) -> Result<Value> {
    serde_json::to_value(input).map_err(|_| unavailable())
}

fn digest(input: impl Serialize) -> Result<Digest32> {
    Ok(Sha256::digest(serde_json::to_vec(&input).map_err(|_| unavailable())?).into())
}

fn valid_label(label: &str) -> Result<&str> {
    let text = label.trim();
    if !(1..=60).contains(&text.encode_utf16().count()) {
        return Err(ApiError::invalid("label"));
    }

    Ok(text)
}

async fn enrollment(tx: &Transaction<'_>, identity: Uuid) -> Result<(bool, Option<Vec<u8>>)> {
    let row = tx
        .query_one(
            "SELECT i.passkey_required, e.code_digest
             FROM identities i
             LEFT JOIN passkey_enrollments e
               ON e.identity_id = i.id AND e.expires_at > clock_timestamp()
             WHERE i.id = $1",
            &[&identity],
        )
        .await?;

    Ok((row.try_get(0)?, row.try_get(1)?))
}

impl KeySet {
    async fn load(tx: &Transaction<'_>, id: Uuid) -> Result<Self> {
        let mut ids = Vec::new();
        let mut credentials = Vec::new();

        for row in tx
            .query(
                "SELECT id, credential FROM passkeys WHERE identity_id = $1 ORDER BY id",
                &[&id],
            )
            .await?
        {
            ids.push(row.try_get("id")?);
            credentials.push(
                serde_json::from_value(row.try_get("credential")?).map_err(|_| unavailable())?,
            );
        }

        let (_, grant) = enrollment(tx, id).await?;

        Ok(Self {
            ids,
            credentials,
            grant,
        })
    }

    fn registration(&self, session: &Session, label: &str) -> Result<Digest32> {
        if self.ids.is_empty() && self.grant.is_none() {
            return Err(ApiError::new(
                403,
                "ENROLLMENT_REQUIRED",
                "设置码无效或已过期",
            ));
        }

        if self.ids.len() >= 10 {
            return Err(ApiError::new(
                409,
                "PASSKEY_LIMIT",
                "最多可登记 10 个通行密钥",
            ));
        }

        digest((
            "register",
            session.identity_id,
            session.id,
            label,
            &self.ids,
            &self.grant,
        ))
    }
}

fn command_binding(
    session: &Session,
    command: &Command<'_>,
    access: &access::Access,
    level: Level,
    keys: &[Uuid],
) -> Result<Digest32> {
    digest((
        "organization",
        session.identity_id,
        session.id,
        keys,
        level,
        access.policy_version,
        access.access_version,
        access.role,
        command,
    ))
}

pub async fn issue_enrollment(db: &Pool, github_id: i64, recover: bool) -> Result<String> {
    let mut random = [0; 24];
    rand_bytes(&mut random).map_err(|_| unavailable())?;
    let code = URL_SAFE_NO_PAD.encode(random);
    let mut db = db.get().await?;

    let tx = db.transaction().await?;
    let user: Uuid = tx
        .query_opt(
            "UPDATE identities SET passkey_required = true WHERE github_id = $1 RETURNING id",
            &[&github_id],
        )
        .await?
        .ok_or_else(|| ApiError::new(404, "IDENTITY_NOT_FOUND", "请先使用该 GitHub 账号登录"))?
        .try_get(0)?;

    let removed: i64 = if recover {
        tx.execute("DELETE FROM sessions WHERE identity_id = $1", &[&user])
            .await?;
        tx.execute("DELETE FROM passkeys WHERE identity_id = $1", &[&user])
            .await? as i64
    } else {
        if tx
            .query_opt(
                "SELECT 1 FROM passkeys WHERE identity_id = $1 LIMIT 1",
                &[&user],
            )
            .await?
            .is_some()
        {
            return Err(ApiError::new(
                409,
                "PASSKEY_EXISTS",
                "已登记通行密钥，请使用现有密钥添加新密钥，或明确选择恢复",
            ));
        }

        0
    };

    sudo::security_changed(&tx, user).await?;
    let hash = digest((user, &code))?;
    tx.execute(
        "INSERT INTO passkey_enrollments (identity_id, code_digest)
         VALUES ($1, $2)
         ON CONFLICT (identity_id) DO UPDATE
         SET code_digest = excluded.code_digest, expires_at = excluded.expires_at",
        &[&user, &&hash[..]],
    )
    .await?;

    let action = if recover {
        "security.recovery_started"
    } else {
        "security.enrollment_started"
    };

    tx.execute(
        "INSERT INTO audit_events (action, target_id, details) VALUES ($1, $2, $3)",
        &[
            &action,
            &user,
            &json!({"source": "apiv3ctl", "removed": removed}),
        ],
    )
    .await?;

    tx.commit().await?;
    Ok(code)
}

async fn save(
    tx: &Transaction<'_>,
    session: &Session,
    purpose: &str,
    binding: &Digest32,
    state: impl Serialize,
    sudo_org: Option<Uuid>,
) -> Result<()> {
    tx.execute(
        "INSERT INTO passkey_challenges (session_id, purpose, binding, state, sudo_organization)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (session_id, purpose) DO UPDATE
         SET binding = excluded.binding, state = excluded.state, expires_at = excluded.expires_at,
             sudo_organization = excluded.sudo_organization",
        &[
            &session.id,
            &purpose,
            &&binding[..],
            &encode(state)?,
            &sudo_org,
        ],
    )
    .await?;

    Ok(())
}

async fn consume<T: DeserializeOwned>(
    tx: &Transaction<'_>,
    session: &Session,
    purpose: &str,
    binding: &Digest32,
) -> Result<T> {
    let row = tx
        .query_opt(
            "DELETE FROM passkey_challenges
             WHERE session_id = $1 AND purpose = $2
             RETURNING state, expires_at > clock_timestamp() AND binding = $3 AS valid",
            &[&session.id, &purpose, &&binding[..]],
        )
        .await?
        .ok_or_else(changed)?;
    if !row.try_get::<_, bool>("valid")? {
        return Err(changed());
    }

    serde_json::from_value(row.try_get("state")?).map_err(|_| unavailable())
}

async fn audit(tx: &Transaction<'_>, session: &Session, action: &str, target: Uuid) -> Result<()> {
    tx.execute(
        "INSERT INTO audit_events (actor_id, action, target_id) VALUES ($1, $2, $3)",
        &[&session.identity_id, &action, &target],
    )
    .await?;

    Ok(())
}

impl Passkeys {
    pub fn new(origin: &Url, required: bool) -> anyhow::Result<Self> {
        let domain = origin
            .domain()
            .ok_or_else(|| anyhow::anyhow!("Passkeys require a DNS name or localhost"))?;

        anyhow::ensure!(
            origin.username().is_empty()
                && origin.password().is_none()
                && origin.path() == "/"
                && origin.query().is_none()
                && origin.fragment().is_none()
                && (origin.scheme() == "https"
                    || (domain == "localhost" && origin.scheme() == "http")),
            "Expected an HTTPS origin or http://localhost"
        );

        let rp = WebauthnBuilder::new(domain, origin)?
            .rp_name("better-apiv3")
            .timeout(TIMEOUT)
            .build()?;

        Ok(Self {
            rp,
            required,
            sudo_timeout: crate::config::default_sudo_timeout(),
        })
    }

    pub(crate) fn with_sudo_timeout(mut self, minutes: u16) -> Self {
        self.sudo_timeout = minutes;
        self
    }

    pub async fn summary(&self, db: &Pool, session: &Session) -> Result<Summary> {
        let mut db = db.get().await?;
        let tx = db.transaction().await?;
        lock_session(&tx, session).await?;

        let mut keys = Vec::new();
        for row in tx
            .query(
                "SELECT id, label, created_at, used_at FROM passkeys
                 WHERE identity_id = $1
                 ORDER BY id",
                &[&session.identity_id],
            )
            .await?
        {
            keys.push(KeyInfo {
                id: row.try_get("id")?,
                label: row.try_get("label")?,
                created_at: row.try_get("created_at")?,
                used_at: row.try_get("used_at")?,
            });
        }

        let (required, code) = enrollment(&tx, session.identity_id).await?;

        tx.commit().await?;

        Ok(Summary {
            required: self.required || !keys.is_empty() || required,
            setup_github_id: (keys.is_empty() && code.is_none())
                .then(|| session.github_id.to_string()),
            keys,
        })
    }

    async fn confirm(
        &self,
        tx: &Transaction<'_>,
        session: &Session,
        keys: &mut KeySet,
        binding: &Digest32,
        sudo_org: Option<Uuid>,
        proof: Option<&PublicKeyCredential>,
    ) -> Result<Step<()>> {
        if keys.ids.is_empty() {
            return Err(required());
        }

        let Some(proof) = proof else {
            let (options, auth) = self
                .rp
                .start_passkey_authentication(&keys.credentials)
                .map_err(|_| unavailable())?;
            save(tx, session, "confirm", binding, auth, sudo_org).await?;

            return Ok(Step::Confirm(options));
        };

        let auth: PasskeyAuthentication = consume(tx, session, "confirm", binding).await?;
        if proof.type_ != "public-key"
            || proof
                .get_user_unique_id()
                .is_some_and(|handle| handle != session.identity_id.as_bytes())
        {
            return Err(invalid());
        }

        let result = self
            .rp
            .finish_passkey_authentication(proof, &auth)
            .map_err(|_| invalid())?;

        if !result.user_verified() {
            return Err(invalid());
        }

        let (id, key) = keys
            .ids
            .iter()
            .zip(&mut keys.credentials)
            .find(|(_, k)| k.cred_id() == result.cred_id())
            .ok_or_else(invalid)?;
        key.update_credential(&result).ok_or_else(invalid)?;

        let updated = tx
            .execute(
                "UPDATE passkeys
                 SET used_at = clock_timestamp(), credential = $1, last_counter = $2
                 WHERE id = $3 AND identity_id = $4 AND (last_counter = 0 OR last_counter < $2)",
                &[
                    &encode(key)?,
                    &i64::from(result.counter()),
                    id,
                    &session.identity_id,
                ],
            )
            .await?;
        if updated != 1 {
            return Err(invalid());
        }

        audit(tx, session, "security.confirmed", *id).await?;
        Ok(Step::Ready(()))
    }

    pub async fn start_registration(
        &self,
        db: &Pool,
        session: &Session,
        label: &str,
        code: Option<&str>,
        proof: Option<&PublicKeyCredential>,
    ) -> Result<Step<CreationChallengeResponse>> {
        let label = valid_label(label)?;
        let mut db = db.get().await?;

        let tx = db.transaction().await?;
        lock_session(&tx, session).await?;
        let mut keys = KeySet::load(&tx, session.identity_id).await?;
        let binding = keys.registration(session, label)?;

        if keys.ids.is_empty() {
            let supplied = digest((session.identity_id, code.unwrap_or_default().trim()))?;
            if !keys
                .grant
                .as_ref()
                .is_some_and(|hash| memcmp::eq(hash, &supplied))
            {
                return Err(ApiError::new(
                    403,
                    "ENROLLMENT_REQUIRED",
                    "设置码无效或已过期",
                ));
            }
        } else {
            let update = digest(("add", binding))?;
            match self
                .confirm(&tx, session, &mut keys, &update, None, proof)
                .await
            {
                Ok(Step::Ready(())) => {}
                Ok(Step::Confirm(options)) => {
                    tx.commit().await?;
                    return Ok(Step::Confirm(options));
                }
                Err(error) => {
                    tx.commit().await?;
                    return Err(error);
                }
            }
        }

        let excluded = keys
            .credentials
            .iter()
            .map(|k| k.cred_id().clone())
            .collect();

        let (options, state) = self
            .rp
            .start_passkey_registration(
                session.identity_id,
                &session.login,
                &session.login,
                Some(excluded),
            )
            .map_err(|_| unavailable())?;

        save(&tx, session, "register", &binding, state, None).await?;
        tx.commit().await?;
        Ok(Step::Ready(options))
    }

    pub async fn finish_registration(
        &self,
        db: &Pool,
        session: &Session,
        label: &str,
        response: &RegisterPublicKeyCredential,
    ) -> Result<Uuid> {
        let label = valid_label(label)?;
        let mut db = db.get().await?;

        let tx = db.transaction().await?;
        lock_session(&tx, session).await?;
        let keys = KeySet::load(&tx, session.identity_id).await?;
        let binding = keys.registration(session, label)?;

        let check = consume::<PasskeyRegistration>(&tx, session, "register", &binding)
            .await
            .and_then(|state| {
                if response.type_ != "public-key" {
                    return Err(invalid());
                }

                self.rp
                    .finish_passkey_registration(response, &state)
                    .map_err(|_| invalid())
            });

        let credential = match check {
            Ok(key) => key,
            Err(error) => {
                tx.commit().await?;
                return Err(error);
            }
        };

        let id: Option<Uuid> = tx
            .query_opt(
                "INSERT INTO passkeys (identity_id, label, credential_id, credential)
                 VALUES ($1, $2, $3, $4)
                 ON CONFLICT (credential_id) DO NOTHING
                 RETURNING id",
                &[
                    &session.identity_id,
                    &label,
                    &credential.cred_id().as_slice(),
                    &encode(&credential)?,
                ],
            )
            .await?
            .map(|row| row.try_get(0))
            .transpose()?;

        let Some(id) = id else {
            tx.commit().await?;
            return Err(invalid());
        };

        tx.execute(
            "DELETE FROM passkey_enrollments WHERE identity_id = $1",
            &[&session.identity_id],
        )
        .await?;

        sudo::security_changed(&tx, session.identity_id).await?;
        audit(&tx, session, "security.passkey_added", id).await?;
        tx.commit().await?;
        Ok(id)
    }

    pub async fn remove(
        &self,
        db: &Pool,
        session: &Session,
        id: Uuid,
        proof: Option<&PublicKeyCredential>,
    ) -> Result<Step<()>> {
        let mut db = db.get().await?;
        let tx = db.transaction().await?;
        lock_session(&tx, session).await?;

        let mut keys = KeySet::load(&tx, session.identity_id).await?;
        if !keys.ids.contains(&id) {
            return Err(ApiError::new(404, "PASSKEY_NOT_FOUND", "通行密钥不存在"));
        }
        if keys.ids.len() < 2 {
            return Err(ApiError::new(409, "LAST_PASSKEY", "请先登记另一个通行密钥"));
        }

        let binding = digest(("remove", session.identity_id, session.id, &keys.ids, id))?;
        let result = self
            .confirm(&tx, session, &mut keys, &binding, None, proof)
            .await;

        if matches!(result, Ok(Step::Ready(()))) {
            tx.execute(
                "DELETE FROM passkeys WHERE identity_id = $1 AND id = $2",
                &[&session.identity_id, &id],
            )
            .await?;

            sudo::security_changed(&tx, session.identity_id).await?;
            audit(&tx, session, "security.passkey_removed", id).await?;
        }

        tx.commit().await?;

        result
    }

    pub async fn authorize(
        &self,
        db: &Pool,
        session: &Session,
        command: &Command<'_>,
        proof: Option<&PublicKeyCredential>,
    ) -> Result<Step<Approval>> {
        self.authorize_level(db, session, command, proof, Role::Owner, Level::Critical)
            .await
    }

    pub async fn authorize_level(
        &self,
        db: &Pool,
        session: &Session,
        command: &Command<'_>,
        proof: Option<&PublicKeyCredential>,
        role: Role,
        level: Level,
    ) -> Result<Step<Approval>> {
        let mut db = db.get().await?;
        let tx = db.transaction().await?;
        let org = command.organization;
        let access = access::require(&tx, session, org, role).await?;
        let mut grant = None;
        let mut ids = Vec::new();

        if level == Level::Sensitive && proof.is_none() {
            grant = sudo::active(&tx, session, org, &access)
                .await?
                .map(|g| g.id);
        }

        if level != Level::Normal && grant.is_none() {
            let mut keys = KeySet::load(&tx, session.identity_id).await?;
            let binding = command_binding(session, command, &access, level, &keys.ids)?;
            let sudo_org = (level == Level::Sensitive).then_some(org);
            let result = self
                .confirm(&tx, session, &mut keys, &binding, sudo_org, proof)
                .await;

            match result {
                Ok(Step::Confirm(options)) => {
                    tx.commit().await?;
                    return Ok(Step::Confirm(options));
                }
                Err(error) => {
                    tx.commit().await?;
                    return Err(error);
                }
                Ok(Step::Ready(())) => {
                    if let Some(org) = sudo_org {
                        let id = sudo::begin(&tx, session, org, &access, self.sudo_timeout).await?;
                        grant = Some(id);
                    } else {
                        ids = keys.ids;
                    }
                }
            }
        } else if proof.is_some() {
            return Err(changed());
        }

        let binding = command_binding(session, command, &access, level, &ids)?;
        tx.commit().await?;

        Ok(Step::Ready(Approval {
            binding,
            policy_version: access.policy_version,
            access_version: access.access_version,
            level,
            grant,
            at: Instant::now(),
        }))
    }
}

impl Approval {
    pub async fn consume_for(
        self,
        tx: &Transaction<'_>,
        session: &Session,
        command: &Command<'_>,
        role: Role,
    ) -> Result<access::Access> {
        let current = access::require(tx, session, command.organization, role).await?;
        self.recheck(tx, session, command, &current).await?;
        Ok(current)
    }

    pub async fn consume<'a, 'db>(
        self,
        tx: &'a Transaction<'db>,
        session: &Session,
        command: &Command<'_>,
    ) -> Result<Manager<'a, 'db>> {
        let manager =
            access::manage(tx, session, command.organization, self.policy_version).await?;
        self.recheck(tx, session, command, &manager.access).await?;
        Ok(manager)
    }

    async fn recheck(
        &self,
        tx: &Transaction<'_>,
        session: &Session,
        command: &Command<'_>,
        current: &access::Access,
    ) -> Result<()> {
        if current.policy_version != self.policy_version
            || current.access_version != self.access_version
            || self.at.elapsed() >= TIMEOUT
        {
            return Err(policy_changed());
        }

        let ids = match self.level {
            Level::Normal => Vec::new(),
            Level::Sensitive => {
                let expected = self.grant.ok_or_else(policy_changed)?;
                let grant = sudo::active(tx, session, command.organization, current)
                    .await?
                    .ok_or_else(policy_changed)?;

                if grant.id != expected {
                    return Err(policy_changed());
                }
                Vec::new()
            }
            Level::Critical => KeySet::load(tx, session.identity_id).await?.ids,
        };

        if self.binding != command_binding(session, command, current, self.level, &ids)? {
            return Err(policy_changed());
        }
        Ok(())
    }
}
