# Agentik installation and deployment runbook

Instructions for coding agents and human operators. Read [README.md](README.md) for product behavior and [SECURITY.md](SECURITY.md) for trust boundaries. This public runbook is separate from local, untracked `AGENTS.md` instructions. Do not commit local agent instructions or credentials.

## Choose the task

- **Install for a user:** use the published packages and [@AgentikclBot](https://t.me/AgentikclBot). No Cloudflare account, bot token or source build is needed.
- **Develop:** clone the repository and use the local checks below. Demo mode is for UI work, not a connectivity test.
- **Deploy a private installation:** configure your own Worker, TURN service, HTTPS Mini App and Telegram bot. Follow the deployment section; do not silently point a private installation at the public bot.

Before changes, inspect the OS, CPU architecture, existing installation, running agents and Git working tree. Preserve existing settings, history and pairings. Never start two daemons using the same identity. Do not reset access, delete state, replace private keys or approve a new device as a troubleshooting shortcut.

## Download and verify

Published downloads: <https://sergey-telpuk.github.io/agentik/downloads/>.
Supported packages are macOS 13+ (Apple Silicon and Intel) and Debian/Ubuntu desktop (amd64 and arm64). Linux CLI archives are also available. Windows is not a packaged target.

Run `uname -s` and `uname -m`. Map `arm64`/`aarch64` to `arm64`, and `x86_64` to `amd64`. On a Mac running a translated shell, confirm the physical CPU in About This Mac before selecting the package.

| Target | Artifact |
| --- | --- |
| macOS app | `Agentik-macOS-arm64.zip` or `Agentik-macOS-amd64.zip` |
| Linux desktop | `Agentik-linux-amd64.deb` or `Agentik-linux-arm64.deb` |
| Linux CLI | `Agentik-linux-amd64.tar.gz` or `Agentik-linux-arm64.tar.gz` |

Example download in a new staging directory; change `artifact` to the verified target:

```sh
mkdir -p agentik-download
cd agentik-download
artifact=Agentik-macOS-arm64.zip
base=https://sergey-telpuk.github.io/agentik/downloads
curl --fail --location --output "$artifact" "$base/$artifact"
curl --fail --location --output SHA256SUMS "$base/SHA256SUMS"
curl --fail --location --output attestation.jsonl "$base/attestation.jsonl"
gh attestation verify "$artifact" --bundle attestation.jsonl \
  --repo sergey-telpuk/agentik \
  --signer-workflow sergey-telpuk/agentik/.github/workflows/miniapp-pages.yml
gh attestation verify SHA256SUMS --bundle attestation.jsonl \
  --repo sergey-telpuk/agentik \
  --signer-workflow sergey-telpuk/agentik/.github/workflows/miniapp-pages.yml
```

Use a current GitHub CLI with attestation support. Then run `shasum -a 256 -c SHA256SUMS --ignore-missing` on macOS, or `sha256sum -c SHA256SUMS --ignore-missing` on Linux. Require successful verification of the chosen artifact. For a required release, add `--source-ref refs/heads/main --source-digest FULL_COMMIT_SHA` to attestation verification and confirm the workflow succeeded for that commit. Replace the placeholder with the actual expected commit; do not infer freshness from a valid signature alone.

Downloads are updated in place. If the manifest and archive disagree during publication, download the set again after deployment finishes; never bypass verification. For a fork, use that fork's download URL and expected repository/workflow identity throughout.

## macOS installation

1. Extract the verified ZIP. Move `Agentik.app` to Applications and double-click it.
2. For an upgrade, wait for active responses to finish and quit the old app before replacing it. Do not remove data or Keychain entries. SQLCipher migration changes the on-disk format: older plaintext-only versions cannot read it, so keeping an old application bundle alone does not provide rollback.
3. Current builds are ad-hoc signed, not Apple Developer ID signed or notarized. If Gatekeeper blocks launch, let the user approve the verified app in macOS Privacy & Security. Do not disable Gatekeeper or strip quarantine.
4. Check the daemon version with `/Applications/Agentik.app/Contents/MacOS/agentik-daemon -version`. Adjust the path if installed elsewhere. Check the desktop status/log for relay registration and TURN availability.

Opening the window starts the daemon. Closing it stops the daemon. No login item or service is installed. Finder-launched applications do not necessarily inherit environment variables exported in a terminal.

## Linux desktop installation

From the directory containing the verified package:

```sh
sudo apt install ./Agentik-linux-amd64.deb
agentik
```

Use the arm64 filename on ARM64. Only package installation needs elevated privileges; run Agentik as the normal desktop user. The package installs GTK/Python dependencies, `libsecret-tools`, and a Secret Service provider. That provider must be available and unlocked in the user's D-Bus session. The launcher `agentik` opens the window; `agentik-cli` runs the daemon directly. Do not run both together.

## Linux CLI

The tar archive contains `agentik` and `README.txt`, not a desktop window or dependencies. On Debian/Ubuntu, install the key storage prerequisites first:

```sh
sudo apt install libsecret-tools gnome-keyring
mkdir -p agentik-cli-package
tar -xzf Agentik-linux-amd64.tar.gz -C agentik-cli-package
cd agentik-cli-package
./agentik -version
./agentik -pair
```

Use the matching architecture. Other distributions need equivalent `secret-tool` and Secret Service packages. A headless host also needs an unlocked Secret Service in an available user D-Bus session; merely installing the packages is insufficient. Startup fails closed without secure key storage. This runbook does not configure an unattended unlocking service.

`-pair` explicitly prints a secret invitation: do not redirect this session to logs, CI output or a transcript. Normal startup without `-pair` does not generate an invitation. Interactive commands include `status`, `pair`, `clients` and `quit`.

## Agents and first connection

Install and authenticate the desired Codex, Claude Code and/or Cursor Agent CLI as the same user running Agentik. Use each vendor's installation instructions and interactive authentication; do not request credentials in chat or copy authentication files between accounts. Inspect CLI versions and Agentik's discovery/status results. CLI presence alone does not prove authentication works.

The daemon supports `-codex-bin /absolute/path/to/codex` and `-agent-search-path /directory/one:/directory/two` for custom locations. The latter replaces its usual search path; include every needed directory. Desktop launches may have a different PATH from an interactive shell.

1. Open [@AgentikclBot](https://t.me/AgentikclBot) and launch its Mini App in Telegram.
2. Choose **New QR code** on the computer, then scan or paste the invitation in the Mini App.
3. Compare the displayed fingerprint and approve the device locally. Never approve an unexpected request.
4. Create a chat, select an available agent/model and optionally a working directory. Send a harmless request and verify a completed response.
5. Test Terminal in that chat with `pwd`. Changes requires actual changes in the working directory; an empty panel alone is not evidence that change collection works.

Telegram SecureStorage is mandatory for the client private key. A client without a working backend cannot retain trusted access; do not restore plaintext storage as a workaround. Each Telegram client/device has its own identity, even under the same Telegram account.

A QR disappearing after local approval is expected. **New QR code** creates another invitation without revoking existing devices. **Reset access & new QR** revokes trust and requires fresh pairing. A simple disconnect preserves trust.

## State and configuration

| Item | Location or behavior |
| --- | --- |
| macOS state | `~/Library/Application Support/Agentik` |
| Linux state | `$XDG_CONFIG_HOME/agentik`, default `~/.config/agentik` |
| History | SQLCipher-encrypted `agentik.db` plus journal sidecars |
| Database key | Separate random 256-bit key in OS secure store (`com.agentik.database`) |
| Desktop name | `desktop-settings.json` beside the database |
| Computer private keys | macOS Keychain or Linux Secret Service |
| Public identity marker | `identity.secure`; not a private-key backup |
| Client storage | Private identity in Telegram SecureStorage; pairing metadata may use DeviceStorage; no persistent chat transcripts |

CLI `-data-dir /absolute/path` changes the state directory and secure-store association. Moving the database alone does not migrate the identity. Preserve both identity and database-key entries in the OS keychain and the existing directory during upgrades. Existing plaintext history is migrated before the daemon accepts connections; this startup may take longer for a large database. History cleanup preserves pairings and working files; it does not erase agent-owned histories or external backups. An empty SQLite database still occupies space.

Important daemon settings (inspect `agentik-cli -h` or `./agentik -h` for the complete current interface):

| Flag | Environment / purpose |
| --- | --- |
| `-relay` | `AGENTIK_RELAY_URL`; WSS signaling base URL |
| `-relay-id` | Must match the Worker's `RELAY_ID`; default `agentik-relay` |
| `-telegram-bot-id` | Expected numeric bot ID; hosted default `9237786164` |
| `-pair`, `-pair-ttl` | Explicit invitation creation and lifetime |
| `-connect-timeout` | `AGENTIK_CONNECT_TIMEOUT`, default `25s` |
| `-turn` | `AGENTIK_TURN_URLS`; custom TURN URLs |
| `-turn-secret-file` | `AGENTIK_TURN_SECRET_FILE`; coturn shared-secret file |
| `-turn-key-id` | `AGENTIK_TURN_KEY_ID`; direct Cloudflare TURN key identifier |
| `-turn-token-file` | `AGENTIK_TURN_TOKEN_FILE`; direct Cloudflare TURN token file |
| `-turn-ttl` | `AGENTIK_TURN_TTL`; credential lifetime for direct providers |

Without a local TURN override, the daemon requests credentials from the relay. Production clients require `turns:` and relay-only ICE; configuring STUN or plain `turn:` does not provide a fallback. Prefer secret files with owner-only permissions over inline secret environment values. Never put secrets in `VITE_*`, source files, command arguments, screenshots or logs. Do not set `-telegram-bot-id 0` in production: it disables Telegram identity validation.

## Development and local validation

```sh
git clone https://github.com/sergey-telpuk/agentik.git
cd agentik
git status --short
(cd miniapp && npm ci)
(cd relay && npm ci)
(cd miniapp && npm run dev -- --host 127.0.0.1)
```

Use Node.js 22.13+ (CI uses Node 22) and the Go version in `daemon/go.mod` (currently 1.27.4). Go builds and race tests require CGO, a native C toolchain and Tcl. On Linux install `build-essential libssl-dev zlib1g-dev libzstd-dev libbrotli-dev tcl pkg-config`. Source `scripts/sqlcipher-env.sh` before Go commands; it downloads, verifies and builds pinned SQLCipher. macOS packaging needs Xcode command line tools; Linux GUI checks need GTK/Python and Xvfb as installed in the Pages workflow.

`http://127.0.0.1:5173/?scenario=happy` is an in-memory demo in development only. Production ignores `scenario`. It neither runs agents nor proves pairing, TURN or Telegram storage work.

From the repository root:

```sh
source scripts/sqlcipher-env.sh
(cd miniapp && npm run typecheck && npm run lint && npm test && npm run build)
(cd relay && npm run typecheck && npm test)
(cd daemon && GOTOOLCHAIN=auto go vet ./... && GOTOOLCHAIN=auto go test -race ./...)
mkdir -p dist
(cd daemon && GOTOOLCHAIN=auto go build -o ../dist/agentik ./cmd/agentik)
./dist/agentik -version
```

For native packaging, follow [macOS instructions](desktop/macos/README.md) and the Linux jobs in [.github/workflows/miniapp-pages.yml](.github/workflows/miniapp-pages.yml). Do not label cross-compilation as a runtime test. Use isolated state for manual integration tests; do not point test daemons at a running user's data directory.

## Deployment through CI

Routine publication is through GitHub Actions, not a local `wrangler deploy` or manual Pages upload.

| Workflow | Trigger | Result |
| --- | --- | --- |
| [CI](.github/workflows/ci.yml) | Push to main, pull request, manual | Component validation |
| [Pages and downloads](.github/workflows/miniapp-pages.yml) | Push to main, manual | Web client, macOS apps, Linux packages/archives, checksums and attestations |
| [Deploy relay](.github/workflows/relay-deploy.yml) | Push to main affecting `relay/**` or that workflow; manual | Validated Worker and Durable Object migrations |

Pages publication and CI are separate workflows: verify both for the same commit. A successful build without a successful deployment is not a release. Desktop apps do not update themselves; install the verified new package separately. A README-only push does not deploy the relay.

### Private deployment bootstrap

1. Use a repository you control, enable Actions, and select GitHub Actions as the Pages publishing source. Review environment protections before the first deployment. The Pages workflow defaults to `/<repository>/`; set repository variable `MINIAPP_BASE` to `/` for a root/custom-domain deployment. `VITE_BASE` is a build-time asset path, not a relay URL.
2. In `relay/wrangler.jsonc`, set your Worker name and `RELAY_ID`. Keep the `DEVICE` and `TURN_BUDGET` bindings and migrations. Do not rewrite already-applied migrations. Ensure rate-limit namespace IDs do not collide with unrelated bindings in your account.
3. Add repository Actions secrets `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`. Use a token scoped to the intended account with the permissions needed to deploy that Worker and its bindings. Never reuse a broad personal token in public configuration. The workflow fails when these secrets are missing.
4. Configure TURN secrets on the Worker as described below. An initial CI deployment may be needed to create it; it is not operational until TURN configuration is complete.
5. Push the reviewed configuration to `main` or dispatch **Deploy relay**. Verify the run and request `https://YOUR-WORKER/health`; expect `status: ok` and your `RELAY_ID`. Health proves HTTP reachability, not TURN allocation or encrypted RPC.
6. Configure a Telegram bot through BotFather, with its Main Mini App pointing to your deployed HTTPS Pages URL. Use that bot's numeric ID in the daemon. Agentik validates Telegram signatures using the public validation mechanism; it does not need your bot token in the frontend or daemon. Keep the token private.
7. Start the daemon with your deployment parameters, for example:

```sh
./dist/agentik \
  -relay wss://YOUR-WORKER \
  -relay-id YOUR_RELAY_ID \
  -telegram-bot-id YOUR_NUMERIC_BOT_ID \
  -pair
```

Replace every placeholder first. Run this interactively without logging invitations. Invitations carry the relay URL, so the client learns it during pairing. The native desktop UI does not expose a custom bot-ID field: use the CLI for this setup or deliberately adapt the desktop launch configuration and ship it through your CI. Do not assume the public desktop's bot default matches your private bot.

### Worker TURN configuration

These are **Worker runtime secrets**, separate from the GitHub Actions deployment token:

- `TURN_ENDPOINT`: an HTTPS provider endpoint accepting GET and returning an ICE server array or `{ "iceServers": [...] }`.
- `TURN_TOKEN`: optional bearer token for that endpoint.
- Alternatively, `TURN_SERVERS`: a JSON ICE-server array, including `urls`, `username` and `credential`. It takes precedence over the endpoint. Static credentials need an explicit rotation plan.

At least one returned URL must support TURN over TLS (`turns:`). A generic Cloudflare TURN API endpoint is not automatically compatible with this Worker's GET-based provider adapter; check the provider's request contract. Direct daemon Cloudflare configuration uses the separate `-turn-key-id`/`-turn-token-file` path.

Use the Cloudflare dashboard's secret controls or authenticated interactive Wrangler secret input from `relay/`:

```sh
npx wrangler secret put TURN_ENDPOINT
npx wrangler secret put TURN_TOKEN
```

Only run commands for the selected provider mode and intended account/Worker. Paste secret values at the private prompt, never into shell arguments. Secret provisioning is a bootstrap operation; application code deployment remains in CI. Configure provider-side quotas and billing alerts as well: relay issuance limits do not cap actual TURN bandwidth cost.

### Release acceptance

Verify the deployed Mini App, relay and installed daemon versions belong to the intended release. Test a new pairing with local approval, reconnect with preserved trust, a harmless agent response, terminal input/output, and change collection using a disposable working directory. Test Wi-Fi and mobile data on real devices when claiming support for both. Also test revocation with a disposable pairing, not the user's only trusted device.

Report the commit and workflow URLs, verified artifact/version, tests actually executed and remaining platform/network gaps. Never claim real-device coverage from demo mode, unit tests or `/health` alone.

## Troubleshooting

| Symptom | Check and next action |
| --- | --- |
| No QR on ordinary startup | Expected. Choose New QR code; after approval the invitation is hidden. Check errors if manual generation stays blank. |
| `unknown phone` / not paired | Confirm this exact Telegram client has its own approved identity. Pair it explicitly; do not disable authentication. |
| SecureStorage error | Use a Telegram client with a working SecureStorage backend. Do not enable plaintext fallback. |
| Keychain / Secret Service error | Unlock the correct user's secure store and check its session. Do not delete the marker or generate replacement keys. |
| Connection failed on Wi-Fi or mobile | Check running daemon, relay registration, TURN credentials and TLS reachability. No direct ICE fallback exists. |
| Relay client departure before DataChannel opens | Compare installed version with CI; signaling closure alone is not proof the encrypted channel opened. Inspect final channel/Noise status. |
| Agent missing or authentication required | Check CLI discovery and authentication as the desktop user; inspect PATH differences. |
| Old UI or behavior after push | Verify Pages deployment finished and desktop package was replaced. Reopen the Mini App; a pushed commit is not an installed update. |
| History still occupies kilobytes | Schema and pairing metadata remain. Agent-owned histories and backups are separate. |
| Changes is empty | Confirm the chat's full working path and create a harmless test edit in a disposable directory before diagnosing collection. |

Do not include invitations, bot tokens, TURN credentials, private keys, provider credentials or chat content in diagnostic reports.
