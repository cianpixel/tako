# Deploying Tako Hub (Signaling + Portal)

Tako Hub only handles **account/QR authentication, Online/Offline host presence, and ~0.5s WebRTC SDP/ICE signaling**. Once connected, **100% of terminal, file, diff, image, and video traffic flows peer-to-peer (`RTCDataChannel` DTLS 1.3)** directly between your browser and your PC.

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
