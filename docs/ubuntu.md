# Tako desktop on Ubuntu

Install Go 1.27.4, Node.js and pnpm at the versions specified in package.json.
On Ubuntu 26.04 install the native build dependencies:

```sh
sudo apt update
sudo apt install build-essential pkg-config libgtk-4-dev libwebkitgtk-6.0-dev
pnpm install --frozen-lockfile
pnpm build:desktop:linux
./output/linux-desktop/tako
```

The tray requires a desktop that supports StatusNotifierItem, such as a GNOME
session with an AppIndicator extension. When no tray is available, closing the
window stops the daemon. Desktop notifications require a notification service
on the session D-Bus; opening the related terminal from a notification is not
yet supported. The Windows updater is not available on Linux.

If WSLg cannot initialise GPU rendering, run with software rendering:

```sh
LIBGL_ALWAYS_SOFTWARE=1 GSK_RENDERER=cairo WEBKIT_DISABLE_DMABUF_RENDERER=1 ./output/linux-desktop/tako
```
