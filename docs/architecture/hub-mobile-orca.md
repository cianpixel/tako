# Hub mobile parity with Orca

Reference checkout: `C:/Users/Example/Desktop/orca/mobile` (read 2026-12-07).
This is a behavioral port onto Tako's authenticated Go APIs and encrypted
transports; Orca's Expo runtime and wire protocol are not interchangeable.

## Source map

| Surface | Orca source | Required behavior |
| --- | --- | --- |
| Feed | `src/home/MobileHomeScreen.tsx`, `MobileHomeHostList.tsx`, `MobileHomeDesktopRow.tsx` | Retained tab/scroll state; grouped computers; long press actions; Android Back returns to Feed |
| Empty Feed | `src/home/MobileHomeEmptyState.tsx` | Scan and Paste are separate entry points; paste does not request camera |
| Scan | `app/pair-scan.tsx`, `src/pairing/pairing-visuals.tsx` | Direct camera entry; scan latch; stop camera behind input; bounded 25 s attempt; connecting/success/error; 450 ms success acknowledgement; auto-open paired PC |
| Paste | `src/components/sheets/TextInputModal.tsx` | Autofocus; trim; disabled empty Save; retained input on error; source-aware retry |
| Actions | `src/host-list-action-sheet-actions.ts` | Connect/reconnect; disconnect live lease; diagnostics; edit; destructive remove after dismissal |
| Sheets | `src/components/nav-bar/SheetHeader.tsx`, `src/components/sheets/ConfirmModal.tsx` | Centered one-row header; fixed actions; keyboard-safe content; dismiss lifecycle |
| Settings | `src/settings/settings-menu-screen.tsx`, `settings-screen-frame.tsx` | Grouped rows; push/back navigation; consistent list/header tokens |
| Download | `src/mobile-web-shell/presentation/ShellDownloadProgress.tsx`, `DownloadProgressBar.tsx` | Real bytes/total; host caption; cached build reuse; runtime readiness distinct from transfer |
| Tabs | `src/home/tabs/home-tabs.ts` | Feed, Bots, Agents, Usage, Automations; mounted tabs retain data and positions |
| Bots | `src/home/tabs/MobileHomeBotsTab.tsx`, `src/home/bots/home-bot-rows.ts` | Multi-PC data; needs-you first; stable sorting; groups/new bot; stale/offline distinction |
| Agents | `src/home/tabs/MobileHomeAgentsTab.tsx` | Activity rows across paired computers; filters/search; open existing agent rather than creating a tab |
| Usage | `src/home/tabs/MobileHomeUsageTab.tsx` | Aggregate totals; computer picker; provider/account quota windows; refresh |
| Automations | `src/home/tabs/MobileHomeAutomationsTab.tsx` | Computer ownership; schedule and enable state; create/edit/run; failures/outcome-unknown rather than assumed success |

The current reference scanner is full-bleed with a camera footer and Paste action;
it differs from the older screenshot's instructional page. Prefer the checked-in
mobile source when resolving that difference.

## Prepared PC connections

`apps/hub/src/hubConnections.ts` owns one headless authenticated transport per
Hub origin and PC identity. Feed/Agents/Bots/Usage and the selected workspace
reuse it, including concurrent initial requests and restoration of the last PC.
The workspace controller keeps its own Service Worker scope, UI manifest/cache,
pending RPC cancellation and terminal channels. Returning to Feed closes only
workspace requests/channels; removing the PC releases the shared transport too.

A transport with a successful response in the last five seconds can be reused
immediately. Older transports share a bounded health check; dead transports
recover once before promotion. Catalog lifecycle handlers probe on resume/online
and keep route availability separate from the Hub presence flag. Cards show
verified LAN, Tailscale, P2P or Relay, or Checking/Unavailable. Transport recovery
keeps the mounted workspace for an unchanged build and propagates state through
one subscription instead of starting another ICE/relay handshake.

`apps/ui/tests/p2pSession.test.mjs` exercises the actual shared controller/pool
with simulated RTC/relay channels: one handshake, simultaneous reads, stale and
silent sockets, recovery, identity rejection and independent cancellation.
`hubRouteReadiness.browser.js` verifies the phone card states in a real browser.

## PC workloads

Tako already has native session history, terminal activity, accounts and quota
APIs. The implementation adds PC-owned Bots and Automations services with
persistent definitions, execution and schedule APIs; an empty array must never
stand in for an unsupported endpoint. The Hub must not store PC credentials or
execute CLI jobs on its hosting server.

`internal/api/mobile_workloads.go` stores definitions and run leases in the PC
SQLite database. A daemon ticker advances RRULE schedules in their IANA timezone,
honors missed-run grace, queues messages per bot, limits concurrent work, and
records unknown outcomes after restart. Execution uses selected provider accounts
and the PC's authoritative permission settings. New-worktree runs use the existing
project worktree service. Workload PTYs are not auto-restored as desktop tabs.

This covers Tako's local Codex/Antigravity execution. Orca's SSH execution hosts,
shared bot access, third-party connectors and its entire onboarding catalog are
separate platform capabilities, not automatically supplied by matching tab names.

Cross-computer tab reads use separate authenticated transport clients without
loading workspace UI, taking terminal control, overwriting last-PC restoration,
or replacing the active workspace's Service Worker ownership.

## Verification requirements

- QR camera and raw paste share identity-pinned redemption and cancelable attempts.
- Closing/timeout cannot save a late response or reopen the PC; only one attempt runs.
- Paste entry never requests camera; cancel returns to its caller; errors retain code.
- Real video QR decoding, denied permissions, retry and camera track cleanup.
- Tab/back/scroll retention, offline/stale data, per-PC identity isolation.
- Agents and quotas use actual PC APIs. Bots/automation changes need backend tests
  for persistence, concurrent runs, restart, scheduling, permission propagation,
  offline responses and unknown mutation outcomes.
- Both independent UI builds, Go tests and Botkeep split-package verification.

## Implemented surfaces

- Five retained tabs, Orca's active/idle tab glyph paths, status badges and Feed
  active agents. Back returns from a tab to Feed. Computer actions expose the
  actual connection state, diagnostics and editing/removal.
- QR camera and independent paste entry, bounded/cancelable redemption,
  keyboard-safe sheets, permission recovery and automatic PC opening.
- Agents aggregate across PCs; provider resolution uses the same shared
  executable/account logic as desktop tabs. Selection opens the existing PTY or
  the existing native resume/account picker.
- Bots aggregate across PCs and route conversations to the owning PC. Selected
  computer views keep their drafts; messages are queued, stoppable and linked to
  retained output and the agent terminal.
- Usage totals across PCs with selected-PC account quotas and quota windows.
- Automations select provider/account/project or an existing bot, hourly/daily/
  weekly/custom RRULE, timezone, reuse policy, existing/new-worktree mode, grace,
  enable state, manual run, editing and removal.

The reference has more platform services than this repository: cross-user shared
bot groups and connector integrations are not implemented by these local-PC APIs.
Keep those distinctions explicit when reporting parity; the tab UI alone is not
proof of equivalent backend capabilities.
