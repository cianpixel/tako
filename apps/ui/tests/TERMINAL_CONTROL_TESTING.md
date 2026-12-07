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

Start `pnpm --filter @tako/ui dev --host 127.0.0.1 --port 5184`, then from the repository root:

```powershell
npx --yes --package @playwright/cli playwright-cli -s=control-check open http://127.0.0.1:5184/tests/fixtures/terminal-control.html
npx --yes --package @playwright/cli playwright-cli -s=control-check run-code --filename apps/ui/tests/terminalControl.browser.js
npx --yes --package @playwright/cli playwright-cli -s=control-check close
```

The browser check also verifies the internal xterm input marker used by the adapter.
Re-run it when upgrading xterm; the public onData event does not distinguish protocol
responses from user input. Backend reconnect/reclaim cases live in mobile_driver_test.go.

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
