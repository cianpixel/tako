# Tako

[English](README.md) | [Tiếng Việt](README.vi.md)

![Tako desktop and mobile interfaces with simulated demo sessions](docs/assets/tako-desktop-mobile-agents.png)

A terminal-first workspace for AI coding agents. Manage projects,
Git worktrees, provider accounts and native session history, then connect from your
phone through Tako Hub.

Tako supports Windows and Ubuntu amd64 desktops.

Tako runs provider CLIs in real PTYs. The Go daemon owns terminal processes; the
desktop window and remote clients attach to those processes.

## Why I built Tako

I'm a fan of [Orca](https://github.com/stablyai/orca). It's a large project with
a substantial codebase, and as I customized it for my own needs, I found that
merging upstream updates and building installers took a long time on my modest
computer. When I started Tako, Orca also took around 10 seconds to start on my
machine. That was my experience at the time, not a benchmark for other devices
or versions.

I started Tako to make a smaller workspace that I could build, update, and adapt
to my own workflow more easily. It is a personal project inspired by an app I
enjoy using.

While Tako is still in development, I have used Orca's interface as a reference
and drawn on many of its features to save time and focus on Tako's core
functionality. I plan to revise these parts as the project develops, with
respect for Orca and its rights.

## What Tako does

- **Continue Codex sessions across accounts.** Resume an existing session with
  another Codex account while keeping its conversation history.
- **Import Codex accounts.** Add an existing account from a Codex home directory
  of your choice.
- **Connect your devices through your own Hub.** Deploy a Hub to manage devices,
  pair once, and let Tako choose an available connection automatically: a local
  network route, peer-to-peer, or relay.
- **Send multiple images from your phone.** Select and attach several images to
  a terminal session in one go.
- **Work with projects and terminals.** Manage folders and Git worktrees while
  the daemon keeps terminal processes running independently of the desktop window.

Tako is a personal project, so it still has rough edges, missing features, and
bugs. I can't polish everything on my own. Issues, feedback, fixes, and other
contributions are very welcome; see [CONTRIBUTING.md](CONTRIBUTING.md) to get
started.

## Quick install

These commands download the latest stable GitHub release and verify its SHA-256.
The release must contain the corresponding package; unreleased source changes
are not included.

On Linux, this command chooses the desktop package in a graphical session or
the server package over SSH or without a display. It requires `curl` and
installs `jq` if needed:

```sh
curl -fsSLo install.sh https://raw.githubusercontent.com/cianpixel/tako/main/install.sh && sh install.sh
```

The commands below select a specific mode, including Hub.

### Tako Hub on Ubuntu/Debian with systemd (amd64)

Requires `curl`; the script installs `jq` if it is missing.

```sh
curl -fsSLo install.sh https://raw.githubusercontent.com/cianpixel/tako/main/install.sh && sudo sh install.sh hub
```

The first installation prints the administrator username and password in the
terminal. Save them; reinstalling preserves the existing database and password.
Hub is installed at `/opt/tako-hub`, starts through systemd, and listens on
port 8088 by default. Use an HTTPS reverse proxy with WebSocket support for
remote access.

```sh
takohub service status
takohub service start
takohub service stop
takohub service restart
sudo journalctl -u tako-hub -f
```

Use `takohub service install` to enable the service and `takohub service uninstall`
to stop and remove it while preserving Hub data. Commands request sudo when needed.
Run `takohub update` to update the standard installation and restart its service.
For a Hub installed before the `takohub` command was added, update the Hub and
run `sudo ln -s /opt/tako-hub/tako-hub /usr/local/bin/takohub` once.

Sign in as administrator and open **Settings → Hub updates** to check for and
install subsequent Hub updates. An existing service installed in a different
location must be migrated manually.

### Tako desktop on Windows amd64

Paste this in PowerShell and approve the Windows administrator prompt:

```powershell
irm https://raw.githubusercontent.com/cianpixel/tako/main/install.ps1 -OutFile install.ps1 -ErrorAction Stop; powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\install.ps1
```

Open Tako from the Start menu. The installer also adds the `tako` command;
open a new PowerShell window and run `tako` or `tako serve`. The installer
handles the WebView2 runtime.

### Tako desktop on Ubuntu 24.04 or newer (amd64)

Requires `curl`; the script installs `jq` if it is missing.

```sh
curl -fsSLo install.sh https://raw.githubusercontent.com/cianpixel/tako/main/install.sh && sudo sh install.sh desktop
```

