Run the input classifier tests with:

```powershell
pnpm --filter @tako/ui exec node --test tests/terminalInput.test.mjs
```

Browser regression uses the actual TerminalView and pinned xterm with a simulated
terminal stream. It checks replay/query responses, deliberate typing/paste,
controller responses and repeated desktop take-back events. No live terminal is used.

`terminalStartup.browser.js` uses `fixtures/terminal-startup.html` to reproduce a
fresh xterm renderer inheriting the previous renderer's byte offset. Before the
fix, switching the fixture from a long Codex transcript to a short Antigravity
startup requests `after_seq` beyond the new output and leaves the view blank.
The test verifies full replay for a new renderer, rejection of late events from
retired sockets, and incremental replay when reconnecting the same renderer.

## Production-only Antigravity parser regression

Antigravity sends DECRQM mode queries before its banner (`CSI ? 2026 $ p`,
`CSI ? 2027 $ p`). The former Vite 6/Rollup/esbuild production pipeline produced
an unbound variable in xterm's `InputHandler.requestMode`, leaving a blank
terminal. Dev fixtures alone did not detect it. The app and Hub now use Vite 8
with Rolldown/Oxc and the original pinned xterm package, without a local xterm
patch. This regression must remain green when changing the build toolchain.

Build and serve the real production-minified TerminalView fixture:

```powershell
pnpm --filter @tako/ui test:terminal-production:build
pnpm --filter @tako/ui test:terminal-production:serve
```

Then run `terminalProduction.browser.js` with the same Playwright runner as the
other browser checks, on port 5186. It verifies private and ANSI mode queries,
startup text, later writes, parser callbacks and a resumed renderer without
uncaught page errors. It uses sanitized startup data, never host credentials or
a paid CLI prompt. Build output is confined to `output/terminal-production-test`.

`terminalResume.browser.js` dispatches foreground/background, restored-page and
online events against the actual TerminalView with a simulated socket. A healthy
stream must stay open, keep rendering arriving output while its ping is pending,
and coalesce duplicate resume signals into one probe. A silent stream must be
replaced after 2.5 seconds. Probes are JSON control messages, never PTY input,
and must not claim control. A pong reporting a missing output segment must also
trigger replay even though the socket is alive. The host marks queue overflows,
notifies the viewer with `output_gap`, and stops sending later live segments on
that subscriber, preserving a contiguous replay offset. A slow phone never
blocks the PTY or other subscribers (`TestSlowPhoneCannotStallPTYOrHideOutputGap`).
This simulates lifecycle transitions; physical Android
freezing, process eviction and carrier network changes still need device testing.

Start `pnpm --filter @tako/ui dev --host 127.0.0.1 --port 5184`, then from the repository root:

```powershell
npx --yes --package @playwright/cli playwright-cli -s=control-check open http://127.0.0.1:5184/tests/fixtures/terminal-control.html
npx --yes --package @playwright/cli playwright-cli -s=control-check run-code --filename apps/ui/tests/terminalControl.browser.js
npx --yes --package @playwright/cli playwright-cli -s=control-check close
```

The browser check also verifies the internal xterm input marker used by the adapter.
Re-run it when upgrading xterm; the public onData event does not distinguish protocol
responses from user input. Backend reconnect/reclaim cases live in mobile_driver_test.go.

`terminalRemoteScroll.browser.js` checks the actual TerminalView on desktop and
phone viewport sizes: truncated replay restores alternate-screen and mouse modes,
wheel/touch reports reach stdin in both legacy and SGR encoding, and 2,000 lines
of scrollback remain scrollable without growing DOM rows beyond the visible grid.
Remote browsers use the DOM text renderer; the native desktop bridge keeps WebGL.
Run with the same browser runner and port as `terminalControl.browser.js`.
Host regressions (`go test ./internal/terminal -run 'TestReplay|TestTruncated'`)
cover mode checkpoints at every byte boundary, reset sequences, ignored OSC/APC/DCS
payloads, and unchanged replay offsets and incremental reconnects. Both daemon and
embedded UI must be rebuilt; existing processes need a restart to load the fix.

`terminalAttachments.browser.js` selects two images through the actual mobile
file input and checks the upload/TerminalView path. A structured `attachment_paste`
control message preserves individual image frames and a separate trailing space,
with no Enter and one control claim for the entire selection. The PC consumes the
whole batch in stream order, pacing Windows paste frames by 500 ms before the
next image or separator; Unix retains immediate bracketed paste writes. Reclaim
and disconnect cancel pending writes. Run the payload checks with
`node --test apps/ui/tests/terminalAttachmentPaste.test.mjs` and host tests with
`go test ./internal/terminal -run TestAttachmentPaste`.

Actual Codex CLI 0.174.0 under bundled ConPTY reproduced the failure even with
two distinct bracketed frames in one write: Windows console input records lose
the framing and Codex's 60 ms idle paste detector merges both filenames. The
host-paced path produced `[Image #1]`, `[Image #2]` and graphics previews instead.
The opt-in `TestAttachmentCLIProbe` launches a separate installed CLI, pastes two
generated PNGs into its draft, checks both attachment labels, and never submits
a prompt. With Codex installed and signed in, run:

```powershell
$env:TAKO_ATTACHMENT_PROBE = '1'
go test -tags bundled_conpty ./internal/terminal -run '^TestAttachmentCLIProbe$' -v -count=1
Remove-Item Env:TAKO_ATTACHMENT_PROBE
```

This requires updating both the PC daemon and its embedded workspace UI; the
Hub relay transparently forwards the control message and needs no redeployment.

## Windows phantom transcript reproduction

