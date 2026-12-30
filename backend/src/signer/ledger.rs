use crate::release::sha;
use anyhow::{Context, Result, bail, ensure};
use rusqlite::{Connection, OpenFlags, OptionalExtension, TransactionBehavior, params};
use std::{
    fs::{self, File, OpenOptions},
    os::unix::fs::{MetadataExt, OpenOptionsExt},
    path::Path,
};
use uuid::Uuid;

const INIT: &str = "
CREATE TABLE identity (
    key_id TEXT PRIMARY KEY,
    scope TEXT NOT NULL
);

CREATE TABLE delegation (
    project TEXT NOT NULL PRIMARY KEY,
    revision INTEGER NOT NULL CHECK (revision > 0),
    digest TEXT NOT NULL
);

CREATE TABLE receipts (
    id TEXT NOT NULL PRIMARY KEY,
    series TEXT NOT NULL,
    sequence INTEGER NOT NULL CHECK (sequence > 0),
    digest TEXT NOT NULL,
    kind TEXT NOT NULL,
    release TEXT NOT NULL,
    commit_sha TEXT NOT NULL,
    authorization TEXT NOT NULL,
    state TEXT NOT NULL CHECK (
        state IN (
            'reserved', 'signing', 'saved', 'submitted', 'acknowledged', 'abandoned'
        )
    ),
    result BLOB,
    activated INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL DEFAULT (unixepoch()),
    updated_at INTEGER NOT NULL,
    UNIQUE (series, sequence),
    CHECK ((result IS NOT NULL) = (state IN ('saved', 'submitted', 'acknowledged')))
);

CREATE INDEX pending ON receipts (state, updated_at);

CREATE INDEX commits ON receipts (series, commit_sha, kind);

PRAGMA user_version = 1;
";

struct ExclusiveFile(File);

impl Drop for ExclusiveFile {
    fn drop(&mut self) {
        // A concurrently forked child can retain the open file description until exec.
        let _ = self.0.unlock();
    }
}

pub struct Ledger {
    db: Connection,
    _guard: ExclusiveFile,
}

#[derive(Debug)]
pub struct Entry<'a> {
    pub id: Uuid,
    pub series: &'a str,
    pub sequence: i64,
    pub kind: &'a str,
    pub release: Uuid,
    pub commit: &'a str,
    pub authorization: &'a str,
    pub digest: &'a str,
    pub scheduled: bool,
}

#[derive(Debug)]
pub struct Pending {
    pub id: Uuid,
    pub digest: String,
    pub state: String,
    pub result: Option<Vec<u8>>,
}

fn file(path: &Path, create: bool) -> Result<ExclusiveFile> {
    ensure!(path.is_absolute(), "Use an absolute ledger path");

    let directory = fs::symlink_metadata(path.parent().context("Expected a private directory")?)?;
    ensure!(
        directory.is_dir()
            && directory.mode() & 0o077 == 0
            && directory.uid() == rustix::process::geteuid().as_raw(),
        "Expected a private ledger directory owned by the signer"
    );

    let handle = OpenOptions::new()
        .read(true)
        .write(true)
        .create_new(create)
        .mode(0o600)
        .custom_flags((rustix::fs::OFlags::NOFOLLOW | rustix::fs::OFlags::NONBLOCK).bits() as i32)
        .open(path)?;
    let meta = handle.metadata()?;

    ensure!(
        meta.is_file()
            && meta.uid() == directory.uid()
            && meta.mode() & 0o077 == 0
            && meta.nlink() == 1,
        "Invalid ledger permissions"
    );

    handle
        .try_lock()
        .context("This identity already has a running signer")?;

    Ok(ExclusiveFile(handle))
}

impl Ledger {
    pub fn open(path: &Path, key: &str, scope: &str, create: bool) -> Result<Self> {
        let guard = file(path, create)?;
        let mut db = Connection::open_with_flags(
            path,
            OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_NO_MUTEX,
        )?;

        db.execute_batch(
            "PRAGMA trusted_schema = OFF;
             PRAGMA synchronous = FULL;
             PRAGMA foreign_keys = ON;
             PRAGMA temp_store = MEMORY;",
        )?;

        if create {
            let tx = db.transaction()?;
            tx.execute_batch(INIT)?;
            tx.execute("INSERT INTO identity VALUES (?1, ?2)", params![key, scope])?;
            tx.commit()?;
        }

        ensure!(
            db.query_row("PRAGMA integrity_check", [], |r| r.get::<_, String>(0))? == "ok"
                && db.query_row("PRAGMA user_version", [], |r| r.get::<_, i32>(0))? == 1,
            "Invalid ledger"
        );

        ensure!(
            db.query_row(
                "SELECT count(*) FROM identity WHERE key_id = ?1 AND scope = ?2",
                params![key, scope],
                |r| r.get::<_, i32>(0)
            )? == 1,
            "Wrong signing identity"
        );

        Ok(Self { _guard: guard, db })
    }

