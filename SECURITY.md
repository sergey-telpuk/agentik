# Security boundaries and verification

Agentik stores chat history and agent output on the computer, in a SQLCipher-encrypted SQLite database. The Mini App keeps its device
pairing; it does not persist chat history. Pairing grants access to local agents,
files, and a terminal running as the desktop user.

## Supported versions

Security fixes are made on `main`. Only the most recent published download is
supported; replace older desktop applications as described in the README.

## Reporting a vulnerability

Report suspected vulnerabilities privately through GitHub's private vulnerability
reporting: open the repository's **Security** tab and choose **Report a
vulnerability**. Do not open a public issue or pull request for it. Include the
affected component, steps to reproduce, and the version or commit you tested.

## Transport and identity

- Application RPC, prompts, responses, diffs, and terminal I/O are encrypted with
  Noise over a reliable WebRTC DataChannel. DTLS SHA-256 fingerprints are bound
  into the Noise handshake; mixed or unsupported fingerprint algorithms fail.
- Production connections require TURN over TLS (`turns:`) on both sides. No
  automatic direct-ICE fallback is allowed. Only relay candidates are published;
  related local addresses are redacted from candidates and SDP.
- TURN operators see source IP addresses, timing, and encrypted traffic volume.
  The signaling relay sees routing identifiers and SDP. Neither receives the
  Noise plaintext. Availability, traffic analysis, and infrastructure metadata
  are not protected by end-to-end encryption.
- A reachable TLS TURN service is required, including on the same LAN. A service
  outage or exhausted quota means connection failure, not a privacy downgrade.
- New pairings verify Telegram-signed initData for bot ID `9237786164` by default
  and require confirmation on the computer. The bot token is not needed.
  `-telegram-bot-id 0` is an explicit opt-out for development/self-hosted setups.
- Telegram identity is sent only with an intentional pairing request, after the
  invitation warning, not on each reconnect. A signed identity must never be
  treated as harmless to share with an unknown computer.
- Launch parameters are read into memory without the SDK's sessionStorage cache;
  the legacy `tapps/launchParams` entry is removed. Telegram itself supplies
  launch parameters in the WebView URL, outside Agentik's control.

## History encryption at rest

Production uses SQLCipher 4.21.0 with a random 256-bit raw key stored separately
from device identity under `com.agentik.database` in the OS secure store. The key
is not written to the database directory or logged. Database pages and journal/WAL
data are encrypted; temporary SQL stores are forced into memory at compile time.
File sizes, timestamps and some journal metadata remain visible. Agent-owned
histories, desktop settings, working files, swap and external backups are outside
this protection. An unlocked same-user process can still access data or keys.

Startup refuses a missing key for an encrypted database. It never replaces an
unreadable database or falls back to plaintext. Back up the database together with
its corresponding OS keychain entry; copying the database alone is insufficient.
The key is independent of pairing keys, so revoking clients does not lose history.

Upgrade migration runs before serving connections: stop the old app, obtain the
key, checkpoint the plaintext database, export all tables to an encrypted staging
file, verify SQLite integrity and SQLCipher page authentication, sync, then replace
the source atomically. Interrupted exports are discarded and retried from the
original; an interruption after replacement reopens the encrypted database. No
plaintext backup is intentionally retained beside it. Old backups and remnants
on SSDs/snapshots cannot be securely erased by this migration.

A process-lifetime file lock prevents concurrent upgraded daemons from migrating
or opening the same database. Older releases do not implement this lock and must
be stopped before upgrade. Old plaintext-only releases cannot read the encrypted
format; do not downgrade a running installation without a recovery plan.

The build checks a pinned upstream SQLCipher archive digest. A small documented
local adaptation of the MIT Go SQLite driver installs the key before any page
access; it does not implement cryptography. A build linked to ordinary SQLite is
rejected at runtime. CI builds/tests all four OS/architecture targets natively.

## Private keys and pairing invitations

The production daemon uses macOS Keychain or Linux Secret Service (`secret-tool`,
provided by `libsecret-tools`, plus an unlocked Secret Service provider). Headless
Linux requires an available user D-Bus session and secret service. There is no
silent fallback to plaintext when that service is unavailable.

On upgrade, the daemon stores the existing registration and Noise keys in the
system store, reads them back and verifies them, writes a public identity marker,
and only then removes `identity.json`. Device identity and pairings stay intact.
`identity.secure` contains only the public device identifier. Missing or locked
keychain entries fail closed instead of creating replacement keys. Keep the
operating-system keychain backed up securely; moving only the database directory
does not transfer the private identity. Old backups may still contain the former
plaintext file; migration cannot erase copies in external backups.

On macOS, secrets are passed to `security` through stdin, not command-line
arguments. On Linux they are passed to `secret-tool` through stdin. Command output
is not logged. The operating-system account and unlocked keychain remain trusted;
this does not protect against malware already running as the user.

Invitations are generated only on request (`New QR code`, `pair`, or the explicit
`-pair` option), never on an ordinary startup. Explicit CLI invitation output is
secret: do not redirect it to logs. Copying an invitation requires a clipboard
warning, uses transient/concealed pasteboard hints on macOS, and clears unchanged
clipboard contents after 30 seconds. Clipboard managers and OS synchronization
may retain a copy despite these measures. Desktop QR content is cleared after
local approval. Revoke a device or reset access from the desktop to remove trust.

## Browser and infrastructure

Production HTML carries a restrictive CSP: scripts and WebAssembly come from the
same origin, inline JavaScript and plugins are blocked, and connections are limited
to the same origin and WSS. Inline styles are needed for the UI and Telegram theme.
GitHub Pages does not allow custom response headers; a meta CSP cannot enforce
`frame-ancestors`. Telegram must be able to embed the app.

Relay signaling and TURN credential issuance have quotas and connection lifetime
limits. Cloudflare Worker observability is disabled. This reduces application
logging; it is not a promise that the infrastructure provider retains no metadata.
Agent subprocesses and the terminal do not inherit `AGENTIK_*` secrets.

## Download verification

CI builds and tests the downloads before publication. The GitHub Pages build jobs
have read-only repository permissions and do not persist checkout credentials.
The CI and relay deployment workflows use the default checkout behaviour, which
keeps the repository token in the local Git configuration for the job. A separate
job with OIDC and attestation permissions signs the download artifacts and
`SHA256SUMS`; only the deploy job has Pages write permissions. Actions are pinned
to commit SHAs.

Download `attestation.jsonl` alongside an artifact and verify its signing identity
with a current GitHub CLI before running it:

```sh
gh attestation verify Agentik-macOS-arm64.zip \
  --bundle attestation.jsonl --repo sergey-telpuk/agentik \
  --signer-workflow sergey-telpuk/agentik/.github/workflows/miniapp-pages.yml
gh attestation verify SHA256SUMS \
  --bundle attestation.jsonl --repo sergey-telpuk/agentik \
  --signer-workflow sergey-telpuk/agentik/.github/workflows/miniapp-pages.yml
shasum -a 256 -c SHA256SUMS --ignore-missing
```

For Linux use the desired `.deb` or `.tar.gz` filename and `sha256sum -c
SHA256SUMS --ignore-missing`. Verify the expected commit/run as well when a specific
release is required; authentic older artifacts are not necessarily the latest.
Attestations are not Apple Developer ID signatures or notarization. macOS may
still display Gatekeeper warnings without a paid Apple signing identity.