An isolated Codex CLI 0.174.0 session under the system ConPTY on the development
PC reproduced this sequence:

1. Replaying an old `CSI 6 n` cursor query into a newly opened xterm generates
   `ESC[1;1R` (cursor position report at the initial grid origin).
2. Sending that report to the live PTY after the original query has completed
   produces an F3 key event in the system ConPTY. A separate console ReadKey
   probe confirmed `F3`, character 0, without modifiers.
3. Codex binds F3 to transcript search. Feeding only this report into the isolated
   session caused it to render `T R A N S C R I P T`, without any physical F3 press.
4. Subsequent Escape presses follow Codex's transcript/search/prompt browsing
   routing, which can leave the user switching between history screens.

The bundled ConPTY behaved differently in the same probe; it consumed this report.
Do not assume all Windows/runtime versions map stale replies identically. The fix
suppresses protocol replies from **both viewer and controller replay**, rather than
filtering F3 bytes (which would also break legitimate F3 input). Live controller
responses use a separate `terminal_response` JSON frame. On Windows the daemon
does not feed these replies into ConPTY's keyboard input, including replies that
arrive after replay has ended. Unix PTYs still receive live controller responses
without updating agent activity. Deliberate keyboard/paste input remains binary
stdin and is unchanged on either platform.

The late-reply regression exercises foreground/background color queries (OSC 10
and 11) together with CPR after `replay_end`. Previously those controller replies
were sent as binary stdin, producing visible `]10;rgb:…` / `]11;rgb:…` text or
phantom transcript keys on a slow relay. Run the host-side regression with:

```powershell
go test ./internal/terminal -run TestProtocolResponsesCannotBecomeConPTYKeysOrPromptText -count=1
```

References for the tested CLI version:
- [F3 transcript search binding](https://github.com/openai/codex/blob/rust-v0.174.0/codex-rs/tui/src/keymap.rs)
- [Transcript and Escape routing](https://github.com/openai/codex/blob/rust-v0.174.0/codex-rs/tui/src/app_backtrack/legacy_input.rs)


Startup scheduling regression: `deferredStartup.browser.js` uses the real lazy terminal wrapper and xterm with simulated transport. It checks that hidden unvisited tabs load no renderer or socket, the first visible replay produces a startup Performance mark, background work becomes eligible, and revisiting a tab preserves its renderer/socket. Run against the UI dev server on 5184, or replace that port with 5186 after `pnpm --filter @tako/ui test:terminal-production:build` and `test:terminal-production:serve`. Both this fixture and the AGY startup parser regression are included in the release-minified fixture build.

`diffFirstPaint.browser.js` exercises a full-height modified file with a long unchanged prefix and a delayed Monaco worker. It samples every visible animation frame, including frames after computation, and requires the change to be visible without the unchanged file header. It covers split/inline mode and editors initially mounted in a hidden tab. The surface waits for usable dimensions and two consecutive stable geometry samples before presentation. Run on 5184 (or replace with the running dev server port), or 5186 after the release-minified fixture build.

Host regressions: `go test ./internal/api -run TestStartup -race` checks parallel nonblocking capability probes; `go test ./internal/accounts -run TestStartup` checks default home registration without executing login status. Desktop `go test ./...` checks a warm bootstrap uses one health request and the one-time authenticated code exchange. `go test ./internal/api -run '^$' -bench BenchmarkAPIServerStartup` measures constructor overhead only.


`appStartupPerformance.browser.js` renders the full App with mocked PC APIs. It verifies all lazy modules warm even with closed mobile sidebars, terminal and Monaco are last, and code warming creates no terminal/editor/worker or file queries. It then switches to desktop, waits for inspector background activation and initial data, checks inactive panels stay hidden and opens Git/Checks. It runs against both the dev server (5184) and the release-minified fixture build (5186). `deferredStartup.browser.js` also mounts 30 background consumers to verify they share a single idle scheduling callback in an empty workspace. Backend history/usage correctness, cache expiry, explicit refresh, cancellation and concurrent quota/analytics behavior are covered by `internal/history/performance_test.go` and `internal/usage/cache_test.go`.

`inspectorActivation.browser.js` starts with a closed desktop inspector and checks all four tabs initialize without showing the sidebar, then verifies only one tab is visible/interactive, History input/DOM survives switches, and Checks pauses polling while hidden and resumes refresh when selected. It uses the same full-App fixture on dev (5184) or release-minified preview (5186).


`idlePrewarm.test.mjs` verifies sequential imports, yielding between imports, visibility/unmount cancellation, shared import promises, retry after a failed warm-up, and the timer fallback when requestIdleCallback is unavailable. The deferred-startup browser fixture verifies that the 2.5-second general background fallback does not permit speculative warming before terminal readiness.

`resumeActivation.browser.js` uses the full App fixture with `?resume=1`. It verifies the account picker mounts closed after startup (one disabled resume-options observer), does not fetch account compatibility or launch an agent, opens without loading its JS again, and returns to its mounted/closed state on dismissal. Run against dev on 5184 (or substitute the running dev port), or the release-minified fixture server on 5186.

`visibilityAndSessions.browser.js` checks the full App shares equivalent scoped session requests between the launchpad and History, defers hidden realtime invalidations, and catches up stale sessions once on return without refetching fresh Usage/health data. `editorIntent.browser.js` checks that image/code intent reuses automatically warmed modules without reading files, mounting an editor or starting workers. Both use the app-startup-performance fixture on 5184, or 5186 in the release-minified fixture build. Unit coverage in `sessionQueries.test.mjs` preserves actual server filters, `editorPrewarm.test.mjs` checks file classification, and `idlePrewarm.test.mjs` also verifies different panels share one speculative import slot.
