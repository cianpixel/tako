# Independent Hub frontend checks

From the repository root:

```powershell
pnpm build:ui
pnpm build:hub
node --test apps/hub/tests/build.test.mjs
node --test apps/ui/tests/p2pSession.test.mjs apps/ui/tests/directRoutes.test.mjs apps/ui/tests/relayTransport.test.mjs apps/ui/tests/hubPairIdentity.test.mjs deploy/cloudflare-hub/relay.test.mjs
go test -race ./internal/hub ./internal/p2p ./internal/api
```

`build:hub` builds the Hub portal and Go binary; it never rebuilds the PC workspace.
The Hub Vite build rejects dependencies on workspace modules, xterm or Monaco.

Run `node --test apps/hub/tests/serviceWorkerRecovery.test.mjs apps/hub/tests/serviceWorkerClaim.test.mjs`
for activation recovery, the single-reload guard and same-origin top-level claim requests.
`serviceWorkerRecovery.browser.js` reproduces Chrome's activated-worker/no-controller
state with the DevTools bypass flag, turns off bypass, then uses the real PC loader
to reclaim the tab and prepare its interface without a reload. Persistent browser
policy blocks still produce an actionable error; HTTPS and the worker protocol
check remain required.

`workerBypass.browser.js` enables DevTools network bypass after a workspace has
loaded, then requests a lazy module. It checks the specific bypass error and
successful recovery after disabling bypass and pressing Retry. The diagnostic
uses an actual fetch intercepted by the worker, because controller/message probes
can still succeed while DevTools bypasses fetch handling.

For browser checks, run the UI Vite fixture server on 127.0.0.1:5184 and the Hub
Vite server on 127.0.0.1:5185. The `.browser.js` files export an async page function
for the same Playwright harness used by the UI fixtures. Start pages through
`browser.newContext()` so the host-UI check can open two tabs in one context.

Run `apps/ui/tests/hubPortal.browser.js`, `hubRelaySettings.browser.js`,
`hubSheets.browser.js`, `hubConnectionState.browser.js`, then this directory's
`hostUI.browser.js` and `pcWorkspace.browser.js`. The latter serves the actual
built workspace assets into a mock authenticated-PC bridge, without contacting
the user's daemon. It requires both builds to be present. The host-UI check covers
PC/build/tab isolation, lazy chunks, cache reuse, disconnected hosts, no fallback
to Hub assets, page reload and Service Worker restart.

`relayLoading.browser.js` adds cold-cache relay loading beyond the former
20-second deadline, an interrupted response body, a transient resume-chunk error,
and retrying a failed lazy import without restarting the browser. It uses a
separate page because it installs a Playwright clock. Run
`apps/ui/tests/workspaceError.browser.js` to verify the real React error boundary
keeps a failed resume import from leaving an empty workspace.

The Go relay interoperability test runs the actual TypeScript connection controller
through an authenticated Go Hub and PC, covering concurrent RPC, file upload,
terminal replay, keyboard input, pinned identity and encrypted socket flow.

`downloadProgress.browser.js` checks actual partial-body byte percentages, retry
accounting, mobile layout and cached re-entry. Startup sizes are taken from the
final built entry dependency graph; lazy editor files are not fetched for the
progress bar. Build tests and the Go asset test compare these totals with the
actual uncompressed bytes served by the PC.

`qrScanner.browser.js` uses a canvas-backed camera stream and actual QR images
to exercise decoding, rear-camera preferences, denied permissions and retry,
track cleanup, foreign-Hub rejection and one-time invite redemption with the
PC public key preserved. It runs on the Hub fixture server at port 5185.

`catalog.browser.js` exercises all five tabs with two mock authenticated PCs:
agents and needs-you filtering, retained filters, aggregate usage and computer
selection, bot creation/message, automation creation/manual run, and PC isolation.
The fixture mounts StrictMode, so effect cleanup is checked during development.

`go test -race ./internal/api -run TestMobile -count=1` covers persistent workload
definitions, per-bot serialization and native thread reuse, timezone recurrence,
missed-run grace, restart outcomes, queued/starting cancellation and standalone
automations owning hidden agent definitions. No paid provider request is executed
by these tests.
