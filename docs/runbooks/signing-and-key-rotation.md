# Rotate a channel's signing keys

Use the [signer instructions](../../signer/README.md) and [channel setup](automated-publishing.md)
to prepare two independent replacement identities. A channel has one ML-DSA-87 key and one RSA-4096
PSS key. Keep the two offline roots separate. Web and Worker receive the public keys and token
digests.

1. Check the remaining lifetime on the public head and delegation. Complete outstanding builds,
   distribution work and pending signer receipts before changing policy. Leave enough time to
   publish the new release before the current head expires.
2. Back up both ledgers and record the last approved release, epoch and sequence. Prepare two new
   device keys and independent service credentials. Register the public values at a higher epoch.
   Increase the signing policy version as well.
3. Export the project policies. Verify every channel, signing key and expiry on both offline hosts.
   Sign the same file, combine and verify the bundle, then register it with the independently
   recorded root fingerprints. Deploy the exported scope to the corresponding signer processes.
4. Publish a fresh release under the new policy. A head from another policy or epoch cannot be
   renewed using the new configuration. Confirm the public delegation digest and verify the new head
   and index with an already installed client. Retire the old devices and credentials only after
   reconciliation. Keep their ledgers.

Clients verify delegation changes using their installed roots. A change of the roots themselves
requires a separate trusted rollout. Coordinate
[repository and Sparkle keys](distribution-signer.md) with the trust material installed on clients.

If an identity is compromised, stop that identity and affected publications. Preserve device audit
records, ledgers, server receipts and external release status. Reconcile before starting a
replacement. Follow the [incident procedure](withdrawal-and-incident.md).
