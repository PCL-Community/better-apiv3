use crate::{
    dsse::{self, Algorithm, Envelope, Key, Signature},
    publication::{
        delivery::{self, Enroll, Public},
        wire::{Head, Reference},
    },
    release::{
        model::Approval,
        settings::{self, SignerKey},
        sha,
    },
};
use anyhow::Result;
use base64::{Engine, engine::general_purpose::STANDARD};
use chrono::{Duration, Utc};
use openssl::{
    pkey::{KeyType, PKey, Private},
    rsa::Rsa,
};
use tokio_postgres::Transaction;
use uuid::Uuid;

pub struct Pair {
    public: [Key; 2],
    private: [PKey<Private>; 2],
}

fn token() -> String {
    sha(Uuid::new_v4().as_bytes())
}

impl Pair {
    pub async fn generate() -> Result<Self> {
        tokio::task::spawn_blocking(|| {
            let mut seed = [0; 32];
            openssl::rand::rand_bytes(&mut seed)?;

            let private = [
                PKey::private_key_from_seed(None, KeyType::ML_DSA_87, None, &seed)?,
                PKey::from_rsa(Rsa::generate(4096)?)?,
            ];

            let key = |i: usize, algorithm| -> Result<Key> {
                let der = private[i].public_key_to_der()?;

                Ok(Key {
                    keyid: sha(&der),
                    algorithm,
                    spki_base64: STANDARD.encode(der),
                })
            };

            Ok(Self {
                public: [key(0, Algorithm::MlDsa87)?, key(1, Algorithm::Rsa4096)?],
                private,
            })
        })
        .await?
    }

    pub async fn enroll(&self, tx: &Transaction<'_>, project: Uuid, channel: Uuid) -> Result<()> {
        let keys = self.public.each_ref().map(|k| SignerKey {
            algorithm: k.algorithm.name().into(),
            spki_base64: k.spki_base64.clone(),
            token_digest: token(),
        });

        settings::enroll_keys(tx, project, channel, 1, &keys).await?;
        Ok(())
    }

    pub async fn activate(
        &self,
        tx: &Transaction<'_>,
        approval: &Approval,
        index: &[u8],
    ) -> Result<()> {
        let now = Utc::now();
        let head = Head {
            org_id: approval.org_id,
            project_id: approval.project_id,
            project: approval.project.clone(),
            channel_id: approval.channel_id,
            channel: approval.channel.clone(),
            epoch: 1,
            sequence: 1,
            policy_version: 1,
            operation: "publish".into(),
            release_id: approval.id,
            authorization_sha256: sha(serde_json::to_vec(approval)?),
            issued_at: now,
            expires_at: now + Duration::hours(48),
            index: Reference::new(index),
        };

        let payload = serde_json::to_vec(&head)?;
        let message = dsse::pae(dsse::HEAD, &payload)?;

        let sign = |i: usize| -> Result<Signature> {
            Ok(Signature {
                keyid: self.public[i].keyid.clone(),
                sig: STANDARD.encode(dsse::sign_fixture(&self.private[i], &message)?),
            })
        };

        let envelope = Envelope::seal(dsse::HEAD, &payload, [sign(0)?, sign(1)?], &self.public)?;

        tx.execute(
            "WITH head AS (
                 INSERT INTO signed_heads (
                     project_id, channel_id, epoch, sequence, policy_version,
                     action, release_id, index_digest, envelope
                 )
                 VALUES ($1, $2, 1, 1, 1, 'publish', $3, $4, $5)
                 RETURNING project_id, channel_id, epoch, sequence
             )
             INSERT INTO active_heads (project_id, channel_id, epoch, sequence)
             SELECT * FROM head",
            &[
                &approval.project_id,
                &approval.channel_id,
                &approval.id,
                &head.index.sha256,
                &serde_json::to_vec(&envelope)?,
            ],
        )
        .await?;

        Ok(())
    }
}

pub async fn distribution(tx: &Transaction<'_>, project: Uuid) -> Result<()> {
    let mut entries = vec![];

    for key in Pair::generate().await?.public {
        entries.push(Enroll {
            scheme: None,
            usage: "sparkle".into(),
            algorithm: key.algorithm.name().into(),
            material: key.spki_base64,
            token_digest: token(),
        });
    }

    entries.push(Enroll {
        scheme: None,
        usage: "archive".into(),
        algorithm: "ed25519".into(),
        material: STANDARD.encode(PKey::generate_ed25519()?.raw_public_key()?),
        token_digest: token(),
    });

    let mut revision = delivery::load(tx, project).await?.0;

    for input in entries {
        let key = input.prepare().await?;

        delivery::save(
            tx,
            project,
            revision,
            None,
            Some((&key, &input.token_digest)),
        )
        .await?;
        revision += 1;
    }

    for (usage, fingerprint, armor) in [
        (
            "apt",
            "573C91820E6D33999AAF0587EBD88A9095C28D37",
            include_str!("public-keys/apt.asc"),
        ),
        (
            "rpm",
            "D28970885E22DFD7E09C48CDCA77B831AED9729F",
            include_str!("public-keys/rpm.asc"),
        ),
        (
            "rpm-package",
            "C9E1AF158DA0609BE4DC8292018E06BF834B5B0D",
            include_str!("public-keys/rpm-package.asc"),
        ),
    ] {
        let key = Public {
            scheme: "openpgp-rsa4096".into(),
            algorithm: "openpgp".into(),
            usage: usage.into(),
            fingerprint: Some(fingerprint.into()),
            key_id: sha(fingerprint.as_bytes()),
            material: armor.into(),
        };

        delivery::save(tx, project, revision, None, Some((&key, &token()))).await?;
        revision += 1;
    }

    Ok(())
}
