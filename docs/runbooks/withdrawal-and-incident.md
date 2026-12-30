# Pause an update

A maintainer opens the current release in **Releases** and chooses **Pause updates**. Use an enabled
channel with its current signing policy and a valid head. Record the release ID, source commit,
package digests, sequence and any public GitHub release. Suspend scheduled builds if a new commit
must not go live during the incident.

Check the maintenance plan on the release page. Worker coordinates the required signatures, a signed
pause feed for Sparkle and repository snapshots excluding the withdrawn package where configured.
Until the activation transaction commits, the previous material remains active. Verify the higher
sequence and pause operation with a client, check the Appcast and refresh both repository clients.
Already downloaded files and completed upgrades remain on user machines.

Check GitHub, external mirrors and their caches separately. Removing an external file does not
replace the signed pause. If an identity cannot be trusted, stop the affected signing services,
preserve ledgers and audit records and follow [key rotation](signing-and-key-rotation.md). If the
head is already expired, follow [renewal](manifest-renewal.md).

To resume, publish a corrected version with a higher version code and verify the signed index,
downloads, release notes and repository versions. Restore the schedule once automatic publication is
appropriate again.