    pub fn delegation(&self, project: Uuid, revision: i32, digest: &str) -> Result<()> {
        let n = self.db.execute(
            "INSERT INTO delegation
             VALUES (?1, ?2, ?3)
             ON CONFLICT (project) DO UPDATE
             SET revision = excluded.revision, digest = excluded.digest
             WHERE excluded.revision > delegation.revision
               OR (
                   excluded.revision = delegation.revision
                     AND excluded.digest = delegation.digest
               )",
            params![project.to_string(), revision, digest],
        )?;
        ensure!(n == 1, "Delegation rollback or conflicting revision");

        Ok(())
    }

    pub fn last_commit(&self, series: &str) -> Result<Option<String>> {
        Ok(self
            .db
            .query_row(
                "SELECT commit_sha FROM receipts
                 WHERE series = ?1 AND kind = 'publish' AND activated = 1
                 ORDER BY sequence DESC LIMIT 1",
                [series],
                |r| r.get(0),
            )
            .optional()?)
    }

    pub fn prepared(&self, series: &str, release: Uuid, digest: &str, bytes: &[u8]) -> Result<()> {
        let known: bool = self.db.query_row(
            "SELECT EXISTS (
                 SELECT 1 FROM receipts
                 WHERE series = ?1
                   AND release = ?2
                   AND kind = 'prepare'
                   AND digest = ?3
                   AND result = ?4
                   AND state = 'acknowledged'
             )",
            params![series, release.to_string(), digest, bytes],
            |r| r.get(0),
        )?;
        ensure!(known, "Preparation was not acknowledged by this signer");

