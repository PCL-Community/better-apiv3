# Backup and recovery

A usable restore must include the latest publication state a client could have observed. Keep the
database, referenced bytes, independent signer ledgers and a trusted checkpoint for that state.
Record the image digest, configuration, GitHub App identities and secret versions, including the
mirror encryption key. Keep keys in the deployment secret store. Test recovery away from production.

## Make a portable backup

1. Stop accepting changes, including uploads and signing callbacks. Finish or reconcile pending
   publications, follow-ups, external effects and mirror transfers. Stop Worker, Web and active
   signing processes. The CLI refuses an unsettled database such as one with a running job, an
   incomplete plan, an uncertain GitHub operation or reserved storage.
2. Back up each [signer ledger](../../signer/README.md#stop-back-up-and-recover) on its host. Record
   device identity, last sequence, delegation revision and outstanding receipts separately.
3. Use the migration role, PostgreSQL 18 client tools and an absolute path to a **new** directory.
   The parent must be writable by the CLI. Use a dedicated `public` schema. In Compose, replace
   `apiv3ctl` below with `apiv3_compose run --rm ctl` from the [deployment guide](deployment.md).

```sh
apiv3ctl reconcile
apiv3ctl checkpoint
apiv3ctl backup /var/backups/apiv3/release-2026-12-30
```

The command exports a consistent PostgreSQL snapshot to `database.dump` and copies every ready
object under `objects/`. It writes `manifest.json` and prints two SHA-256 values. Record the
manifest digest and the publication checkpoint in a separate trusted inventory. Confirm the
checkpoint matches the one obtained before the backup. Store an encrypted copy of the entire
directory off host. A named volume on the same machine is only a staging location.

The database archive excludes active sessions, sudo grants, OAuth transactions, temporary enrollment
codes, confirmation challenges and pending release proposals. Enrolled passkeys and the requirement
to finish registration remain. Users must sign in again and verify their next sensitive action.
Reissue any needed setup code.

## Restore to an isolated environment

1. Provision an empty database and a fresh object prefix with the matching image. Use the database
   roles from [deployment](deployment.md). Grant schema creation to the migration role. Run the
   restore **before** `migrate`. Keep all writers and external integrations stopped. For a backup
   made before migration 014, restore and verify it with the image that created it, then follow the
   [upgrade procedure](deployment.md#upgrading-an-existing-installation-to-sudo-mode).
2. Select the trusted manifest digest for this backup and the independently recorded latest
   checkpoint. If their publication states differ, recover the intervening facts before serving
   clients. Never take both values from an unverified backup directory.
3. With the archive available to the CLI use the following commands.

```sh
apiv3ctl restore /var/backups/apiv3/release-2026-12-30 "$MANIFEST_SHA256" "$CHECKPOINT"
apiv3ctl checkpoint
apiv3ctl reconcile
apiv3ctl gc
```

The CLI verifies the archive and object lengths and digests, restores the database in a single
transaction and checks the published state. It creates absent objects and verifies existing bytes
without replacing a conflicting object. A recovery marker blocks startup and migrations until
verification completes. For an interruption, correct the underlying storage or database problem and
repeat the same command with the same backup. Do not delete the marker by hand. A fresh restore into
a populated database is rejected.

4. Reapply [database grants](../../infra/postgres/prod-roles.sql). Compare the checkpoint with the
   trusted value again. Verify delegation fingerprints, active channel sequences and signed bytes
   against independent records, every signer ledger, current repository snapshots, Sparkle feeds,
   build counters, GitHub releases and follow-up runs. Inspect outstanding external effects before
   allowing a worker to dispatch anything.
5. Start Web on an isolated origin. Check `/v3/ready?scope=deployment` and use a client with a
   previously cached head to check for rollback. Test a cold verification as well. Verify package
   and archive downloads and [head expiry](manifest-renewal.md). Reconnect signers and Worker only
   after external state agrees, then reopen access.

## PostgreSQL point-in-time recovery

For a shorter recovery window, arrange physical base backups, continuous WAL archiving and matching
object versions in addition to the portable backup. Retain object versions and deletion markers for
at least the database recovery window. Restore PostgreSQL and the object store to the same point in
an isolated stack. Bring forward any publication, signing or external effect accepted after that
point. Verify the current checkpoint and objects before serving clients. A physical restore may
contain valid sessions, sudo grants, challenges and codes. Invalidate temporary access before
allowing sign-in. Deleting sessions also removes their sudo grants through the foreign key.

PostgreSQL owns the job queue, release state and object references. A new Redis instance can start
with empty counters. Use a separate namespace for the recovery drill.
