#![forbid(unsafe_code)]

use cryptoki::{
    context::{CInitializeArgs, CInitializeFlags, Pkcs11},
    mechanism::{
        dsa::{HedgeType, SignAdditionalContext},
        eddsa::{EddsaParams, EddsaSignatureScheme},
        rsa::{PkcsMgfType, PkcsPssParams},
        Mechanism, MechanismType,
    },
    object::{Attribute, AttributeType, KeyType, MlDsaParameterSetType, ObjectClass},
    session::{Session, UserType},
    types::{RawAuthPin, Ulong},
};
use rustix::{
    fs::OFlags,
    process::{geteuid, setrlimit, Resource, Rlimit},
};
use secrecy::ExposeSecretMut;
use std::{
    env,
    fs::{self, Metadata, OpenOptions},
    io::{self, Read, Write},
    num::NonZeroUsize,
    os::unix::fs::{MetadataExt, OpenOptionsExt},
    path::Path,
    process::ExitCode,
    sync::atomic::{AtomicBool, Ordering},
};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

const MAX_FRAME: usize = 1024 * 1024;

// cryptoki reports C_FindObjectsFinal failures from Drop only via log::error!.
struct ProviderErrors(AtomicBool);

static ERRORS: ProviderErrors = ProviderErrors(AtomicBool::new(false));

impl log::Log for ProviderErrors {
    fn enabled(&self, metadata: &log::Metadata) -> bool {
        metadata.level() == log::Level::Error
    }

    fn log(&self, record: &log::Record) {
        if self.enabled(record.metadata()) {
            self.0.store(true, Ordering::Relaxed);
        }
    }

    fn flush(&self) {}
}

fn trusted(metadata: &Metadata, mask: u32) -> bool {
    metadata.is_file()
        && metadata.mode() & mask == 0
        && (metadata.uid() == 0 || metadata.uid() == geteuid().as_raw())
}

fn login(session: &Session, path: &Path) -> Result<()> {
    let mut file = OpenOptions::new()
        .read(true)
        .custom_flags((OFlags::NOFOLLOW | OFlags::NONBLOCK).bits() as i32)
        .open(path)?;
    let info = file.metadata()?;

    if !trusted(&info, 0o077) || !(1..=1025).contains(&info.len()) {
        return Err("invalid PIN file".into());
    }

    let mut secret = RawAuthPin::new(Box::new(vec![0u8; 1026]));
    let bytes = secret.expose_secret_mut();
    let n = file.read(bytes)?;
    if n == 0 || n != info.len() as usize {
        return Err("incomplete PIN file".into());
    }

    let len = n - usize::from(bytes[n - 1] == b'\n');
    if !(1..=1024).contains(&len) {
        return Err("invalid PIN size".into());
    }

    bytes.truncate(len);
    session.login_with_raw(UserType::User, &secret)?;
    Ok(())
}

#[derive(Copy, Clone, Eq, PartialEq)]
enum Purpose {
    Ml,
    Rsa,
    FeedMl,
    FeedRsa,
    Archive,
}

const FEED_DOMAIN: &[u8] = b"apiv3-sparkle-v1";

fn mechanism(purpose: Purpose) -> Mechanism<'static> {
    match purpose {
        Purpose::Archive => Mechanism::Eddsa(EddsaParams::new(EddsaSignatureScheme::Ed25519)),
        Purpose::Ml | Purpose::FeedMl => Mechanism::MlDsa(SignAdditionalContext::new(
            HedgeType::Preferred,
            (purpose == Purpose::FeedMl).then_some(FEED_DOMAIN),
        )),
        Purpose::Rsa | Purpose::FeedRsa => Mechanism::Sha512RsaPkcsPss(PkcsPssParams {
            hash_alg: MechanismType::SHA512,
            mgf: PkcsMgfType::MGF1_SHA512,
            s_len: Ulong::new(64),
        }),
    }
}

fn sign(session: &Session, id: Vec<u8>, purpose: Purpose, data: &[u8]) -> Result<Vec<u8>> {
    let (key_type, size) = match purpose {
        Purpose::Archive => (KeyType::EC_EDWARDS, 64),
        Purpose::Ml | Purpose::FeedMl => (KeyType::ML_DSA, 4627),
        Purpose::Rsa | Purpose::FeedRsa => (KeyType::RSA, 512),
    };

    let mut query = vec![
        Attribute::Class(ObjectClass::PRIVATE_KEY),
        Attribute::Token(true),
        Attribute::Private(true),
        Attribute::KeyType(key_type),
        Attribute::Id(id),
    ];

    if key_type == KeyType::ML_DSA {
        query.push(Attribute::ParameterSet(
            MlDsaParameterSetType::ML_DSA_87.into(),
        ));
    }

    let mut objects = session.iter_objects_with_cache_size(&query, NonZeroUsize::MIN)?;
    let key = objects.next().ok_or("missing key")??;
    if objects.next().is_some() {
        return Err("ambiguous key".into());
    }

    drop(objects);
    if ERRORS.0.load(Ordering::Relaxed) {
        return Err("object search failed".into());
    }

    let attrs = session.get_attributes(
        key,
        &[
            AttributeType::Sign,
            AttributeType::Sensitive,
            AttributeType::Extractable,
            AttributeType::NeverExtractable,
            AttributeType::AlwaysSensitive,
        ],
    )?;

    if attrs
        != [
            Attribute::Sign(true),
            Attribute::Sensitive(true),
            Attribute::Extractable(false),
            Attribute::NeverExtractable(true),
            Attribute::AlwaysSensitive(true),
        ]
    {
        return Err("invalid key attributes".into());
    }

    let sig = session.sign(&mechanism(purpose), key, data)?;
    if sig.len() != size {
        return Err("invalid signature size".into());
    }

    Ok(sig)
}

