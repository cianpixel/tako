# Terminal links

Run the parser tests with `pnpm --filter @tako/ui test:terminal-links` and host
resolution tests with `go test ./internal/api -run TestResolveTerminalLink`.

For the browser checks, start Vite on port 5184:

```powershell
pnpm --filter @tako/ui exec vite --host 127.0.0.1 --port 5184
npx --yes --package @playwright/cli playwright-cli -s=links-check open http://127.0.0.1:5184/tests/fixtures/terminal-links.html
npx --yes --package @playwright/cli playwright-cli -s=links-check run-code --filename apps/ui/tests/terminalLinks.browser.js
npx --yes --package @playwright/cli playwright-cli -s=links-check close
```

The fixture mounts the real TerminalView and xterm; only host API and transport
are mocked. It checks URL/file menus, line/column callbacks, modifier and middle
clicks, selection, missing files, wrapped links, wide characters, OSC 7 cwd and
OSC 8 links, delayed host lookups, mouse-report suppression, normal CLI mouse
input, pane splitting, remote ownership, menu bounds, and emulated mobile taps.

Also verify on the desktop app: native browser, default file application,
Reveal in File Explorer, file editor navigation, and Explorer folder navigation.
For a physical Android device, verify taps and downloads through the live P2P
service worker. Browser emulation does not reproduce the Android keyboard or OS.

URLs use the system/browser window; Tako has no embedded browser or remote
localhost forwarding. File paths resolve on the terminal host, using OSC 7 cwd
when the shell supplies it and the terminal's startup cwd otherwise. Automatic
path probes reject network shares. The guarded xterm linkifier adapter follows
Orca's click-priming strategy and should be rechecked when upgrading xterm.
