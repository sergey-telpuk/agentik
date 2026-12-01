Agentik for macOS 13 or later
=============================

1. Download Agentik-macOS-arm64.zip for Apple Silicon (M1 and later),
   or Agentik-macOS-amd64.zip for an Intel Mac.
2. Open the ZIP. Move Agentik.app to Applications.
3. Double-click Agentik.app. Its window opens and starts the connection.
4. Scan the QR code in Agentik on your phone. Check the phone details in
   the computer window, then type y and press Return to approve, or n to reject.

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