fn use_token(
    api: &Pkcs11,
    serial: &str,
    id: Vec<u8>,
    pin: &Path,
    purpose: Purpose,
    data: &[u8],
) -> Result<Vec<u8>> {
    let slots = api.get_slots_with_token()?;
    if slots.len() > 1024 {
        return Err("unexpected slot count".into());
    }

    let mut selected = None;
    for slot in slots {
        if api
            .get_token_info(slot)?
            .serial_number()
            .trim_end_matches('\0')
            == serial
            && selected.replace(slot).is_some()
        {
            return Err("ambiguous token".into());
        }
    }

    let slot = selected.ok_or("no matching token")?;
    let info = api.get_mechanism_info(slot, mechanism(purpose).mechanism_type())?;
    if !info.hardware() || !info.sign() {
        return Err("missing hardware mechanism".into());
    }

    let session = api.open_ro_session_no_drop(slot)?;
    let result = login(&session, pin).and_then(|_| {
        let signature = sign(&session, id, purpose, data);
        session.logout()?;
        signature
    });
    session.close()?;

    result
}

fn framed(data: &[u8]) -> bool {
    let Some(rest) = data
        .strip_prefix(b"DSSEv1 42 application/vnd.apiv3.channel-head.v1+json ")
        .filter(|_| data.len() <= 2048)
        .or_else(|| data.strip_prefix(b"DSSEv1 44 application/vnd.apiv3.channel-policy.v1+json "))
    else {
        return false;
    };

    let Some(split) = rest.iter().position(|b| *b == b' ') else {
        return false;
    };
    let length = rest.len() - split - 1;
    length > 0 && length.to_string().as_bytes() == &rest[..split]
}

fn run() -> Result<()> {
    setrlimit(
        Resource::Core,
        Rlimit {
            current: Some(0),
            maximum: Some(0),
        },
    )?;

    log::set_logger(&ERRORS).map_err(|_| "cannot monitor provider")?;
    log::set_max_level(log::LevelFilter::Error);
    let args: Vec<_> = env::args().collect();
    let [_, algorithm, module, serial, id, pin] = args.as_slice() else {
        return Err("invalid arguments".into());
    };

    let purpose = match algorithm.as_str() {
        "ml-dsa-87" => Purpose::Ml,
        "rsa-4096-pss-sha512" => Purpose::Rsa,
        "sparkle-ml-dsa-87" => Purpose::FeedMl,
        "sparkle-rsa-4096" => Purpose::FeedRsa,
        "sparkle-ed25519" => Purpose::Archive,
        _ => return Err("unsupported algorithm".into()),
    };

    if !Path::new(module).is_absolute()
        || !trusted(&fs::metadata(module)?, 0o022)
        || !Path::new(pin).is_absolute()
        || !(1..=16).contains(&serial.len())
        || !(2..=256).contains(&id.len())
        || id.bytes().any(|x| x.is_ascii_uppercase())
    {
        return Err("invalid device configuration".into());
    }

    let key = hex::decode(id)?;
    let limit = match purpose {
        Purpose::Ml | Purpose::Rsa => MAX_FRAME,
        Purpose::FeedMl | Purpose::FeedRsa => 2 * MAX_FRAME,
        Purpose::Archive => 512 * MAX_FRAME,
    };
    let mut bytes = Vec::new();
    io::stdin().take(limit as u64 + 1).read_to_end(&mut bytes)?;

    let valid = match purpose {
        Purpose::Ml | Purpose::Rsa => framed(&bytes),
        Purpose::Archive => bytes.starts_with(b"PK\x03\x04"),
        Purpose::FeedMl | Purpose::FeedRsa => bytes.starts_with(b"<?xml "),
    };

    if bytes.len() > limit || !valid {
        return Err("invalid signing input".into());
    }

    if purpose == Purpose::FeedRsa {
        bytes = [FEED_DOMAIN, b"\0", &bytes].concat();
    }

    let api = Pkcs11::new(module)?;
    api.initialize(CInitializeArgs::new(CInitializeFlags::OS_LOCKING_OK))?;
    let result = use_token(&api, serial, key, Path::new(pin), purpose, &bytes);
    api.finalize()?;

    let signature = result?;
    if ERRORS.0.load(Ordering::Relaxed) {
        return Err("provider reported errors".into());
    }

    io::stdout().lock().write_all(&signature)?;
    Ok(())
}

fn main() -> ExitCode {
    match run() {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            if let Some(cryptoki::error::Error::Pkcs11(rv, function)) = error.downcast_ref() {
                eprintln!("{function:?} failed: {rv:?}");
            }
            ExitCode::FAILURE
        }
    }
}
