# macOS application

`Agentik.app` is a native AppKit host for the bundled Go daemon. Opening the
app starts it; Stop/Start controls the child process; closing the window or
quitting sends SIGTERM and waits for the daemon to exit. Nothing is installed
as a login item or background service. State remains in the daemon's existing
Application Support directory.

The host uses pipes, not a shell or a localhost server. It displays the daemon's
output, renders its pairing invitation as a native QR image, and sends explicit
user commands to stdin. It never approves a phone automatically. Do not run
the standalone daemon simultaneously: the most recent relay registration wins.

Build on macOS with Xcode command line tools:

```sh
bash desktop/macos/package.sh /path/to/agentik-darwin-arm64 arm64 sha-example dist
```

Use `amd64` and an Intel daemon binary for the Intel archive. The app requires
macOS 13+. The ZIP preserves executable permissions and contains `Agentik.app`.
The executable names `Agentik` and `agentik-daemon` must stay distinct even on
case-insensitive filesystems.

Packages are ad-hoc signed for code integrity, not Developer ID signed or
notarized. Gatekeeper can require first-run approval in Privacy & Security.
A Developer ID certificate and notarization are required before advertising a
warning-free first launch from a browser download.

Manual release check: extract the archive, open the app in Finder, verify the
daemon output, choose **New QR code** and verify its image, test Stop and Start,
close the window, and verify both processes
exit. Test on a clean Mac with quarantine intact before claiming Gatekeeper
compatibility. Never clear quarantine as part of packaging or installation.

The history panel displays the full database path and occupied disk space,
including SQLite WAL and shared-memory sidecars, refreshed every five seconds.
History deletion and database recreation require confirmation and refuse to run
while an agent response is active. Recreation clears transcripts and runs SQLite
VACUUM in the daemon's background job, preserving paired devices while removing chats and saved folder entries. Files on disk are not deleted.
It does not stop the daemon or require pairing again. Closing the window still
stops the app. These operations only affect Agentik history, not CLI-owned history.


The computer name defaults to `Agentik` and can be edited in the native
window. It is saved in `desktop-settings.json` beside the database and survives
history cleanup. Phones receive the name over the authenticated connection.

Connected phones are listed with individual Disconnect controls. Disconnect all
closes current connections without removing their trust. Reset access & new QR
requires confirmation, retires current trust bindings, expires outstanding
invitations, closes connections and creates a new invitation. Historical client
IDs remain for chat ownership; a previously connected phone must scan a fresh
invitation and receive explicit local approval again. Individually revoked keys
remain revoked. Ordinary New QR only renews an invitation.

History deletion also compacts SQLite and truncates its write-ahead log before
reporting completion. A nonzero size remains for schema, settings and pairing
metadata. The native size label refreshes immediately after maintenance, and
periodically while the app runs. No Stop/Start is needed to reclaim history space.
