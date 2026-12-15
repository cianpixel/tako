# Tako desktop on Ubuntu

## Install the desktop package

On Ubuntu 24.04 or newer (amd64), download the `.deb` from GitHub Releases:

```sh
sudo apt install ./Tako-VERSION-linux-amd64.deb
```

Open Tako from the application menu or run `tako`. Remove the package with
`sudo apt remove tako`; the user data in `~/.tako` is kept.

## Run the release archive

The CI release archive targets Ubuntu 24.04 or newer on amd64. Install the
runtime libraries, extract the archive, and start the application:

```sh
sudo apt update
sudo apt install libgtk-4-1 libwebkitgtk-6.0-4 xdg-utils libglib2.0-bin
tar -xzf Tako-VERSION-linux-amd64.tar.gz
./tako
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

`pnpm package:linux` builds the Ubuntu `.deb` and the headless CLI archive
after the desktop build. It requires `dpkg-deb` and Linux amd64.

## Ubuntu server without a graphical desktop

Download the `Tako-VERSION-linux-amd64-cli.tar.gz` release archive. It contains
the CLI and the embedded workspace UI, and does not require GTK or WebKit.
Install it for your Linux user and start the workspace:

```sh
tar -xzf Tako-VERSION-linux-amd64-cli.tar.gz
mkdir -p ~/.local/bin
install -m 755 tako-cli ~/.local/bin/tako-cli
~/.local/bin/tako-cli
```

The command starts the daemon in the background when needed and prints a
one-time login URL on a headless server. Use `~/.local/bin/tako-cli daemon status`
or `~/.local/bin/tako-cli daemon stop` to manage it. Install agent CLIs such as
Codex separately on the server and authenticate them as the same user.

To open the server workspace from your computer, create an SSH tunnel on your
computer, keeping it open:

```sh
ssh -L 47821:127.0.0.1:47821 user@your-server
```

Open the URL printed by `tako-cli` in your computer's browser. Use
`~/.local/bin/tako-cli --print-url` to get a fresh URL. It contains a one-time login code;
keep it private. The daemon listens on loopback by default.

To run the daemon across logouts, a per-user systemd service can be created:

```sh
mkdir -p ~/.config/systemd/user
cat > ~/.config/systemd/user/tako-daemon.service <<EOF
[Unit]
Description=Tako daemon
After=network.target

[Service]
ExecStart=%h/.local/bin/tako-cli daemon start
Environment=PATH=%h/.local/bin:%h/.local/node/bin:/usr/local/bin:/usr/bin:/bin
Restart=on-failure
RestartSec=5

[Install]
WantedBy=default.target
EOF
systemctl --user daemon-reload
systemctl --user enable --now tako-daemon
```

Use `systemctl --user status tako-daemon` and `journalctl --user -u tako-daemon -f`
to inspect it. To keep the user service running when logged out, enable lingering
with `sudo loginctl enable-linger "$USER"`. If the daemon was started in the
foreground, stop it before starting the service. Add the directories containing
your agent executables to `Environment=PATH` if they are installed elsewhere.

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
