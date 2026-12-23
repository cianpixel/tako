# Tako desktop on Ubuntu

## Install the desktop package

On Ubuntu 24.04 or newer (amd64), download the `.deb` from GitHub Releases:

```sh
sudo apt install ./Tako-VERSION-linux-amd64.deb
```

Open the desktop app from the application menu or run `tako`. Use `tako web`
for the web workspace and `tako serve` for the foreground server. Remove the package with
`sudo apt remove tako`; the user data in `~/.tako` is kept.

## Run the release archive

The CI release archive targets Ubuntu 24.04 or newer on amd64. Install the
runtime libraries, extract the archive, and start the application:

```sh
sudo apt update
sudo apt install libgtk-4-1 libwebkitgtk-6.0-4 xdg-utils libglib2.0-bin
tar -xzf Tako-VERSION-linux-amd64.tar.gz
./tako-desktop
```

## Build from source

Install Go 1.27.4, Node.js and pnpm at the versions specified in package.json.
On Ubuntu 24.04 or newer install the native build dependencies:

```sh
sudo apt update
sudo apt install build-essential pkg-config libgtk-4-dev libwebkitgtk-6.0-dev xdg-utils libglib2.0-bin
pnpm install --frozen-lockfile
pnpm build:desktop:linux
./output/linux-desktop/tako
```

`pnpm package:linux` builds the Ubuntu `.deb` and the headless server archive
after the desktop build. It requires `dpkg-deb` and Linux amd64.

## Ubuntu server without a graphical desktop

Install the server for your Linux user and start the workspace:

```sh
curl -fsSLo install.sh https://raw.githubusercontent.com/cianpixel/tako/main/install.sh
sh install.sh server
~/.local/bin/tako
```

The command starts the daemon in the background when needed and prints a
one-time login URL on a headless server. Use `~/.local/bin/tako daemon status`
or `~/.local/bin/tako daemon stop` to manage it. Install agent CLIs such as
Codex separately on the server and authenticate them as the same user.

To open the server workspace from your computer, create an SSH tunnel on your
computer, keeping it open:

```sh
ssh -L 47821:127.0.0.1:47821 user@your-server
```

Open the URL printed by `tako` in your computer's browser. Use
`~/.local/bin/tako --print-url` to get a fresh URL. It contains a one-time login code;
keep it private. The daemon listens on loopback by default.

To run the server automatically after reboot and across logouts, install its
systemd user service:

```sh
tako serve service install
tako serve service status
tako serve service uninstall
```

Installation enables lingering and may ask for administrator authentication.
It captures the current PATH and `TAKO_HOME`, if set. If another Tako daemon
is already running, the new service waits and takes over when it stops; existing
terminals are not interrupted during installation. An earlier manually created
Tako service is preserved. Uninstalling stops the service and its terminal
sessions; it keeps user data and the lingering setting. Logs are available via
`journalctl --user -u tako-daemon -f`.

Update the server with `tako update` or **Settings → Update and restart** in the
browser. The restart runs in an independent process, so updating from Tako's own
terminal works even though restarting closes active terminals. For systemd
installations the restart helper runs in a separate transient user service.
The browser reconnects when the new daemon is ready. Restart errors are recorded
in `~/.tako/update-restart.log` (or the configured `TAKO_HOME`); browser updates
also write `web-update.log` there. A first upgrade from an older release with
the restart bug should be run from an external SSH terminal.

The Linux regression test runs both update paths against a mocked release, with
an isolated user directory: `go test ./internal/takocli -run TestUpdateRestartsDetachedDaemon -v`.
It needs the default daemon port to be free and never installs over the real
user's Tako binary.

The tray requires a desktop that supports StatusNotifierItem, such as a GNOME
session with an AppIndicator extension. When no tray is available, closing the
window stops the daemon. Desktop notifications require a notification service
on the session D-Bus. Notification actions require a desktop notification
service that supports actions. The Windows updater is not available on Linux.
File clipboard integration requires `wl-clipboard` on Wayland or `xclip` on X11.
Opening an external terminal requires an installed terminal emulator.

If WSLg cannot initialise GPU rendering, run with software rendering:

```sh
LIBGL_ALWAYS_SOFTWARE=1 GSK_RENDERER=cairo WEBKIT_DISABLE_DMABUF_RENDERER=1 ./output/linux-desktop/tako
```
