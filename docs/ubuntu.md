# Tako desktop on Ubuntu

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
