# Deploying Tako Hub (Portal, Signaling and Encrypted Relay)

Tako automatically tries authenticated LAN / Tailscale IP routes and local WebRTC host candidates. If direct setup fails or reaches the configured timeout, it uses an encrypted WebSocket relay through the Hub. External STUN and TURN servers are not used; saved custom ICE settings are ignored. Recovery of an existing relay connection retries relay immediately.

Both the Hub and PC must be updated for relay support. The browser verifies the PC's pinned Ed25519 identity over a fresh P-256 ECDH handshake, derives separate directional AES-256-GCM keys with HKDF-SHA256, and rejects modified or replayed ciphertext. Verification fails closed if the host key or required WebCrypto support is missing. The Hub sees connection metadata and ciphertext sizes, not terminal/file contents. Authorization still uses the existing account or paired-device credentials; end-to-end encryption does not replace Hub access control.

The Hub administrator can open **Relay settings** on the web portal after signing in with the bootstrap/password administrator account. GitHub users and QR-paired phones cannot change global policy. Settings are stored centrally in D1/SQLite, not browser storage:

- Automatic relay: on/off (default on).
- Direct-connection wait: 1-30 seconds (default 5).
- Batching window: 0-100 ms; zero sends writes separately (default 20).
- Queue limit: 1-16 MiB per endpoint/connection (default 4), shared across channels.
- Send window: 1-32 units of 64 KiB (default 8 = 512 KiB); legacy endpoints use a packet count.

Batching is a tradeoff between interaction delay and bulk throughput. Off removes
the batching delay but sends each write separately; it does not guarantee the
fastest loading. Small RPC requests and live terminal input/output bypass the batching timer at every setting,
without overtaking earlier queued writes. Channel setup/control frames flush promptly,
and full bulk batches flush without waiting for the timer. Both endpoints acknowledge
during bursts (compatible with legacy packet-window peers); sparse traffic uses a
16 ms delayed acknowledgement. The browser resumes transmission as soon as delivery
credits arrive, without a polling delay. Network RTT and message overhead still matter.
Start with 20 ms. A window of 16 instead of 8 can help
when bulk transfers are waiting on delivery credits, at the cost of more data in
flight. Raising the queue memory limit alone does not increase transfer speed.

Changes apply to new connections. Existing relay sessions retain their negotiated policy until reconnecting; disabling relay blocks new handshakes. Both relay endpoints receive the Hub policy. The PC Remote panel displays the policy read-only and refreshes from the Hub on the approximately 25-second presence heartbeat.

With default settings, relay batches output over a 20 ms window, bounds queues to 4 MiB per endpoint, and uses a 512 KiB byte budget for unacknowledged data. Cumulative delivery acknowledgements are public flow-control metadata; payload authentication remains end to end. Oversized frames, congestion, and interrupted connections fail instead of growing buffers indefinitely. The existing recovery flow reconnects to the selected PC.

Cloudflare relay uses WebSocket Hibernation. No terminal data is written to D1 or Durable Object storage. Active relay consumes message and execution quotas; it is not unlimited on Free. File transfers also use the relay when direct connectivity is unavailable.

Validation:

```bash
pnpm --filter @tako/ui test:p2p
pnpm --filter @tako/ui test:relay
node --test deploy/cloudflare-hub/relay.test.mjs
go test ./internal/p2p
```

The Go relay integration test runs the actual TypeScript controller against a local Hub and authenticated PC bridges, with WebRTC unavailable. It requires Node and installed UI dependencies and checks a 6 MiB upload, 2 MiB terminal replay, batched output, and keyboard echo. The Cloudflare tests cover Durable Object routing and disconnect cleanup with mocked sockets; verify a real mobile carrier after deployment as well.

You can deploy Tako Hub in **either** of two ways (both implement the exact same `/api/hub/v1/*` protocol):

---

## Option A: Self-Hosted Go Binary on any VPS / Docker (`tako-hub`)

1. Build UI + Hub binary:
   ```bash
   pnpm build:ui
   go build -o tako-hub ./cmd/tako-hub
   ```
2. Run on your VPS (behind Caddy / Nginx HTTPS):
   ```bash
   ./tako-hub --listen 127.0.0.1:8088 --db ./tako-hub-data/hub.sqlite
   ```
   On first startup, public sign-up is **locked** and `tako-hub` generates a random 20-character `admin` password printed to the console (or set `TAKO_HUB_ADMIN_USER` & `TAKO_HUB_ADMIN_PASSWORD` env vars).

---

## Option B: Serverless Cloudflare Worker + D1 + Durable Objects (`$0` idle cost)

1. Build the Tako UI once from the repo root:
   ```bash
   pnpm build:ui
   ```
2. Create the D1 SQLite database and apply `schema.sql`:
   ```bash
   cd deploy/cloudflare-hub
   npx wrangler d1 create tako-hub-db
   # Paste the returned database_id into wrangler.toml
   npx wrangler d1 execute tako-hub-db --remote --file=./schema.sql
   ```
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

### Relay delivery window

Updated PC and browser endpoints use `max_inflight` as 64 KiB units of
unacknowledged plaintext (default 8 = 512 KiB, capped by `queue_limit_mib`).
Each envelope has a minimum 1 KiB accounting charge so metadata stays bounded.
A single envelope larger than the window may go only when no other data is in flight.
Cumulative counter ACKs release exactly the acknowledged charges; duplicates do not release credit.
This is wire compatible with earlier peers, which still use a packet-count window.
Update both PC and browser for both directions to benefit. Sparse ACK delay is now 16 ms.
The queue is still bounded; this change does not remove overload or disconnect recovery.
`batch_ms=0` removes intentional batching waits. Nonzero batching also coalesces
already-queued RPC headers/body/end records without waiting when a control record is ready.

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
