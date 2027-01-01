use super::App;
use crate::{
    access::{Access, Role},
    http::ApiError,
    identity::Session,
    passkeys::{Approval, Command, Level, Step},
};
use serde::{Deserialize, Serialize};
use tokio_postgres::Transaction;
use uuid::Uuid;
use webauthn_rs::prelude::PublicKeyCredential;

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub(super) struct Action<T> {
    pub edit: T,
    #[schemars(with = "Option<serde_json::Value>")]
    proof: Option<PublicKeyCredential>,
}

pub(super) struct Authorized {
    org: Uuid,
    project: Uuid,
    name: &'static str,
    body: Vec<u8>,
    approval: Approval,
    role: Role,
}

impl<T: Serialize> Action<T> {
    pub async fn authorize(
        &self,
        c: &App,
        session: &Session,
        project: Uuid,
        name: &'static str,
        role: Role,
        level: Level,
    ) -> Result<Step<Authorized>, ApiError> {
        let org =
            c.db.get()
                .await?
                .query_opt(
                    "SELECT organization_id FROM projects WHERE id = $1",
                    &[&project],
                )
                .await?
                .ok_or_else(|| ApiError::new(404, "PROJECT_NOT_FOUND", "项目不存在"))?
                .get(0);

        let body = serde_json::to_vec(&self.edit).map_err(|_| ApiError::invalid("edit"))?;

        let command = Command {
            organization: org,
            action: name,
            target: project,
            payload: &body,
            if_match: None,
        };

        Ok(
            match c
                .passkeys
                .authorize_level(&c.db, session, &command, self.proof.as_ref(), role, level)
                .await?
            {
                Step::Confirm(opts) => Step::Confirm(opts),
                Step::Ready(approval) => Step::Ready(Authorized {
                    org,
                    project,
                    name,
                    body,
                    approval,
                    role,
                }),
            },
        )
    }
}

impl Authorized {
    pub async fn consume(
        self,
        tx: &Transaction<'_>,
        session: &Session,
    ) -> Result<(Uuid, Access), ApiError> {
        let command = Command {
            organization: self.org,
            action: self.name,
            target: self.project,
            payload: &self.body,
            if_match: None,
        };

        let access = self
            .approval
            .consume_for(tx, session, &command, self.role)
            .await?;

        tx.query_opt(
            "SELECT id FROM projects WHERE id = $1 AND organization_id = $2 FOR NO KEY UPDATE",
            &[&self.project, &self.org],
        )
        .await?
        .ok_or_else(|| ApiError::new(404, "PROJECT_NOT_FOUND", "项目不存在"))?;

        Ok((self.org, access))
    }
}

pub(super) fn confirmation(
    options: webauthn_rs::prelude::RequestChallengeResponse,
    level: Level,
    c: &App,
) -> super::Reply {
    let mut response = serde_json::json!({"status": "confirm", "options": options});

    if level == Level::Sensitive {
        response["sudoTimeoutMinutes"] = c.options.sudo_timeout_minutes.into();
    }

    Ok(axum::Json(response))
}
