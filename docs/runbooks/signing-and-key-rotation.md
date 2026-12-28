# Signing and rotation

Use the [channel setup procedure](automated-publishing.md) and
[signer instructions](../../signer/README.md). Each channel has an independent ML-DSA-87 key and
RSA-4096 key. Only public SPKI values and API token digests are entered in project settings. Keep
signing devices, offline root devices and GitHub App installations separate.

For rotation, prepare new device keys, advance the key epoch, export the public policies and
authorize the next revision with both offline roots. Register the signed bundle and compare the two
root fingerprints against the offline record. Keep the current generation available for pause and
renewal until the replacement release takes effect. Verify the new delegation on both signer hosts,
preserve their ledgers and publish a fresh release. Check that the new head, delegation digest and
installed versions agree before retiring the old credentials. Clients verify new delegations with
their installed roots. Replacing the roots themselves requires a separate trusted rollout.

If a device is compromised, stop affected signers and disable new releases, revoke its service
credentials and follow the [incident procedure](withdrawal-and-incident.md). Software repository and
Sparkle signing use [separate credentials](distribution-signer.md).
