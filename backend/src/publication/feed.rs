use super::{
    pgp,
    targets::Stamp,
    trust::{Authority, FeedKey},
    wire::Index,
};
use crate::{
    dsse::{self, Algorithm},
    release::model::Approval,
};
use anyhow::{Context, Result, ensure};
use chrono::SecondsFormat;
use quick_xml::escape::escape;
use std::fmt::Write;
use tokio::{fs, process::Command};

const DOMAIN: &str = "apiv3-sparkle-v1";

pub fn xml(
    a: &Approval,
    index: &Index,
    policy: &Authority,
    base: &str,
    stamp: &Stamp,
) -> Result<Vec<u8>> {
    let keys = policy
        .sparkle_keys
        .as_ref()
        .context("Missing delegated Sparkle keys")?;
    let settings = a.snapshot.delivery.feed()?;

    let mut s = String::from(
        "<?xml version=\"1.0\" encoding=\"utf-8\"?>\n\
         <rss version=\"2.0\" \
              xmlns:sparkle=\"http://www.andymatuschak.org/xml-namespaces/sparkle\" \
              xmlns:apiv3=\"https://better-apiv3.invalid/ns/sparkle\">\
         \n  <channel>\n",
    );

    let link = settings.link.clone().unwrap_or_else(|| {
        format!(
            "{base}/v3/{}/{}/sparkle/{}/appcast.xml?arch={}&package_format=macos-app",
            a.organization, a.project, a.channel, stamp.arch
        )
    });

    for (label, data) in [
        ("title", &settings.title),
        ("link", &link),
        ("description", &settings.description),
        ("language", &settings.language),
    ] {
        writeln!(s, "    <{label}>{}</{label}>", escape(data))?;
    }

    let number = a.mac_build_number.context("Missing Sparkle build number")?;
    let kind = if stamp.action == "pause" {
        "pause"
    } else {
        "release"
    };

    writeln!(
        s,
        "    <apiv3:publication kind=\"{kind}\" arch=\"{}\" \
                 bundleIdentifier=\"{}\" deploymentId=\"{}\" \
                 deploymentSequence=\"{number}\" publicationSequence=\"{}\" \
                 publishedAt=\"{}\" expiresAt=\"{}\" />",
        escape(&stamp.arch),
        escape(&settings.bundle_identifier),
        a.id,
        stamp.revision,
        stamp.issued_at.to_rfc3339_opts(SecondsFormat::Millis, true),
        stamp
            .expires_at
            .to_rfc3339_opts(SecondsFormat::Millis, true)
    )?;

    writeln!(
        s,
        "    <apiv3:signaturePolicy scope=\"sparkle_feed\" domain=\"{DOMAIN}\">"
    )?;

    for k in keys {
        writeln!(
            s,
            "      <apiv3:requiredKey scheme=\"{}\" keyId=\"{}\" />",
            escape(&k.scheme),
            escape(&k.key_id)
        )?
    }

    s.push_str("    </apiv3:signaturePolicy>\n");
    if kind == "release" {
        let target = index
            .targets
            .iter()
            .find(|t| t.platform == "macos" && t.arch == stamp.arch)
            .context("Missing macOS build")?;

        let archive = index
            .files
            .iter()
            .find(|v| v.name == target.name && v.sparkle)
            .context("Missing archive")?;

        let signature = archive
            .sparkle_signature
            .as_ref()
            .context("Missing Sparkle signature")?;

        ensure!(
            archive.sparkle_version.as_ref() == Some(&number.to_string())
                && archive.arch.as_ref() == Some(&stamp.arch)
                && archive.sha256 == target.sha256
                && archive.bytes == target.bytes
                && dsse::decode(signature, 64)?.len() == 64,
            "Sparkle archive mismatch"
        );

        let v = escape(&a.version);
        writeln!(
            s,
            "    <item>\
             \n      <title>{v}</title>\
             \n      <pubDate>{}</pubDate>\
             \n      <sparkle:version>{number}</sparkle:version>\
             \n      <sparkle:shortVersionString>{v}</sparkle:shortVersionString>",
            stamp.issued_at.to_rfc2822()
        )?;

        for (field, value) in [
            ("minimumSystemVersion", &settings.minimum_system_version),
            ("maximumSystemVersion", &settings.maximum_system_version),
        ] {
            if let Some(x) = value {
                writeln!(s, "      <sparkle:{field}>{}</sparkle:{field}>", escape(x))?;
            }
        }

        if stamp.arch == "arm64" {
            s.push_str("      <sparkle:hardwareRequirements>arm64</sparkle:hardwareRequirements>\n")
        }

        if settings.critical_update {
            s.push_str("      <sparkle:criticalUpdate />\n")
        }

        if let Some(seconds) = settings.rollout_seconds {
            writeln!(
                s,
                "      <sparkle:phasedRolloutInterval>{seconds}</sparkle:phasedRolloutInterval>"
            )?
        }

        if settings.inline_notes {
            let body = crate::distribution::notes::release_body(&a.changes);
            writeln!(s, "      <description>{}</description>", escape(body))?;
        } else {
            for (locale, content) in &a.translations {
                if content.trim().is_empty() {
                    continue;
                }

                let path = format!(
                    "{base}/v3/{}/{}/sparkle/notes/{}/{}.html",
                    a.organization, a.project, a.id, locale
                );

                writeln!(
                    s,
                    "      <sparkle:releaseNotesLink xml:lang=\"{}\">{}</sparkle:releaseNotesLink>",
                    escape(locale),
                    escape(&path)
                )?;
            }
        }

        let team = settings
            .apple_team_id
            .as_ref()
            .map(|id| format!(" apiv3:appleTeamId=\"{}\"", escape(id)))
            .unwrap_or_default();

        writeln!(
            s,
            "      <enclosure url=\"{}\" length=\"{}\" type=\"application/octet-stream\" \
                    sparkle:installationType=\"application\" apiv3:sha256=\"{}\" \
                    sparkle:edSignature=\"{}\"{team} />",
            escape(&target.url),
            target.bytes,
            target.sha256,
            escape(signature)
        )?;

        if settings.mirrors && !target.mirrors.is_empty() {
            s.push_str("      <apiv3:mirrors>\n");
            for url in &target.mirrors {
                writeln!(
                    s,
                    "        <apiv3:mirror url=\"{}\" sha256=\"{}\" />",
                    escape(url),
                    target.sha256
                )?
            }

            s.push_str("      </apiv3:mirrors>\n");
        }

        s.push_str("    </item>\n");
    }

    s.push_str("  </channel>\n</rss>\n");
    ensure!(
        s.len() <= 2 << 20
            && s.chars().all(|c| matches!(c, '\t' | '\n' | '\r')
                || c >= ' ' && !matches!(c, '\u{ffff}' | '\u{fffe}')),
        "Feed is too large or has invalid XML characters"
    );

    Ok(s.into_bytes())
}

