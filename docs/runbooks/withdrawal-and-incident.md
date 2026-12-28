# Pausing an update

Open the live release in **Releases** and choose **Pause updates**. Wait for both signers and verify
that the channel head carries the pause operation at a higher sequence. Clients must fetch the new
head to observe the pause. Pausing in-app updates cannot undo completed installations or retract
other published copies.

The worker publishes a signed pause feed for Sparkle and regenerates APT and RPM snapshots without
the affected packages. Check each destination on the release page until withdrawal is complete. The
worker retries pending withdrawals. Verify GitHub and any external mirrors separately. Record the
affected release ID, commit, file digests and channel sequence. Preserve signer ledgers and audit
events. If the signers cannot be trusted, stop publication and follow the
[rotation procedure](signing-and-key-rotation.md).

Fix the underlying issue and publish a new release with a higher version code. Confirm the public
index, download hashes, release notes and repository versions.
