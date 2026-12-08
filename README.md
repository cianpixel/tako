# Tako

A terminal-first workspace for AI coding agents, built for Windows. Manage projects,
Git worktrees, provider accounts and native session history, then connect from your
phone through Tako Hub.

Tako runs provider CLIs in real PTYs. The Go daemon owns terminal processes; the
desktop window and remote clients attach to those processes.

## Run from source

Use the Go version in [go.mod](go.mod), and the Node.js and pnpm versions pinned in
[package.json](package.json). The build scripts resolve the Wails v3 tools from
[apps/desktop/go.mod](apps/desktop/go.mod). Running the desktop application requires
WebView2. Install the provider CLIs you want to use separately.

```powershell
pnpm install --frozen-lockfile
pnpm dev
```

`pnpm dev` builds and opens the desktop application with the local UI development
server. `pnpm ui:dev` runs only that UI server.

## Build

| Command | Output |
| --- | --- |
| `pnpm build` | Desktop application, `tako.exe` |
| `pnpm build:win` | Desktop application and Windows installer; requires NSIS |
| `pnpm build:all` | Desktop application and optional `tako-cli.exe` |
| `pnpm build:cli` | Headless CLI, `tako-cli.exe` |
| `pnpm build:ui` | PC workspace UI embedded in the daemon |
| `pnpm build:hub` | Independent Hub UI and Go server, `tako-hub.exe` |
| `pnpm build:hub:botkeep` | Linux amd64 Hub and split upload packages |

Desktop builds use cached UI, resources and installer inputs. `pnpm build:force`
bypasses the build cache. Bundled Microsoft ConPTY is the default; see
[runtime options](internal/conptyruntime/README.md) for system ConPTY builds.
Dependency verification and third-party notices are part of release packaging.

GitHub CI runs `pnpm build:win` and uploads one
`Tako-<version>-<arch>-setup.exe` file with bundled ConPTY. Third-party notices
are included inside the installer; portable binaries and CLI packages are not uploaded.

Launch `tako.exe` for the desktop application. The optional CLI has separate
commands:

```powershell
.\tako-cli.exe daemon start
.\tako-cli.exe ui
# Or use the terminal interface:
.\tako-cli.exe tui
```

## Application version

Change only `version` in the root [package.json](package.json), then rebuild.
Go binaries embed that value at compile time, including direct `go build` commands.
Desktop builds generate the Windows file metadata from the same value and use it
for the installer version and filename. No version edits in Go or Windows metadata
files are required.

Use `X.Y.Z`, with each component between 0 and 65535, for compatibility with
Windows resource and installer versions. Private workspace package versions are
package metadata and do not control the application version.

## Hub and mobile access

The Hub portal and PC workspace are separate applications with separate builds.
The Hub downloads the workspace UI from the selected PC after connecting; rebuilding
the desktop UI does not require bundling it into the Hub.

Pair your phone from the desktop Remote settings. Connections try authenticated
direct routes and can fall back to an encrypted WebSocket relay through the Hub.
See the [connection and deployment guide](deploy/cloudflare-hub/README.md) for
transport details and limitations.

Run the full Hub locally on Windows:

```powershell
pnpm hub:start
pnpm hub:start -SkipBuild
pnpm hub:start -Listen 0.0.0.0:9092 -Db ./tako-hub-data/hub.sqlite
pnpm hub:start -Listen :8443 -TlsCert C:/certs/fullchain.pem -TlsKey C:/certs/privkey.pem
```

The default URL is `http://localhost:8088`; the default database is
`tako-hub-data/hub.sqlite`. The first start prints the generated administrator
password. Command arguments override `TAKO_HUB_LISTEN`, `TAKO_HUB_DB`,
`TAKO_HUB_TLS_CERT` and `TAKO_HUB_TLS_KEY`. `pnpm hub:dev` starts only the Hub
frontend server. See [Botkeep and aaPanel deployment](deploy/botkeep/README.md)
for hosting, HTTPS and updates.

## Repository layout

| Directory | Responsibility |
| --- | --- |
| `apps/desktop` | Wails desktop shell; separate Go module |
| `apps/ui` | React workspace UI for desktop and remote clients |
| `apps/hub` | Independent mobile Hub portal and connection loader |
| `cmd/tako` | Headless CLI and daemon entry point |
| `cmd/tako-hub` | Self-hosted Hub server |
| `internal` | Backend services and embedded frontend outputs |
| `deploy` | Cloudflare and self-hosted deployment files |
| `scripts` | Development, build and packaging tools |
| `third_party` | Pinned dependency sources, licenses and patches |

## Development and project status

Read [CONTRIBUTING.md](CONTRIBUTING.md) for checks and development conventions,
[SECURITY.md](SECURITY.md) for reporting sensitive issues, and the
[documentation index](docs/README.md) for architecture and testing guides.
Windows is the desktop build target exercised by CI; other platforms should not
be assumed to have equivalent desktop coverage.

The project is being prepared for public release. A source-code license has **not
been selected**. Third-party licenses and notices apply to their respective
components; they do not license Tako itself. Remaining publication decisions are
tracked in the [publication checklist](docs/publication.md).