pub async fn verify(key: &FeedKey, xml: &[u8], signature: &[u8]) -> Result<()> {
    let key = key.signing_key()?;
    let public = key.read()?;
    ensure!(
        signature.len() == key.algorithm.size()
            && xml.starts_with(b"<?xml ")
            && xml.len() <= 2 << 20,
        "Unexpected Sparkle signature"
    );

    if key.algorithm == Algorithm::Rsa4096 {
        return key.verify(&[DOMAIN.as_bytes(), &[0u8], xml].concat(), signature);
    }

    let tmp = pgp::home()?;
    let dir = tmp.path();
    fs::write(dir.join("public.der"), public.public_key_to_der()?).await?;
    fs::write(dir.join("feed.xml"), xml).await?;
    fs::write(dir.join("sig"), signature).await?;

    pgp::run(Command::new("openssl").current_dir(dir).args([
        "pkeyutl",
        "-verify",
        "-rawin",
        "-pkeyopt",
        "context-string:apiv3-sparkle-v1",
        "-pubin",
        "-keyform",
        "DER",
        "-inkey",
        "public.der",
        "-sigfile",
        "sig",
        "-in",
        "feed.xml",
    ]))
    .await?;

    Ok(())
}

#[cfg(test)]
pub async fn mock(
    key: &openssl::pkey::PKeyRef<openssl::pkey::Private>,
    data: &[u8],
) -> Result<Vec<u8>> {
    if key.is_a(openssl::pkey::KeyType::RSA) {
        return Ok(dsse::sign(key, &[DOMAIN.as_bytes(), &[0u8], data].concat()));
    }

    let tmp = pgp::home()?;
    let dir = tmp.path();
    fs::write(dir.join("test.pem"), key.private_key_to_pem_pkcs8()?).await?;
    fs::write(dir.join("feed.xml"), data).await?;

    Ok(pgp::run(Command::new("openssl").current_dir(dir).args([
        "pkeyutl",
        "-sign",
        "-rawin",
        "-pkeyopt",
        "context-string:apiv3-sparkle-v1",
        "-inkey",
        "test.pem",
        "-in",
        "feed.xml",
    ]))
    .await?
    .stdout)
}
