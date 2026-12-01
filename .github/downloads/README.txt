Agentik for macOS 13 or later
=============================

1. Download Agentik-macOS-arm64.zip for Apple Silicon (M1 and later),
   or Agentik-macOS-amd64.zip for an Intel Mac.
2. Open the ZIP. Move Agentik.app to Applications.
3. Double-click Agentik.app. Its window opens and starts the connection.
4. Choose New QR code and scan it in Agentik on your phone. Check the device
   details in the computer window, then choose Allow or Reject.

Stop Agentik pauses the connection; Start Agentik starts it again.
Closing the window or choosing Quit Agentik stops the application and its
bundled daemon. Paired devices and chat history are kept for the next launch.
Do not run the standalone daemon and the app at the same time.

First launch and signing
------------------------
This build is not Developer ID signed or notarized. macOS may block the first
launch. After attempting to open it, use System Settings > Privacy & Security
> Open Anyway if you trust this download. Do not disable Gatekeeper globally.
A certificate and Apple notarization are still needed for a first launch
without this extra approval. The ZIP preserves executable permissions;
no chmod or Terminal commands are needed for the app.

Checksums
---------
SHA256SUMS covers the ZIPs and standalone command-line binaries. To verify
one downloaded file, compare `shasum -a 256 <filename>` with its entry.

Advanced: standalone daemon
----------------------------
agentik-darwin-arm64 and agentik-darwin-amd64 remain available for terminal
users. Make the chosen file executable with chmod +x, then run it. Use -h
for options. These are not the graphical application.

Linux (x86-64 and ARM64)
------------------------
Download Agentik-linux-amd64.tar.gz for x86-64 or
Agentik-linux-arm64.tar.gz for ARM64. Extract the archive, open a terminal
in that folder, and run ./agentik -pair. Scan the printed QR code and approve
the phone locally with y. Ctrl+C stops the process. Install and authenticate
your chosen agent CLI under the same Linux account first.

The executable is built by CI with CGO disabled. These standalone archives use the
terminal interface; desktop installers are described below. State is stored in
$XDG_CONFIG_HOME/agentik, defaulting to ~/.config/agentik. Working folders,
chats, agent selection and remote terminal are served by the same daemon.

Linux desktop window (Debian / Ubuntu)
--------------------------------------
Download Agentik-linux-amd64.deb or Agentik-linux-arm64.deb. Open it with your
software installer, or run sudo apt install ./Agentik-linux-amd64.deb using
the correct filename. Launch Agentik from the applications menu as your normal
user. GTK, Python and QR dependencies are installed through the package manager.

The window supports QR pairing, computer naming, connected-phone controls,
Start/Stop and history maintenance. Closing the window stops the daemon.
The separately installed agentik-cli command is for terminal use; do not run
it at the same time as the desktop window. Other distributions currently have
standalone CLI archives, not native desktop installer packages.

Security and download provenance
--------------------------------
Downloads and SHA256SUMS have GitHub artifact attestations in attestation.jsonl.
Verify with a current GitHub CLI before running a downloaded artifact:
  gh attestation verify <filename> --bundle attestation.jsonl --repo sergey-telpuk/agentik --signer-workflow sergey-telpuk/agentik/.github/workflows/miniapp-pages.yml
Full verification instructions and security boundaries:
  https://github.com/sergey-telpuk/agentik/blob/main/SECURITY.md

Private keys migrate to macOS Keychain or Linux Secret Service. Linux requires
libsecret-tools and an unlocked Secret Service provider on the user D-Bus session
(including for standalone CLI archives). Existing device pairings are preserved.
Connections require a reachable TLS TURN service; direct ICE fallback is disabled.
