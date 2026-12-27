use pkcs11_mock::{HEAD, POLICY};
use std::{
    fs::{self, OpenOptions},
    io::Write,
    os::unix::fs::{OpenOptionsExt, PermissionsExt},
    path::Path,
    process::{Command, Output, Stdio},
};

const EXECUTABLE: &str = env!("CARGO_BIN_EXE_pkcs11");
const ML: &str = "ml-dsa-87";
const RSA: &str = "rsa-4096-pss-sha512";

fn run(case: &str, algorithm: &str, data: &[u8]) -> Output {
    let target = Path::new(EXECUTABLE).parent().unwrap();
    let mut mock = target.join("deps/libpkcs11_mock.so");
    if !mock.is_file() {
        mock = fs::read_dir(target.join("build/pkcs11-mock"))
            .unwrap()
            .flatten()
            .map(|dir| dir.path().join("out/libpkcs11_mock.so"))
            .filter(|path| path.is_file())
            .max_by_key(|path| path.metadata().unwrap().modified().unwrap())
            .unwrap();
    }
    let path = target.join(format!("pin-{}-{case}-{algorithm}", std::process::id()));
    let mut pin = OpenOptions::new()
        .write(true)
        .mode(0o600)
        .create_new(true)
        .open(&path)
        .unwrap();
    pin.write_all(b"test-pin\n").unwrap();
    if case == "unsafe-pin" {
        pin.set_permissions(fs::Permissions::from_mode(0o644))
            .unwrap();
    }
    drop(pin);

    let mut signer = Command::new(EXECUTABLE)
        .env_clear()
        .env("TEST_CASE", case)
        .arg(algorithm)
        .arg(mock)
        .args(["DEMO", "04af"])
        .arg(&path)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    signer.stdin.take().unwrap().write_all(data).unwrap();
    let output = signer.wait_with_output().unwrap();
    fs::remove_file(path).unwrap();
    output
}

#[test]
fn sparkle_archive_and_feed_use_separate_domains() {
    for (case, algorithm, data, size) in [
        (
            "archive",
            "sparkle-ed25519",
            b"PK\x03\x04test".as_slice(),
            64,
        ),
        (
            "feed",
            "sparkle-ml-dsa-87",
            b"<?xml version=\"1.0\"?>".as_slice(),
            4627,
        ),
        (
            "feed",
            "sparkle-rsa-4096",
            b"<?xml version=\"1.0\"?>".as_slice(),
            512,
        ),
    ] {
        let output = run(case, algorithm, data);
        assert!(output.status.success(), "{output:?}");
        assert_eq!(output.stdout, vec![1; size]);
    }
}

#[test]
fn ml_dsa_87_uses_the_original_head_and_empty_context() {
    let output = run("success", ML, HEAD);
    assert!(output.status.success(), "{output:?}");
    assert_eq!(output.stdout, vec![1; 4627]);
}

#[test]
fn rsa_uses_sha512_pss_and_64_byte_salt_on_policy_bytes() {
    let output = run("success", RSA, POLICY);
    assert!(output.status.success(), "{output:?}");
    assert_eq!(output.stdout, vec![1; 512]);
}

#[test]
fn hardware_identity_attributes_and_session_errors_block_output() {
    for case in [
        "duplicate-token",
        "software",
        "duplicate-key",
        "extractable",
        "missing-flag",
        "search-error",
        "short",
        "unsafe-pin",
        "login",
        "logout",
    ] {
        let output = run(case, ML, HEAD);
        assert_eq!(output.status.code(), Some(1), "{case}: {output:?}");
        assert!(output.stdout.is_empty(), "{case}: {output:?}");
        if case == "login" {
            assert!(String::from_utf8_lossy(&output.stderr).contains("PinIncorrect"));
        }
    }
}

#[test]
fn malformed_frame_never_reaches_the_device() {
    let mut frame = HEAD.to_vec();
    frame.push(b' ');
    let output = run("bad-frame", ML, &frame);
    assert_eq!(output.status.code(), Some(1));
    assert!(output.stdout.is_empty());
}
