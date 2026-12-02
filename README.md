# Agentik

Agentik lets you use AI coding agents installed on your computer from a Telegram Mini App. The phone provides chats and a remote terminal; the desktop application runs the agents and stores Agentik history.

For coding agents and operators: [installation, configuration and deployment runbook](AGENT.md). Security details and artifact verification: [SECURITY.md](SECURITY.md).

## Getting started

1. Open the Telegram bot [@AgentikclBot](https://t.me/AgentikclBot) and launch the Agentik Mini App.
2. Download the macOS app for Apple Silicon or Intel from the [downloads page](https://sergey-telpuk.github.io/agentik/downloads/). For Linux, see the installation instructions below.
3. Extract the ZIP, move `Agentik.app` to Applications, and double-click it. macOS 13 or later is required. Packages are currently ad-hoc signed, not notarized; macOS may require first-launch approval in Privacy & Security.
4. Install and sign in to the agents you want to use on the computer: Codex, Claude Code, or Cursor Agent. Agentik uses their existing local authentication.
5. Choose **New QR code** in the desktop app. In the Mini App opened through [@AgentikclBot](https://t.me/AgentikclBot), scan the QR code or paste the invitation, then approve the device on the computer.
6. Create a chat, choose an available agent and model, and send a message. A working folder is optional; the default is the computer user's home directory.

The [web application](https://sergey-telpuk.github.io/agentik/) is intended to run inside Telegram. Persistent phone identity requires Telegram SecureStorage; clients without a working SecureStorage backend cannot establish persistent access. DeviceStorage may hold non-secret computer pairing metadata, never a new phone private key. An ordinary browser is not a replacement for the Telegram client.

The desktop window starts the daemon automatically. Stop/Start controls it; closing the window or quitting stops it. Agentik does not install a background service or login item. Do not run a standalone daemon alongside the desktop app with the same identity.

## Linux

CI publishes native GTK desktop applications for Debian/Ubuntu, for x86-64 (`amd64`) and ARM64. Download the matching `.deb` from the [downloads page](https://sergey-telpuk.github.io/agentik/downloads/), open it in your software installer, then launch **Agentik** from the applications menu. If a graphical installer is unavailable, use `sudo apt install ./Agentik-linux-amd64.deb` with the matching filename. Run the application as your normal user.

The window includes QR pairing, computer name, Start/Stop, connected phones, individual disconnection, access reset, and history/database controls. Closing it stops the daemon. Package dependencies install GTK/Python, `secret-tool` and a Secret Service provider. An unlocked user Secret Service and user D-Bus session are required; it is not a dependency-free standalone executable.

State is stored in `$XDG_CONFIG_HOME/agentik`, defaulting to `~/.config/agentik`. Install and authenticate agent CLIs under the account running Agentik. Other distributions can use the separate `Agentik-linux-*.tar.gz` CLI archives: extract and run `./agentik -pair`. These archives do not contain the desktop window or install dependencies. Install `libsecret-tools` and an unlocked Secret Service provider first; see [CLI installation](AGENT.md#linux-cli).

CI tests the GTK window under Xvfb with a disposable daemon, including pairing display, confirmations and child-process shutdown. It installs and smoke-tests the x86-64 package. Daemon binaries are built and tested natively for both architectures; testing on a physical ARM64 Linux desktop remains necessary.

## Chats and terminal

The main navigation is organized around chats, not projects. A chat belongs to one computer, agent, and working folder. Models offered by that agent can be changed for the next message, including while a reply is running. Changing the picker does not change an already running reply. To use another agent, create another chat.

Replies stream into the conversation as the agent produces public text. A single activity row shows the reported thinking or tool work; it does not invent private reasoning. Tool details are expandable, and completed activity collapses beside the final answer. There is no completion notification banner.

While a response runs, the send arrow queues the next message; **Steer** redirects the active response with the current draft. Codex uses its active-turn input. Claude Code uses streaming input with immediate priority and waits for the CLI's receipt; intermediate interrupted results do not end the Agentik response. Cursor's print interface is single-input, so Agentik stops that process, waits for it to exit, then resumes the same saved Cursor session with the instruction, preserving the folder and model. The interface explicitly labels Cursor's stop-and-resume behavior. It never runs the old and resumed Cursor processes together or replays the original prompt. Normal tool permissions remain in effect. An unconfirmed steer is never retried automatically: check the conversation before submitting it as a new instruction.

Use the pencil button in the chat list or chat header to rename a conversation. Names are saved on the computer, separately from messages, and survive reconnects.

Open terminal from a chat to start a shell in its working folder. The terminal includes special keys, clipboard controls, font sizing, and a command input. Tap the full-screen button beside the title to expand it without restarting the shell. Compatible Telegram clients also hide their surrounding chrome; other clients use the available window area.

Switching between Chat, Changes and Terminal keeps the shell alive. Leaving the chat, losing the connection, stopping the desktop app, or reaching the inactivity timeout ends the shell. Terminal sessions do not support later reattachment. Commands run with the computer user's permissions.

## Data and access

Agentik history is stored on the computer in SQLite:

| Platform | Default database path |
| --- | --- |
| macOS | `~/Library/Application Support/Agentik/agentik.db` |
| Linux | `$XDG_CONFIG_HOME/agentik/agentik.db`, or `~/.config/agentik/agentik.db` |

CLI `-data-dir` overrides the state directory. Private computer keys live in the operating-system keychain, not in this database; copying the database alone does not transfer an identity.

The desktop app shows the full path and separate database/journal sizes. Its display name is saved in `desktop-settings.json` beside the database. The default name is `Agentik` and can be changed in the desktop window.

The phone persistently retains identity and computer pairing information, not chat transcripts. Messages are held in memory while the application is open and fetched from the computer. Installed agents may maintain their own history independently of Agentik.

Desktop history cleanup and database recreation remove Agentik chats and saved folder entries, compact SQLite, and preserve device pairings. They do not delete working folders or agent-owned history. Maintenance runs in the background without disconnecting paired devices and refuses to start while an agent response is active. An empty history still occupies space for the database schema and pairing metadata; its size will not be zero.

Connected phones are listed in the desktop app. Use **Rename** beside a phone to set or edit its name (up to 64 characters). Names are stored on the computer with the pairing and survive reconnects; renaming does not disconnect the phone. Disconnect closes a connection but keeps trust, so that phone can reconnect. **Reset access & new QR** revokes existing trust and requires phones to pair again. Ordinary **New QR** only renews the invitation. Local approval is required for pairing.

Connections use WebRTC with an authenticated Noise session. The relay provides signaling. Connections require TURN over TLS with no direct-ICE fallback; TURN forwards Noise-encrypted traffic. Installed agents communicate with their respective providers under their own configuration and account; Agentik is not an offline model runner.

## Security advantages and trust boundaries

This section describes the current source implementation. Client, daemon and relay fixes only protect deployed versions that include them; a source commit is not evidence that every running component has been updated.

Agentik's main security advantage is reducing the infrastructure that must be trusted with your work. Compared with a design that stores transcripts or terminates remote-control encryption on an application server, Agentik keeps its history on your computer and authenticates an encrypted connection between the phone and that computer. These are architectural benefits, not a claim that Agentik is more secure than every alternative or has passed an independent security audit.

| Protection | Practical benefit |
| --- | --- |
| Computer-owned history | Agentik does not maintain a central cloud database of your chats, tool output or terminal history. The phone fetches chats from the computer and does not persist transcripts. This reduces the amount of work content exposed by a breach of Agentik's signaling infrastructure. |
| End-to-end encrypted remote connection | Application messages travel over a WebRTC DataChannel protected by an authenticated Noise session. TURN forwards the traffic without receiving the session's plaintext; direct candidates and their related addresses are not exposed. |
| Pinned computer identity | Pairing pins the computer's public key. Subsequent handshakes reject a different key instead of silently trusting a replacement computer. Both peers' DTLS fingerprints are bound into the Noise handshake, so changing the underlying connection identity causes authentication to fail. |
| Explicit admission of phones | A short-lived pairing invitation and approval on the computer are required before a new phone becomes trusted. Consumed or expired invitations cannot authorize another pairing. Knowing a computer identifier or a Telegram username alone is not authorization. |
| Local control over access | The desktop app lists connected phones and can disconnect them individually or together. Reset access retires existing trust, invalidates outstanding invitations and requires fresh pairing. A simple disconnect intentionally does not revoke trust. |
| Existing agent accounts | You authenticate Codex, Claude Code or Cursor Agent on your computer. Agentik does not require you to enter their provider credentials into the phone or upload them to its signaling service. |
| No public administration server required | The desktop window controls its bundled daemon through local pipes. Remote access does not require exposing an SSH server or a desktop administration HTTP endpoint through router port forwarding. |

### What each party can see

- **Your computer and phone:** decrypted chat and terminal content while in use. The computer also holds Agentik history, working files and agent-owned state.
- **The signaling service:** connection identifiers, signaling information and network metadata needed to establish connectivity. Its application code does not store transcripts or log signaling payloads. This does not imply that hosting infrastructure retains no operational metadata.
- **A TURN operator:** network addresses, traffic timing and volume, and encrypted traffic passing through it.
- **Telegram and the Mini App delivery infrastructure:** remain part of the client trust boundary. Agentik does not use Telegram bot messages or CloudStorage to transport or archive chat transcripts, but the client runs inside Telegram and loads web application code. Transport encryption does not protect against a compromised WebView or maliciously modified client code.
- **Your model provider:** whatever the installed agent sends under its own configuration, permissions and provider policies. A locally running agent can still send prompts, code and tool output to a cloud model.

### Limits of these protections

The signaling service currently accepts clients that know a computer's public identifier before Noise authentication. They can learn presence and TURN endpoint metadata, and the daemon may send its short-lived TURN credentials while establishing a connection. TURN-only ICE and related-address redaction hide the computer's direct addresses from these peers. Pinning is not pre-authentication admission control; the TURN operator still sees source addresses.

Relay issuance is capped per device and globally across device identities. Signaling client sessions are limited to two minutes, 256 signals and 1 MiB across both directions. These limits reduce abuse, but do not prevent arbitrary data being encoded in accepted signaling payloads or guarantee a cap on TURN bandwidth costs. Provider-side traffic quotas remain necessary. Workers observability is disabled in the repository configuration; that change takes effect only after deploying the relay configuration.

Agent, discovery and remote-shell subprocesses receive a filtered environment without `AGENTIK_*` variables, including TURN secrets. This prevents accidental inheritance, not deliberate access to same-user configuration files or secrets reintroduced by shell startup scripts.

The production history database is encrypted with SQLCipher, including data pages in WAL/journals. A separate random 256-bit database key is held in macOS Keychain or Linux Secret Service. Existing plaintext databases are exported into a verified encrypted file on startup before replacement; chats and pairings are preserved. Stop the previous app before upgrading. Loss of the database key requires restoring that key; Agentik does not silently replace the database. Existing plaintext backups and deleted SSD blocks are not retroactively protected. Desktop identity keys are held in macOS Keychain or Linux Secret Service. Existing plaintext identities are migrated without changing the keys or pairings, then removed after verification. An unavailable keychain stops startup; there is no silent plaintext fallback. Linux needs `libsecret-tools` and an unlocked Secret Service provider. Disk encryption, backups and the security of the operating-system account remain separate responsibilities.

Phone private keys require Telegram SecureStorage. A missing or failing SecureStorage backend produces an explicit unsupported-storage error; the private-key store never falls back to DeviceStorage, localStorage, sessionStorage or IndexedDB. Non-secret pinned-computer metadata may still use DeviceStorage. SecureStorage does not protect against modified Mini App code that can read stored values.

Earlier versions allowed a phone private key in DeviceStorage. The new implementation does not read or migrate that key, so affected phones need fresh pairing with a SecureStorage-capable client. Removing the fallback does not revoke a previously exposed key or erase old backups. Use **Reset access & new QR** on the computer to retire old trust before pairing again when retiring these legacy identities.

A paired phone can operate agents and a terminal with the computer user's permissions. Agentik is not an operating-system sandbox, and these protections do not prevent an authorized agent or shell command from reading, changing or deleting accessible files. Compromise of either endpoint can expose plaintext and access keys.

History cleanup affects Agentik's database, not agent-owned histories, backups, screenshots or provider-side records. An already open chat currently needs to be reopened to discard its stale displayed transcript after desktop cleanup. CI publishes signed GitHub artifact attestations for downloads and SHA256SUMS. Verify the signer identity and artifact digest as described in [SECURITY.md](SECURITY.md). macOS packages remain ad-hoc signed rather than Developer ID signed and notarized.

## Development

Requirements: Node.js 22.13 or later, Go as pinned in `daemon/go.mod`, a native C compiler and Tcl. macOS needs Xcode command line tools; Linux build hosts need `build-essential libssl-dev zlib1g-dev libzstd-dev libbrotli-dev tcl pkg-config`. Source `scripts/sqlcipher-env.sh` from the repository root before Go builds/tests; it verifies and builds pinned SQLCipher. This requires CGO. macOS uses CommonCrypto; Linux links OpenSSL.

| Directory | Purpose |
| --- | --- |
| `miniapp/` | React/TypeScript Telegram client and terminal |
| `daemon/` | Go runtime, installed-agent adapters, SQLite storage, pairing and terminal |
| `relay/` | Signaling relay |
| `desktop/macos/` | Native AppKit application and packaging |
| `desktop/linux/` | Native GTK application, tests and Debian/Ubuntu packaging |
| `.github/workflows/` | Validation and publication workflows |

Install and start the frontend:

```sh
cd miniapp
npm ci
npm run dev -- --host 127.0.0.1
```

In development builds, the `/?scenario=happy` URL uses demo data for UI development. Production builds ignore this parameter. Demo pairing data stays in memory, even inside Telegram. It does not connect to a real computer or execute commands.

Run checks from the repository root:

```sh
source scripts/sqlcipher-env.sh
(cd miniapp && npm run typecheck && npm run lint && npm test && npm run build)
(cd relay && npm ci && npm run typecheck && npm test)
(cd daemon && GOTOOLCHAIN=auto go test -race ./... && GOTOOLCHAIN=auto go vet ./...)
```

Build a local daemon, then package the macOS application:

```sh
source scripts/sqlcipher-env.sh
mkdir -p dist
(cd daemon && GOTOOLCHAIN=auto go build -o ../dist/agentik-darwin-arm64 ./cmd/agentik)
bash desktop/macos/package.sh dist/agentik-darwin-arm64 arm64 local dist
```

That example targets an Apple Silicon development machine. Run this example on Apple Silicon. Intel builds need a native Intel build host, an `amd64` daemon binary and the `amd64` packaging argument. See [macOS packaging](desktop/macos/README.md) for signing and release checks.

## Publication and troubleshooting

Pushes to `main` trigger CI and the separate GitHub Pages workflow. The Pages workflow builds the web client, macOS packages and Linux archives, then publishes them together. A successful push alone does not mean the downloads or Mini App have updated; check the deployment workflow result. Downloaded desktop applications must be replaced with a new build to receive desktop fixes.

Relay changes have a separate **Deploy relay** workflow, triggered by pushes affecting `relay/`. It validates the code, deploys the Worker and applies Durable Object migrations. Configure `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` in repository Actions secrets; missing credentials fail the job rather than silently skipping deployment. The API token is exposed only to the deploy step, after installation and tests. Existing TURN provider secrets stay in the Cloudflare Worker configuration.

For connection failures, check that the desktop app is running and inspect its connection log. All production connections require working TURN over TLS (`turns:`), including Wi-Fi connections; there is no direct-connection fallback. For missing agents, verify their installation and authentication under the same operating-system user running Agentik. A successful connection does not imply that every agent is authenticated.

Known limitations under investigation include refreshing an already open transcript after desktop history cleanup, explicit target-computer selection for new chats when several computers are paired, and immediate display-name synchronization after first pairing or a rename. Reopen the chat to refetch its history. Real-device checks are still needed for Telegram keyboard and fullscreen behavior on each supported mobile platform.

[AGENTIK.md](AGENTIK.md) contains the original architecture design. Some historical project/task-oriented UX descriptions there predate the current chat-oriented interface; this README describes the current source behavior.

### Chat workflow

Each chat has Chat, Changes and Terminal tabs. Switching tabs keeps the terminal session alive; leaving the chat closes it. Completion notices appear inside the open chat, including while viewing its other tabs. No Telegram bot messages or system push notifications are sent.

Messages sent while an agent is working are queued on the computer (up to ten waiting messages in the same chat). They run sequentially after successful responses, on the same agent thread, using the model selected for each message. They do not interrupt or steer the current response. A queued message can be removed before it starts. A failed, cancelled or uncertain response stops subsequent queued messages. Disconnecting the phone does not stop the queue; restarting the daemon uses recovery handling and does not automatically replay work.

New phone connections open an Allow/Reject dialog on macOS and Linux. Compare its key fingerprint with the phone before granting access. The dialog shows the available Telegram identity and request timestamps. Connected-phone Details also shows pairing and connection times. Hardware model, phone number and battery level are not collected.

Cursor folder-access requests offer **Approve** for one response or **Allow for this chat** to remember folder access for that chat on the computer. The latter does not approve commands, file changes or another chat. Removing the chat/history removes its remembered approval. Approval prompts show the working folder and the agent's available details.
