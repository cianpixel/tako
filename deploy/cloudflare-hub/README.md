# Deploying Tako Hub (Portal, Signaling and Encrypted Relay)

[English](README.md) | [Tiếng Việt](README.vi.md)

Tako automatically tries authenticated LAN / Tailscale IP routes and local WebRTC host candidates for up to 800 ms, then switches to an encrypted WebSocket relay through the Hub. An explicit direct failure switches immediately, without a separate LAN grace period. External STUN and TURN servers are not used. Recovery reuses the last verified relay path without another direct trial, including after a failed recovery attempt. A changed browser network hint allows a fresh direct trial; manual connections reuse a recent relay success on the same network for five minutes. Normal recovery begins after 250 ms; repeated failed attempts retain backoff. These timings exclude signaling, encryption, API verification and PC UI download.

Both the Hub and PC must be updated for relay support. The browser verifies the PC's pinned Ed25519 identity over a fresh P-256 ECDH handshake, derives separate directional AES-256-GCM keys with HKDF-SHA256, and rejects modified or replayed ciphertext. Verification fails closed if the host key or required WebCrypto support is missing. The Hub sees connection metadata and ciphertext sizes, not terminal/file contents. Authorization still uses the existing account or paired-device credentials; end-to-end encryption does not replace Hub access control.

The Hub administrator can open **Relay settings** on the web portal after signing in with the bootstrap/password administrator account. GitHub users and QR-paired phones cannot change global policy. Settings are stored centrally in D1/SQLite, not browser storage:

- Automatic relay: on/off (default on).
- Connection timing: automatic; no administrator wait setting.
- Delivery: immediate; no batching timer or application ACK window.
- Queue limit: 1-16 MiB per endpoint/connection (default 4), shared across channels.

The encrypted handshake requires `flow_control: "socket-v1"`. Unsupported protocols are rejected.
The selected mode is covered by the PC signature and key derivation transcript.
Frames keep their order and are sent individually as soon as ready. The browser
only queues behind a congested socket: the soft cap is the smaller of 8 MiB and
`queue_limit_mib`; a 25 ms retry timer runs only while congestion lasts. A single
frame may cross that soft cap. Go writes block on the actual WebSocket/TCP writer
with an 8-second write deadline and a bounded producer queue. No per-frame relay
ACKs are emitted or awaited in this mode. TCP still handles reliable ordered delivery.

Changes apply to new connections. Existing relay sessions retain their negotiated policy until reconnecting; disabling relay blocks new handshakes. Both relay endpoints receive the Hub policy. The PC Remote panel displays the policy read-only and refreshes from the Hub on the approximately 25-second presence heartbeat.

With default settings, endpoints send immediately and bound their own queues
to 4 MiB. Oversized frames, queue overflow, congestion lasting eight seconds, and
interrupted connections fail instead of retaining unlimited endpoint buffers.
Cloudflare's WebSocket API manages its native server-side buffers; it does not
expose TCP drain or delivery acknowledgements to the Worker. The browser also caps pending ciphertext awaiting decryption at 64 MiB / 4096 frames,
independently of its send queue, to tolerate file-transfer bursts. The endpoint caps
do not constitute an end-to-end receiver-credit bound inside Cloudflare. The existing
recovery flow reconnects to the selected PC.

Cloudflare relay uses WebSocket Hibernation. No terminal data is written to D1 or Durable Object storage. Active relay consumes message and execution quotas; it is not unlimited on Free. File transfers also use the relay when direct connectivity is unavailable.

Validation:

```bash
pnpm --filter @tako/ui test:p2p
pnpm --filter @tako/ui test:relay
node --test deploy/cloudflare-hub/relay.test.mjs
go test -tags=p2p_network_tests ./internal/p2p
```

The Go relay integration test runs the actual TypeScript controller against a local Hub and authenticated PC bridges, with WebRTC unavailable. It requires Node and installed UI dependencies and checks a 6 MiB upload, 2 MiB terminal replay, immediate output, keyboard echo, and zero relay ACKs in either direction. The Cloudflare tests cover Durable Object routing and disconnect cleanup with mocked sockets; verify a real mobile carrier after deployment as well.

Choose Windows, Linux, Docker, or Cloudflare. Both the Go server and Cloudflare
implement `/api/hub/v1/*`. Botkeep is an example Linux host with a free option.

---

## Windows

From the repository root, install the pinned Go, Node and pnpm versions, then:

```powershell
pnpm install --frozen-lockfile
pnpm build:hub
.\tako-hub.exe --listen 127.0.0.1:8088 --db ./tako-hub-data/hub.sqlite
```

For remote access, place an HTTPS reverse proxy with WebSocket support in front
of the Hub, or use `--tls-cert` and `--tls-key` with a valid certificate.

## Linux and Botkeep

```sh
pnpm install --frozen-lockfile
pnpm build:hub:linux
chmod +x output/botkeep-linux-amd64/tako-hub
./output/botkeep-linux-amd64/tako-hub --listen 127.0.0.1:8088 --db ./data/hub.sqlite
```

This build targets Linux amd64. Run behind an HTTPS reverse proxy with WebSocket
support. For a free-hosting example, split uploads, startup and backups, see
the [Botkeep guide](../botkeep/README.md).

## Docker

From the repository root, build the Linux amd64 binary first, then the image:

```sh
pnpm install --frozen-lockfile
pnpm build:hub:linux
docker build -f deploy/docker/Dockerfile -t tako-hub .
docker volume create tako-hub-data
docker run -d --name tako-hub --restart unless-stopped -p 127.0.0.1:8088:8088 -v tako-hub-data:/data tako-hub
docker logs tako-hub
```

