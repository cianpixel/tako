# Deploy Tako Hub Go on Botkeep / aaPanel

## Build commands (run in the repository root)

```sh
pnpm install --frozen-lockfile

# PC workspace UI only; not required for deploying the Hub.
pnpm build:ui

# Hub portal UI only.
pnpm build:hub:ui

# Hub UI + Go binary for the current machine (Windows: tako-hub.exe).
pnpm build:hub

# Hub UI + Linux amd64 binary + split files below 4 MB for Botkeep web uploads.
pnpm build:hub:botkeep

# Equivalent Linux packaging command.
pnpm build:hub:linux
```

The Linux commands work on Windows too. They set `GOOS=linux`, `GOARCH=amd64`
and `CGO_ENABLED=0` for the Go build subprocess only.

Outputs:

- `output/botkeep-linux-amd64/tako-hub`: Linux binary with Hub UI embedded.
- `output/botkeep-linux-amd64/tako-hub.gz`: compressed binary for SFTP.
- `output/botkeep-linux-amd64/start.sh`: starts the unpacked binary.
- `output/botkeep-web-upload/`: compressed parts and a generated `start.sh`
  that reconstructs the binary. Every file is below the web upload limit of 4 MB.

## Botkeep: upload and start

This package runs the compiled Linux amd64 Hub, including its portal UI.
No Go source, go.mod, Node.js or build step is needed on the hosting server.

1. Stop the server and upload **all files** from `output/botkeep-web-upload/`
   into the root of the server's Files directory. Keep names unchanged; do not
   upload the folder itself. No extraction on the panel is required.
2. Set the startup command to `sh ./start.sh`, replacing any `go run`,
   `go build` or `go mod` startup command.
3. Use the `SERVER_PORT` assigned by Botkeep. The script binds to all interfaces.
4. Start the server. On the first run, the console prints initial admin credentials.
   Alternatively, set `TAKO_HUB_ADMIN_USER` and `TAKO_HUB_ADMIN_PASSWORD` in
   Environment before the first start. Setting them later does not reset a user.
5. Configure an HTTPS address in Domains, routed to the assigned server port.
   Verify both login and a real PC relay connection; relay requires WebSockets.

Startup command:

```sh
sh ./start.sh
```

The generated script uses `gzip`, reconstructs the executable, and runs:

```sh
./tako-hub --listen "0.0.0.0:${SERVER_PORT}" --db ./data/hub.sqlite
```

`SERVER_PORT` is assigned by Botkeep. Do not hardcode an observed port such as
9092. A missing `go.mod` error means the panel is still trying to run Go source
instead of the compiled binary. If `SERVER_PORT` is missing, configure the
assigned port in Environment.

For SFTP uploads without the web limit, upload `tako-hub` and `start.sh` from
`output/botkeep-linux-amd64/` instead. Use the same startup command.

## HTTPS

In **Domains**, create an alias or add a custom domain, routed to the assigned
HTTP port. For custom domains, follow the DNS verification instructions shown
by Botkeep and wait for the certificate to become ready. Botkeep terminates
HTTPS while Go listens on internal HTTP. See
[Botkeep hosting documentation](https://botkeep.cloud/docs/hosting).

Open the HTTPS address and sign in. Configure this address as the Hub URL in
the PC app, then pair the phone with this Hub. Test a real relay connection:
loading the portal alone does not verify WebSocket forwarding.

## Updates and backups

The five-tab mobile Hub (Feed, Bots, Agents, Usage, Automations) also needs the
matching PC daemon for Bots, Automations and opening the selected agent. Rebuild
and restart the PC app with `pnpm dev`, or install a new `pnpm build:win` build.
Updating only the hosted Hub cannot add PC execution APIs. Pairing credentials
and the Hub `data/` directory remain valid across this update.

Bots and scheduled work run on the PC, using its selected provider account and
permission settings. Keep that PC and its daemon running for scheduled work;
the phone and Hub do not run CLI jobs. A schedule uses its configured timezone.
Work missed beyond its grace period is skipped, and interrupted runs after a
daemon restart show an unknown outcome rather than being automatically repeated.

Stop the Hub, replace the binary or **all** split files plus their matching
`start.sh`, and restart. Do not mix split files from different builds.
The generated script explicitly names its parts, so older extra parts are ignored.

Keep and back up `data/` across updates. It holds accounts, pairing information
and settings in SQLite. Stop the Hub before copying the database for backup.
Do not replace/delete this directory when uploading a newer binary.

If the runtime reports `Exec format error`, check the server CPU architecture;
this package targets x86-64 (amd64), not ARM64.

## VPS / aaPanel

Upload the Linux binary via SFTP. Run behind aaPanel's HTTPS reverse proxy:

```sh
chmod +x ./tako-hub
./tako-hub --listen 127.0.0.1:8088 --db ./data/hub.sqlite
```

Use a process supervisor or system service for automatic restarts. Route the
domain to `http://127.0.0.1:8088` and enable WebSocket forwarding.
For terminating HTTPS directly in Go, use the existing TLS flags instead:

```sh
./tako-hub --listen :8443 --db ./data/hub.sqlite \
  --tls-cert /path/to/fullchain.pem --tls-key /path/to/privkey.pem
```
