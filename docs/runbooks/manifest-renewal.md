# Channel renewal

The worker polls each enabled channel before its signed head expires. The configured renewal window
must match the independent signers. The worker reserves the next sequence, keeps the existing
release ID, commit, index and approval, and requests both signatures. The public endpoint keeps
serving the previous head until both signatures have been verified. A paused channel stays paused
through renewal.

The worker measures the expiry of the signed head clients can fetch. Prometheus raises
`ChannelHeadExpiringSoon` after half of the channel's renewal window has elapsed and
`ChannelHeadExpiringCritical` when a quarter or less remains. With a 12-hour renewal window, these
thresholds are 6 and 3 hours before expiry.

Inspect the channel and its release details for pending signatures and errors. Check the worker,
both signing processes, their clocks, their delegation expiry and the configured key generation and
policy version. Retain both signing ledgers. A signer can renew only its last acknowledged release
while the previous head is valid. Publish a fresh release if that head has expired.

Repository metadata and Sparkle feeds use the independent maintenance task described in the
[distribution signing runbook](distribution-signer.md). In the
[application YAML](../../config.example.yaml), `distribution.manifestExpiry` defaults to `30d` and
accepts whole days. Sparkle uses this lifetime. RPM uses the longer of this lifetime and the
repository's `aptValidUntilDays`. APT uses the repository setting directly. Configure channel head
lifetimes and renewal windows in the channel settings.