Open the desktop app from the application menu or run `tako`. Use `tako web`
for the web workspace and `tako serve` to run the server from a terminal.
Desktop updates download the `.deb` and open the system package installer; a
graphical application associated with `.deb` files is required.

### Tako on a headless Ubuntu server

```sh
curl -fsSLo install.sh https://raw.githubusercontent.com/cianpixel/tako/main/install.sh && sh install.sh server
```

This installs `tako` into `~/.local/bin` without GTK/WebKit or a service.
Re-running the installer restarts a running daemon to apply the new version;
active terminals will stop.
Run `tako update` to update the installed binary and restart a running daemon or
user service. Restarting stops active terminal sessions.
On a headless server installed in `~/.local/bin`, the local web workspace also
offers **Settings → Updates → Update and restart**. The browser may need a fresh
one-time login URL after the restart. If an update fails, inspect
`$TAKO_HOME/web-update.log` (or `~/.tako/web-update.log` by default).
Authenticated paired devices can also start this update through Hub; desktop
installations may require using the installer on the target computer.
Run `tako` for the web workspace or an SSH tunnel URL. If `~/.local/bin` was not
on PATH during installation, the installer configures it for new shell sessions
and prints the command to use it in the current shell. Use `tako serve` to
run the server in the foreground. To connect a headless server to your Hub, run
`tako remote hub link https://your-hub.example`, then open the printed approval
link on any device. Use `tako remote hub status` to inspect the connection.

Install and manage a systemd user service with:

```sh
tako serve service install
tako serve service status
tako serve service uninstall
```

Installation may request administrator access to enable lingering. See the
[Ubuntu guide](docs/ubuntu.md) for details.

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
| `pnpm build:all` | Desktop application and headless command in `output/cli/tako.exe` |
| `pnpm build:cli` | Headless command in `output/cli/tako.exe` |
| `pnpm build:desktop:linux` | Linux desktop binary; run on Ubuntu |
| `pnpm package:linux` | Ubuntu `.deb` and Linux headless CLI archive; run after the Linux desktop build |
| `pnpm build:ui` | PC workspace UI embedded in the daemon |
| `pnpm build:hub` | Independent Hub UI and Go server, `tako-hub.exe` |
| `pnpm build:hub:linux` | Linux amd64 Hub, startup script and systemd installer |

Desktop builds use cached UI, resources and installer inputs. `pnpm build:force`
bypasses the build cache. Bundled Microsoft ConPTY is the default; see
[runtime options](internal/conptyruntime/README.md) for system ConPTY builds.
Dependency verification and third-party notices are part of release packaging.

GitHub CI builds the Windows installer and Ubuntu amd64 desktop and CLI packages.
See the [Ubuntu guide](docs/ubuntu.md) for installation and headless server usage.

After installing the desktop app, open it from the Start menu or run `tako`.
To start the web workspace from PowerShell:

```powershell
tako web
```

The web command starts the daemon in the background when needed and opens the web
workspace. On a headless server it prints a one-time login URL and SSH tunnel
instructions. Use `tako --print-url` to print only the URL, or
`tako daemon status` and `tako daemon stop` to manage the daemon.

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
frontend server. See the [Hub deployment guide](deploy/cloudflare-hub/README.md)
for hosting, HTTPS and updates.

## Windows releases

Push an annotated `vX.Y.Z` tag whose version matches the root `package.json`.
The Windows CI workflow runs the checks, builds the installer, and publishes a
GitHub Release with `Tako-X.Y.Z-amd64-setup.exe` and the tag message as release
notes. When the same commit was pushed to `main`, the tag run waits for that
build and reuses its installer. If there is no successful build and unexpired
artifact, it builds and checks the tag itself. The in-app updater discovers the
release and verifies the asset digest.

To publish an existing tag after the workflow has been added to the default
branch, open **Actions → Build and verify → Run workflow**, enter the tag in
`release_tag`, and run it. The workflow checks out and builds that tag; it
does not replace an existing release. Leave the field empty to run CI without
publishing.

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
Windows and Ubuntu amd64 desktop builds are exercised by CI.

Tako is licensed under the [MIT License](LICENSE), copyright 2026 Cian.
Third-party components retain their respective licenses and notices, included
with packaged Windows installers. Remaining publication decisions are tracked
in the [publication checklist](docs/publication.md).