        Ok(())
    }

    pub fn check_interval(&self, series: &str, release: Uuid, threshold: i64) -> Result<()> {
        let too_soon: bool = self.db.query_row(
            "SELECT EXISTS (
                 SELECT 1 FROM receipts
                 WHERE series = ?1
                   AND release <> ?2
                   AND kind = 'publish'
                   AND state <> 'abandoned'
                   AND created_at > ?3
             )",
            params![series, release.to_string(), threshold],
            |r| r.get(0),
        )?;
        ensure!(!too_soon, "Scheduled releases are too close together");

        Ok(())
    }

    pub fn observe(
        &mut self,
        series: &str,
        seq: i64,
        digest: &str,
        signature: &[u8],
    ) -> Result<()> {
        let n = self.db.execute(
            "UPDATE receipts SET activated = 1, state = 'acknowledged', updated_at = unixepoch()
             WHERE series = ?1
               AND sequence = ?2
               AND digest = ?3
               AND result = ?4
               AND kind <> 'prepare'
               AND NOT EXISTS (
                   SELECT 1 FROM receipts WHERE series = ?1 AND activated = 1 AND sequence > ?2
               )",
            params![series, seq, digest, signature],
        )?;
        ensure!(
            n == 1,
            "Current release conflicts with local activation history"
        );

        Ok(())
    }

    pub fn reserve(&mut self, e: &Entry<'_>) -> Result<Option<Vec<u8>>> {
        let tx = self
            .db
            .transaction_with_behavior(TransactionBehavior::Immediate)?;

        let id = e.id.to_string();
        if let Some((state, bytes)) = tx
            .query_row(
                "SELECT state, result FROM receipts
                 WHERE id = ?1
                   AND series = ?2
                   AND sequence = ?3
                   AND digest = ?4
                   AND kind = ?5
                   AND release = ?6
                   AND authorization = ?7
                   AND commit_sha = ?8",
                params![
                    id,
                    e.series,
                    e.sequence,
                    e.digest,
                    e.kind,
                    e.release.to_string(),
                    e.authorization,
                    e.commit
                ],
                |r| Ok((r.get::<_, String>(0)?, r.get::<_, Option<Vec<u8>>>(1)?)),
            )
            .optional()?
        {
            ensure!(
                !matches!(state.as_str(), "signing" | "abandoned"),
                "Unknown device outcome or abandoned sequence"
            );

            return Ok(bytes);
        }

        let blocked: bool = tx.query_row(
            "SELECT EXISTS (
                 SELECT 1 FROM receipts
                 WHERE state = 'signing'
                   OR (
                       series = ?1
                         AND (sequence >= ?2 OR state IN ('reserved', 'saved', 'submitted'))
                   )
             )",
            params![e.series, e.sequence],
            |r| r.get(0),
        )?;
        ensure!(
            !blocked,
            "Sequence already consumed or a prior receipt needs reconciliation"
        );

        if matches!(e.kind, "prepare" | "publish") {
            let duplicate: bool = tx.query_row(
                "SELECT EXISTS (
                     SELECT 1 FROM receipts
                     WHERE series = ?1
                       AND release = ?2
                       AND kind = 'publish'
                       AND state <> 'abandoned'
                 )",
                params![e.series, e.release.to_string()],
                |r| r.get(0),
            )?;
            ensure!(!duplicate, "Release already signed");
        }

        if e.scheduled && matches!(e.kind, "prepare" | "publish") {
            let repeated: bool = tx.query_row(
                "SELECT EXISTS (
                     SELECT 1 FROM receipts
                     WHERE series = ?1
                       AND commit_sha = ?2
                       AND release <> ?3
                       AND state <> 'abandoned'
                       AND kind = 'publish'
                 )",
                params![e.series, e.commit, e.release.to_string()],
                |r| r.get(0),
            )?;
            ensure!(!repeated, "Scheduled commit already signed");
        }

        tx.execute(
            "INSERT INTO receipts (
                 id, series, sequence, digest, kind, release, commit_sha,
                 authorization, state, updated_at
             )
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 'reserved', unixepoch())",
            params![
                id,
                e.series,
                e.sequence,
                e.digest,
                e.kind,
                e.release.to_string(),
                e.commit,
                e.authorization
            ],
        )?;

        tx.commit()?;
        Ok(None)
    }

    pub fn begin(&self, id: Uuid) -> Result<()> {
        let n = self.db.execute(
            "UPDATE receipts SET state = 'signing', updated_at = unixepoch()
             WHERE id = ?1 AND state = 'reserved'",
            [id.to_string()],
        )?;
        ensure!(n == 1, "Not a signable reservation");

        Ok(())
    }

    pub fn store(&self, id: Uuid, digest: &str, bytes: &[u8]) -> Result<()> {
        ensure!(!bytes.is_empty(), "Empty signature result");

        let n = self.db.execute(
            "UPDATE receipts SET state = 'saved', result = ?3, updated_at = unixepoch()
             WHERE id = ?1 AND state = 'signing' AND digest = ?2",
            params![id.to_string(), digest, bytes],
        )?;
        ensure!(n == 1, "Unexpected device receipt");

        Ok(())
    }

    pub fn submit(&self, id: Uuid) -> Result<()> {
        let n = self.db.execute(
            "UPDATE receipts
             SET
                 state = CASE WHEN state = 'acknowledged' THEN state ELSE 'submitted' END,
                 updated_at = unixepoch()
             WHERE id = ?1 AND state IN ('saved', 'submitted', 'acknowledged')",
            [id.to_string()],
        )?;
        ensure!(n == 1, "No stored result to send");

        Ok(())
    }

    pub fn acknowledge(&self, id: Uuid, hash: &str) -> Result<()> {
        let row = self.db.query_row(
            "SELECT result FROM receipts WHERE id = ?1 AND state IN ('submitted', 'acknowledged')",
            [id.to_string()],
            |r| r.get::<_, Vec<u8>>(0),
        )?;
        ensure!(
            sha(row) == hash,
            "Receipt digest does not match the stored result"
        );

        self.db.execute(
            "UPDATE receipts SET state = 'acknowledged', updated_at = unixepoch() WHERE id = ?1",
            [id.to_string()],
        )?;

        Ok(())
    }

    pub fn abandon(&self, id: Uuid, digest: &str) -> Result<()> {
        let n = self.db.execute(
            "UPDATE receipts SET state = 'abandoned', updated_at = unixepoch()
             WHERE id = ?1
               AND digest = ?2
               AND state IN ('reserved', 'signing')
               AND result IS NULL",
            params![id.to_string(), digest],
        )?;
        if n != 1 {
            bail!("Check the reservation and digest. Stored results cannot be discarded")
        }

        Ok(())
    }

    pub fn pending(&self) -> Result<Vec<Pending>> {
        let mut q = self.db.prepare(
            "SELECT id, digest, state, result FROM receipts
             WHERE state NOT IN ('acknowledged', 'abandoned')
             ORDER BY updated_at LIMIT 128",
        )?;

        let rows = q.query_map([], |r| {
            Ok((r.get::<_, String>(0)?, r.get(1)?, r.get(2)?, r.get(3)?))
        })?;

        rows.map(|row| {
            let (id, digest, state, result) = row?;

            Ok(Pending {
                id: id.parse()?,
                digest,
                state,
                result,
            })
        })
        .collect()
    }

    pub fn backup(&self, path: &Path) -> Result<()> {
        let target = file(path, true)?;
        let mut db = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_WRITE)?;

        rusqlite::backup::Backup::new(&self.db, &mut db)?.run_to_completion(
            128,
            std::time::Duration::from_millis(20),
            None,
        )?;

        drop(db);
        target.0.sync_all()?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn crash_before_after_hardware_and_acknowledgement() {
        let dir = tempfile::tempdir().unwrap();
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(dir.path(), fs::Permissions::from_mode(0o700)).unwrap();
        let path = dir.path().join("ledger");
        let open = || Ledger::open(&path, "signer", "stable", false).unwrap();
        let mut ledger = Ledger::open(&path, "signer", "stable", true).unwrap();
        assert!(Ledger::open(&path, "signer", "stable", false).is_err());

        let mut e = Entry {
            id: Uuid::new_v4(),
            series: "1",
            sequence: 1,
            kind: "publish",
            release: Uuid::new_v4(),
            commit: "commit",
            authorization: "auth",
            digest: "abc",
            scheduled: true,
        };

        assert!(ledger.reserve(&e).unwrap().is_none());

        let inherited = ledger._guard.0.try_clone().unwrap();
        drop(ledger);
        let mut ledger = open();
        drop(inherited);
        assert!(Ledger::open(&path, "signer", "stable", false).is_err());

        ledger.reserve(&e).unwrap();
        ledger.begin(e.id).unwrap();
        drop(ledger);

        let mut ledger = open();
        assert!(ledger.reserve(&e).is_err());
        assert!(ledger.abandon(e.id, "different").is_err());

        ledger.abandon(e.id, e.digest).unwrap();
        e.id = Uuid::new_v4();
        assert!(ledger.reserve(&e).is_err());

        e.sequence = 2;
        ledger.reserve(&e).unwrap();
        ledger.begin(e.id).unwrap();
        ledger.store(e.id, e.digest, b"receipt").unwrap();
        drop(ledger);

        let mut ledger = open();
        assert_eq!(ledger.reserve(&e).unwrap().unwrap(), b"receipt");
        ledger.submit(e.id).unwrap();
        drop(ledger);

        let ledger = open();
        assert_eq!(ledger.pending().unwrap()[0].state, "submitted");
        assert!(ledger.acknowledge(e.id, "other").is_err());

        ledger.acknowledge(e.id, &sha("receipt")).unwrap();
        let backup = dir.path().join("backup");
        let project = Uuid::new_v4();
        ledger.delegation(project, 7, &sha("policy")).unwrap();
        ledger.backup(&backup).unwrap();

        let mut restored = Ledger::open(&backup, "signer", "stable", false).unwrap();
        assert!(restored.delegation(project, 7, &sha("changed")).is_err());
        assert!(restored.delegation(project, 6, &sha("prior")).is_err());

        restored.delegation(project, 7, &sha("policy")).unwrap();
        restored.delegation(project, 8, &sha("new")).unwrap();
        restored.observe("1", 2, "abc", b"receipt").unwrap();

        let now = chrono::Utc::now().timestamp();
        assert!(
            restored
                .check_interval("1", Uuid::new_v4(), now - 3600)
                .is_err()
        );

        restored
            .check_interval("1", Uuid::new_v4(), now + 3600)
            .unwrap();

        assert!(
            restored
                .prepared("1", e.release, "abc", b"receipt")
                .is_err()
        );

        e.sequence = 3;
        e.id = Uuid::new_v4();
        e.release = Uuid::new_v4();
        assert!(restored.reserve(&e).is_err());
        assert!(restored.observe("1", 1, "abc", b"receipt").is_err());
    }
}
