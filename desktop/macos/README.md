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
QR and daemon output, Stop, Start, close the window, and verify both processes
exit. Test on a clean Mac with quarantine intact before claiming Gatekeeper
compatibility. Never clear quarantine as part of packaging or installation.

The history panel displays the full database path and occupied disk space,
including SQLite WAL and shared-memory sidecars, refreshed every five seconds.
History deletion and database recreation require confirmation and refuse to run
while an agent response is active. Recreation clears transcripts and runs SQLite
VACUUM in the daemon's background job, preserving paired devices and projects.
It does not stop the daemon or require pairing again. Closing the window still
stops the app. These operations only affect Agentik history, not CLI-owned history.
