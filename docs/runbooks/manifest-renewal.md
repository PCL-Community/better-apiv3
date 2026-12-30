# Channel renewal

Worker checks due maintenance on enabled channels. Renewal keeps the approved release, source commit
and immutable index. It signs a new sequence with the delegated keys. A paused channel renews its
pause. The previous signed material stays public until the new set has passed verification and the
activation transaction commits.

Configure the signed lifetime and renewal lead time in channel settings. The lifetime is 2–168
hours. Choose a positive lead time shorter than the lifetime. Keep the signers' approved scopes
consistent with the channel. Sparkle uses the channel lifetime. APT and RPM have their own validity
periods. For each destination, renewal is due before expiry by the smaller of half its validity and
the channel's lead time. Worker schedules the earliest applicable renewal.

## Check an alert

- `ChannelHeadExpiringSoon` indicates half the observed renewal window has passed.
  `ChannelHeadExpiringCritical` indicates at most one quarter remains. For a 12-hour window these
  thresholds are six and three hours before expiry.
- Check the last worker heartbeat, job age, the release detail page, signer processes, clocks,
  device access and credential files. Look for a waiting
  [distribution signer](distribution-signer.md) as well as the two channel signers.
- Confirm that the source, scope, current delegation, key epoch, policy version and both ledgers
  agree. Reusing an existing approval is only possible while the current head is valid and its
  policy remains applicable. Follow the [rotation procedure](signing-and-key-rotation.md) for
  changed keys.
- After recovery, verify the public head's sequence, expiry, release ID and index digest. Check the
  repository metadata and Appcast for each configured architecture.

An expired head cannot be renewed. Publish a fresh version after restoring the affected signing
service. Keep the original ledgers and sequence history.
