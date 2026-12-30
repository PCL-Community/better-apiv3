# Mirror synchronization

In **Mirrors**, compare the enabled state, required flag, generation, last verification and task
history with the affected release. A required mirror must expose the approved bytes before the
worker includes it in a signed update. A verified optional mirror can be included when available.

## Check the destination

- The public prefix is an HTTPS URL. The object path follows the pattern
  `objects/{project UUID}/{object UUID}/{SHA-256}` under that prefix. Test from the Worker network.
  Verify DNS, the certificate, content length and SHA-256. Avoid redirects, transformations, sign-in
  pages and private addresses. A successful root URL probe only tests connectivity.
- For an HTTP pull mirror, configure the origin to serve the immutable object paths. Verify that the
  mirror already has the requested object or can pull it. The worker reads the public bytes.
- FTPS uses explicit TLS on port 21 by default. Verify the certificate, passive data connection and
  write, read, rename and directory creation permissions for the configured path.
- SFTP defaults to port 22. Confirm the server key with the operator. Supply the Base64-encoded
  32-byte SHA-256 host key digest. A change of host key requires independent verification.
- Enter the username and password in their own fields. For an unchanged endpoint, protocol and host
  key, leave both blank to reuse the stored credential. Supply a fresh pair for a changed endpoint.
  Web and Worker must use the same `APIV3_MIRROR_KEY`. Keep credentials out of URLs and logs.

## Recover a transfer

1. Check the worker heartbeat and queue age. Inspect the job's error code and attempts. The
   `MirrorSyncFailureSpike` alert reports repeated failed transfers. If the task is still running,
   check storage latency, available temporary space and `worker.mirror_timeout_seconds`.
2. A push transfer reads back its temporary object, rechecks the assignment, then renames it. The
   Worker verifies the full result via the public HTTPS path. Check that the remote directory and
   public prefix map to the same files. A stale cache or filesystem path mismatch can leave a
   successful transfer unavailable to clients.
3. Correct the destination and request synchronization in **Mirrors**. Workers recheck completed
   objects according to `worker.mirror_recheck_hours`. A changed generation invalidates stale work.
   Verify any required prefix is present in the signing scope before retrying the release.
4. A published index is immutable. Repair its existing URL or publish a new signed release to change
   the URLs that clients receive. For a withdrawal use the
   [pause procedure](withdrawal-and-incident.md).
