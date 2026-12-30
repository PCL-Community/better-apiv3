use crate::{dsse, publication::delivery::Delivery};
use anyhow::{Context, Result, bail, ensure};
use openssl::{
    pkey::{Id, PKey},
    sign::Verifier,
};
use quick_xml::{Reader, events::Event};
use std::{
    collections::{HashMap, HashSet},
    io::{Cursor, Read},
};
use zip::ZipArchive;

fn fields(xml: &str) -> Result<HashMap<String, String>> {
    let mut reader = Reader::from_str(xml);
    reader.config_mut().trim_text(true);

    let mut key = None;
    let mut fields = HashMap::new();
    let mut depth = 0_usize;
    let mut keys = HashSet::new();

    loop {
        match reader.read_event()? {
            Event::Start(element) => {
                let tag = element.name();

                match (depth, tag.as_ref()) {
                    (0, "plist") | (1, "dict") => depth += 1,
                    (2, "key") => {
                        let name = reader.read_text(tag)?.into_inner().into_owned();
                        ensure!(keys.insert(name.clone()), "Duplicate property list entry");
                        key = Some(name);
                    }
                    (2, "string") => {
                        let name = key.take().context("Missing key")?;
                        let value = reader.read_text(tag)?;
                        fields.insert(name, quick_xml::escape::unescape(&value)?.into_owned());
                    }
                    (2.., _) => {
                        key = None;
                        depth += 1;
                    }
                    _ => bail!("Invalid property list"),
                }
            }
            Event::End(_) => {
                depth = depth.checked_sub(1).context("Unexpected plist end")?;
            }
            Event::DocType(v) => ensure!(!v.contains('['), "Unexpected inline XML definitions"),
            Event::Eof => break,
            Event::Empty(_) => key = None,
            _ => {}
        }
    }

    ensure!(depth == 0, "Incomplete property list");
    Ok(fields)
}

fn read(app: &mut ZipArchive<Cursor<&[u8]>>, path: &str, max: u64) -> Result<Vec<u8>> {
    let entry = app.by_name(path)?;
    let size = entry.size();
    ensure!(
        entry.is_file() && !entry.is_symlink() && size > 0 && size <= max,
        "Invalid application file"
    );

    let mut bytes = Vec::with_capacity(size as usize);
    entry.take(max + 1).read_to_end(&mut bytes)?;
    ensure!(bytes.len() == size as usize, "Unexpected file length");

    Ok(bytes)
}

pub fn check(data: &[u8], config: &Delivery, version: &str, build: &str, arch: &str) -> Result<()> {
    ensure!(
        data.starts_with(b"PK\x03\x04") && data.len() <= 512 << 20,
        "Unexpected Sparkle archive"
    );

    let mut app = ZipArchive::new(Cursor::new(data))?;
    ensure!((4..=40000).contains(&app.len()), "Invalid archive size");

    let mut names = HashSet::new();
    let mut root = None;

    for entry in app.file_names() {
        let entry = entry?;
        if entry.starts_with("__MACOSX/") {
            continue;
        }

        let folder = entry.split('/').next().context("Empty entry")?;
        ensure!(
            entry.len() <= 1024
                && entry.contains('/')
                && folder.ends_with(".app")
                && folder.len() > 4
                && !entry.contains(['\\', '\0'])
                && !entry.split('/').any(|part| matches!(part, ".." | "."))
                && root.get_or_insert_with(|| folder.to_owned()) == folder
                && names.insert(entry),
            "Unexpected application structure"
        );
    }

    let prefix = format!("{}/Contents/", root.context("Missing application")?);
    for file in [
        "_CodeSignature/CodeResources",
        "Frameworks/Sparkle.framework/Versions/B/Sparkle",
    ] {
        ensure!(
            names.contains(format!("{prefix}{file}").as_str()),
            "Missing application metadata"
        )
    }

    let plist = read(&mut app, &format!("{prefix}Info.plist"), 256 << 10)?;
    let meta = fields(std::str::from_utf8(&plist)?)?;
    let field = |name: &str| {
        meta.get(name)
            .map(String::as_str)
            .context("Missing property list value")
    };
    let exe = field("CFBundleExecutable")?;

    ensure!(
        !exe.is_empty()
            && exe
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"_. -".contains(&b))
            && !matches!(exe, "." | "..")
            && field("CFBundleIdentifier")? == config.feed()?.bundle_identifier
            && field("CFBundleVersion")? == build
            && field("CFBundleShortVersionString")?
                == version.split('-').next().unwrap_or_default()
            && field("SUPublicEDKey")? == config.key("archive")?.material,
        "Unexpected application identity"
    );

    let binary = read(&mut app, &format!("{prefix}MacOS/{exe}"), 16 << 20)?;
    let cpu: u32 = match arch {
        "x64" => 0x01000007,
        "arm64" => 0x0100000c,
        _ => bail!("Unknown architecture"),
    };

    ensure!(
        binary.starts_with(&0xfeedfacfu32.to_le_bytes())
            && binary.get(4..8) == Some(&cpu.to_le_bytes()),
        "Application architecture mismatch"
    );

    Ok(())
}

pub fn verify(data: &[u8], sig: &[u8], public: &str) -> Result<()> {
    let key = PKey::public_key_from_raw_bytes(&dsse::decode(public, 32)?, Id::ED25519)?;
    ensure!(
        sig.len() == 64 && Verifier::new_without_digest(&key)?.verify_oneshot(sig, data)?,
        "Invalid archive signature"
    );

    Ok(())
}
