use crate::release::sha;
use anyhow::{Context, Result, ensure};
use base64::{Engine, engine::general_purpose::STANDARD};
use openssl::{
    hash::MessageDigest,
    pkey::{KeyType, PKey, Public},
    rsa::Padding,
    sign::{RsaPssSaltlen, Verifier},
};
use serde::{Deserialize, Serialize};

pub const HEAD: &str = "application/vnd.apiv3.channel-head.v1+json";
pub const DELEGATION: &str = "application/vnd.apiv3.channel-policy.v1+json";

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq, schemars::JsonSchema)]
pub enum Algorithm {
    #[serde(rename = "ml-dsa-87")]
    MlDsa87,
    #[serde(rename = "rsa-4096-pss-sha512")]
    Rsa4096,
}

impl Algorithm {
    pub fn name(self) -> &'static str {
        match self {
            Self::MlDsa87 => "ml-dsa-87",
            Self::Rsa4096 => "rsa-4096-pss-sha512",
        }
    }

    pub fn size(self) -> usize {
        match self {
            Self::MlDsa87 => 4627,
            Self::Rsa4096 => 512,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Key {
    pub keyid: String,
    pub algorithm: Algorithm,
    pub spki_base64: String,
}

#[derive(Deserialize, Serialize, Clone, Debug, PartialEq, Eq, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Signature {
    pub keyid: String,
    pub sig: String,
}

#[derive(Deserialize, Serialize, Clone, Debug, PartialEq, Eq, schemars::JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Envelope {
    pub payload_type: String,
    pub payload: String,
    pub signatures: [Signature; 2],
}

pub fn decode(encoded: &str, max: usize) -> Result<Vec<u8>> {
    ensure!(
        !encoded.is_empty() && encoded.len() <= max.div_ceil(3) * 4,
        "Invalid encoded size"
    );

    let raw = STANDARD.decode(encoded)?;
    ensure!(
        raw.len() <= max && STANDARD.encode(&raw) == encoded,
        "Noncanonical base64"
    );

    Ok(raw)
}

pub fn pae(kind: &str, payload: &[u8]) -> Result<Vec<u8>> {
    ensure!(matches!(kind, HEAD | DELEGATION), "Unknown DSSE domain");

    let mut data = format!("DSSEv1 {} {} {} ", kind.len(), kind, payload.len()).into_bytes();
    ensure!(
        data.len() + payload.len() <= if kind == HEAD { 2048 } else { 1 << 20 },
        "Oversized DSSE message"
    );

    data.extend_from_slice(payload);
    Ok(data)
}

impl Key {
    pub fn read(&self) -> Result<PKey<Public>> {
        let der = decode(&self.spki_base64, 8192)?;
        ensure!(sha(&der) == self.keyid, "Wrong key ID");

        let p = PKey::public_key_from_der(&der)?;
        ensure!(p.public_key_to_der()? == der, "Noncanonical public key");

        ensure!(
            match self.algorithm {
                Algorithm::MlDsa87 => p.is_a(KeyType::ML_DSA_87),
                Algorithm::Rsa4096 => p.is_a(KeyType::RSA) && p.bits() == 4096,
            },
            "Unexpected signing key type"
        );

        Ok(p)
    }

    pub fn verify(&self, data: &[u8], signature: &[u8]) -> Result<()> {
        ensure!(
            signature.len() == self.algorithm.size(),
            "Unexpected signature size"
        );

        let key = self.read()?;
        let mut v = match self.algorithm {
            Algorithm::MlDsa87 => Verifier::new_without_digest(&key)?,
            Algorithm::Rsa4096 => {
                let mut v = Verifier::new(MessageDigest::sha512(), &key)?;
                v.set_rsa_padding(Padding::PKCS1_PSS)?;
                v.set_rsa_mgf1_md(MessageDigest::sha512())?;
                v.set_rsa_pss_saltlen(RsaPssSaltlen::custom(64))?;
                v
            }
        };

        ensure!(v.verify_oneshot(signature, data)?, "Invalid signature");
        Ok(())
    }
}

pub fn pair(keys: &[Key; 2]) -> Result<()> {
    ensure!(
        keys[0].algorithm != keys[1].algorithm && keys[0].keyid != keys[1].keyid,
        "Two distinct algorithms required"
    );

    for k in keys {
        k.read()?;
    }

    Ok(())
}

impl Envelope {
    pub fn seal(
        kind: &str,
        bytes: &[u8],
        signatures: [Signature; 2],
        keys: &[Key; 2],
    ) -> Result<Self> {
        let value = Self {
            payload_type: kind.to_owned(),
            payload: STANDARD.encode(bytes),
            signatures,
        };
        value.verify(kind, keys)?;

        Ok(value)
    }

    /// Verifies both signatures against trusted keys. The caller checks scope and time.
    pub fn verify(&self, expected: &str, keys: &[Key; 2]) -> Result<Vec<u8>> {
        ensure!(
            self.payload_type == expected,
            "Unexpected DSSE payload type"
        );
        ensure!(
            keys[0].algorithm != keys[1].algorithm && keys[0].keyid != keys[1].keyid,
            "Two distinct algorithms required"
        );

        let payload = decode(&self.payload, if expected == HEAD { 2048 } else { 1 << 20 })?;
        let message = pae(expected, &payload)?;

        for key in keys {
            let sig = self
                .signatures
                .iter()
                .find(|s| s.keyid == key.keyid)
                .context("Missing signature")?;
            key.verify(&message, &decode(&sig.sig, 4627)?)?;
        }

        Ok(payload)
    }
}

#[cfg(test)]
pub(crate) fn sign(
    key: &openssl::pkey::PKeyRef<openssl::pkey::Private>,
    message: &[u8],
) -> Vec<u8> {
    sign_fixture(key, message).unwrap()
}

#[cfg(any(test, feature = "demo"))]
pub(crate) fn sign_fixture(
    key: &openssl::pkey::PKeyRef<openssl::pkey::Private>,
    message: &[u8],
) -> Result<Vec<u8>> {
    use openssl::sign::Signer;

    let mut signer = if key.is_a(KeyType::RSA) {
        let mut s = Signer::new(MessageDigest::sha512(), key)?;
        s.set_rsa_padding(Padding::PKCS1_PSS)?;
        s.set_rsa_mgf1_md(MessageDigest::sha512())?;
        s.set_rsa_pss_saltlen(RsaPssSaltlen::custom(64))?;
        s
    } else {
        Signer::new_without_digest(key)?
    };

    Ok(signer.sign_oneshot_to_vec(message)?)
}
