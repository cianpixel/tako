# Direct access through Tailscale HTTPS (optional)

[English](remote-tailscale-guide.en.md) | [Tiếng Việt](remote-tailscale-guide.md)

With the Hub, pair once and Tako automatically tries LAN, Tailscale IP and WebRTC before falling back to Hub relay. Tailscale Serve is not required for that Hub connection; see the [Hub guide](../../deploy/cloudflare-hub/README.md). The steps below are for direct access through the PC's HTTPS URL.

By default, Tako listens **only on `127.0.0.1`** and requires authentication for every connection, including localhost. The mobile PWA and Clipboard API require HTTPS with a valid certificate.

## Connect with Tailscale HTTPS

There is no need to open a router port, install a self-signed certificate or use a cloud relay.

1. Start the Tako daemon with the Tailscale domain trusted:

   ```powershell
   .\tako-cli.exe daemon start --trusted-origin "*.ts.net"
   ```

2. Enable the Tailscale HTTPS proxy to the daemon:

   ```powershell
   tailscale serve --bg http://127.0.0.1:47821
   ```

   Tailscale displays the PC's private HTTPS URL, for example `https://my-pc.tailnet-xxxx.ts.net`.

3. In Tako's desktop Remote/Pairing settings, or with `tako-cli remote pair`, create a six-digit pairing code. It expires after two minutes and can be used once. On a phone connected to the same tailnet, open the HTTPS URL, enter the code and device name, then connect. Optionally add the page to the home screen as a PWA.
4. To revoke access, use the desktop Remote/Pairing settings or `tako-cli remote revoke <device-id>`. This revokes the device token and its browser session.