The image uses the Linux amd64 binary and a persistent SQLite volume. For remote
access, put an HTTPS reverse proxy with WebSocket support in front of port 8088.
Back up the volume while the Hub is stopped. The first start creates an admin
account and prints its generated password; alternatively set
`TAKO_HUB_ADMIN_USER` and `TAKO_HUB_ADMIN_PASSWORD` on first creation. Public
sign-up is initially locked. The same bootstrap behavior applies to the Go server
on Windows, Linux and Botkeep.

---

## Cloudflare Worker + D1 + Durable Objects

Cloudflare has a free tier with usage limits; relay traffic consumes quota. Check
the [current limits](https://developers.cloudflare.com/workers/platform/limits/)
and [pricing](https://developers.cloudflare.com/workers/platform/pricing/).

1. Build the Hub portal UI from the repo root:
   ```bash
   pnpm build:hub:ui
   ```
2. Create your local deployment configuration, then create the D1 SQLite database
   and apply `schema.sql`. On a fresh checkout, copy the example once; keep an
   existing `wrangler.toml` when updating:
   ```bash
   cd deploy/cloudflare-hub
   # Fresh checkout only:
   cp wrangler.example.toml wrangler.toml
   npx wrangler d1 create tako-hub-db
   # Replace the zero database_id in wrangler.toml with the returned ID.
   npx wrangler d1 execute tako-hub-db --remote --file=./schema.sql
   ```
   `wrangler.toml` is ignored by Git and holds your deployment's D1 binding.
   Commit only changes to `wrangler.example.toml`, keeping its database ID as
   `00000000-0000-0000-0000-000000000000`. Store credentials with
   `wrangler secret put`, not in either TOML file.
3. Set your initial admin password (or watch `npx wrangler tail` on first request to read the auto-generated 20-char password):
   ```bash
   npx wrangler secret put TAKO_HUB_ADMIN_PASSWORD
   ```
   *(Optional GitHub OAuth)*:
   ```bash
   npx wrangler secret put GITHUB_CLIENT_ID
   npx wrangler secret put GITHUB_CLIENT_SECRET
   npx wrangler secret put GITHUB_ALLOWED_USERS
   ```
4. Deploy:
   ```bash
   npx wrangler deploy
   ```

### Independent Hub and PC interface builds

- `apps/hub` builds only the connection portal and loader into `internal/hubembed/dist`.
- `apps/ui` builds the workspace into `internal/uiembed/dist` with `pnpm build:ui`.
- `packages/remote` contains the shared connection, pairing and encrypted transport code.
- Go Hub embeds only `hubembed`; Cloudflare uploads only that same Hub output.
- `pnpm build:hub` builds the portal and `tako-hub.exe` on Windows.

After verifying the PC connection, the portal loads that PC's manifest and runs its
entry in a same-origin iframe. PC scripts, lazy chunks, workers, fonts and media
are fetched over the authenticated connection. The portal never ships a fallback
workspace or requests the PC bundle before connecting. Cached hashed assets are
scoped to PC identity and build; every Hub tab owns a separate routing namespace.
A missing PC asset returns an error instead of falling back to a Hub asset.
Interface assets are downloaded completely before being handed to the module
loader or cached, with a 16 MiB per-asset cap and up to three attempts for
interrupted bodies or server errors. The portal tracks download progress rather
than failing every cold load at 20 seconds: it allows 30 seconds without progress,
up to two minutes overall. Initial and lazy UI failures expose Retry without
requiring the user to close the mobile app. Terminal streaming remains immediate.

Only Hub needs the Service Worker. Remote Hub access requires HTTPS (localhost
is supported for development). Insecure remote HTTP or a blocked Service Worker
shows a connection error instead of opening a bundled workspace. The selected PC
must remain connected even when its UI assets are cached. Updating the PC changes
its manifest/build without requiring a Hub deployment. Pairing storage keys remain
unchanged, so existing phones do not need to pair again.

### Pair once, automatic connection routes

Updated PC and browser builds reuse the existing Hub pairing for LAN, Tailscale,
WebRTC and encrypted Hub relay. No second LAN PIN or IP entry is required.
The Hub authorizes a short-lived, single-use direct-route grant bound to the
phone's ephemeral encryption key. The PC signs the candidate list; the browser
checks its pinned PC key and probes the encrypted PC API before selecting the
first working route. Losing attempts are closed. A network change reconnects
to the same host, preserving the existing workspace/terminal restoration state.

The PC opens a separate ephemeral listener exposing only this encrypted route
handshake, not an unauthenticated HTTP API. Hub signaling remains open as an
authorization lease, without carrying direct-route terminal traffic. Revoking a
paired phone closes its signaling lease and the corresponding direct, WebRTC
and relay sessions. Fresh automatic connections require the Hub to be reachable;
standalone LAN pairing remains available under Advanced for independent use.

Tailscale is optional. If installed and logged in, Tako connects directly to its
IP and the daemon port. No Serve command or configuration is required. The PC
only reads `tailscale serve status --json` in the background to discover an
existing HTTPS proxy pointing to Tako. It never enables, changes, or resets Serve.
IP routes do not wait for this discovery. Matching HTTPS routes remain available
as browser-compatibility fallbacks on subsequent route offers. The browser may ask once for local
network access; denied or unsupported local WebSockets fall back automatically.
