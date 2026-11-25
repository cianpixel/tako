# TAKO — KẾ HOẠCH TRIỂN KHAI (IMPLEMENTATION PLAN)

**Tham chiếu:** [tako-spec-v1.1.md](./spec/tako-spec-v1.1.md) · [backend-design.md](./architecture/backend-design.md) · [frontend-design.md](./architecture/frontend-design.md)  
**Nguyên tắc:** Làm theo lát cắt dọc end-to-end (Vertical Slice), hoàn thiện **Terminal-first Codex P0** trước khi mở rộng Mobile/AGY/Chat UI.

---

## Phase 0 — Nghiên cứu & Spike khả thi (Bắt buộc)

**Mục tiêu Gate:** Chứng minh trên Windows thực tế: Go daemon (local auth + Origin check) → Windows ConPTY + Job Object → Codex CLI thật → Binary WebSocket → xterm.js; Pure-Go SQLite FTS5 đạt SLO trên 10.000 sessions; không orphan process.

- [x] **P0-1:** Probe môi trường Windows, toolchain (Node/pnpm/Git/WebView2), cài đặt Go stable. ([01-environment-and-codex-probe.md](./research/01-environment-and-codex-probe.md))
- [x] **P0-2:** Probe OpenAI Codex CLI (`codex-cli 0.171.0`), `codex login status`, `CODEX_HOME` isolation, schema rollout JSONL. ([01-environment-and-codex-probe.md](./research/01-environment-and-codex-probe.md))
- [x] **P0-3:** Probe Google Antigravity CLI (`agy 1.5.14`), ghi nhận capability state thực tế (`supported`/`unsupported`/`unknown`). ([02-antigravity-probe.md](./research/02-antigravity-probe.md))
- [x] **P0-4:** Spike **Go + Windows ConPTY + Windows Job Object + UTF-8**: chạy `powershell.exe` / `cmd.exe` & `codex --version`, kiểm chứng Ctrl+C, resize, Unicode tiếng Việt, và dọn sạch process tree khi đóng Job Object.
- [x] **P0-5:** Benchmark **Pure-Go SQLite + FTS5** (`modernc.org/sqlite`) với 10.000 sessions giả lập trên Windows (đo thời gian load trang đầu ≤ 1,5s và FTS5 p95 ≤ 300ms).
- [x] **P0-6:** Spike **Go daemon + Local Auth + Origin check + Binary WS + xterm.js** tối thiểu; đo RAM idle (mục tiêu ≤ 80 MB).
- [x] **P0-7:** Viết báo cáo [docs/research/03-conpty-sqlite-wails-spike.md](./research/03-conpty-sqlite-wails-spike.md) và các ADR (`001-sqlite-pure-go.md`, `002-windows-conpty-job-object.md`, `003-single-ui-wails-thin-wrapper.md`).

---

## Phase 1 — Go Daemon + Terminal-first Codex Vertical Slice (P0)

**Mục tiêu Gate:** Hai Codex account (`CODEX_HOME` độc lập) chạy song song; index native Codex history chỉ đọc + FTS5; Resume Account Picker hiện rõ `Acc cuối` và `Mặc định Workspace`; đóng browser không giết terminal; CLI độc lập hoạt động.

### 1A. Backend Core (Go Daemon)
- [x] **P1-BE-1:** Khởi tạo `go.mod`, cấu trúc `cmd/tako` và `internal/*`.
- [x] **P1-BE-2:** `internal/daemon`: Single-instance lock (Windows Named Mutex), `daemon.json` (Windows ACL current-user-only), graceful shutdown.
- [x] **P1-BE-3:** `internal/storage`: Pure-Go SQLite WAL + FTS5, migration framework + backup trước migration, tạo đủ 9 bảng cốt lõi P0–P1 (không tạo bảng P2).
- [x] **P1-BE-4:** `internal/auth`: Local token Bearer auth, `tako ui` one-time bootstrap code → `HttpOnly; SameSite=Strict` cookie, `POST /api/v1/ws-ticket` (TTL 30s), `Origin`/`Host` allowlist guard.
- [x] **P1-BE-5:** `internal/terminal/windows`: ConPTY + Windows Job Object (`KILL_ON_JOB_CLOSE`), UTF-8 init, ring buffer 2 MB, TUI redraw refresh, chính sách `controller`/`viewer` + takeover.
- [x] **P1-BE-6:** `internal/accounts` & `internal/providers/codex`: Probe Codex CLI, `Add Account` (tạo managed home tại `%LOCALAPPDATA%\tako\homes\codex\<id>` + chạy `codex login` trong PTY), `Import CODEX_HOME`, `codex login status` check.
- [x] **P1-BE-7:** `internal/projects`: Canonical path Windows, CRUD workspace, gắn `default_codex_account_id`, đọc Git branch/dirty status.
- [x] **P1-BE-8:** `internal/history`: Incremental JSONL parser (chịu file ghi dở & sharing violation), recursive `fsnotify` watcher trên Windows, FTS5 sync, lazy `GET /sessions/{id}/log`, và **Resume Resolution Engine** (`GET /sessions/{id}/resume-options` + `POST /sessions/{id}/resume`).
- [x] **P1-BE-9:** `internal/api` & `cmd/tako`: Toàn bộ REST endpoints P0, Binary WS `/terminals/{id}/stream`, Global WS `/events`, CLI (`daemon`, `ui`, `accounts`, `projects`, `terminal`, `history`, `sessions`) hỗ trợ `--json`.

### 1B. Frontend Core (`apps/ui` — React SPA nhúng `go:embed`)
- [x] **P1-FE-1:** Khởi tạo `apps/ui` (Vite + React + TypeScript + Tailwind CSS 4 + shadcn/ui + xterm.js + TanStack Query + Zustand).
- [x] **P1-FE-2:** `TerminalRegistry` (non-React singleton) + `XtermCanvas` + `TabBar` + đóng tab hỏi `Detach` vs `Kill` + `ControllerBanner` (`Take Control` / `Take Control & Fit`).
- [x] **P1-FE-3:** Top Bar (`ProjectPicker`, `WorkspaceDefaultAccountSelector`, `+ Shell`, `+ Codex v`) + Sidebar Projects/Accounts.
- [x] **P1-FE-4:** `HistoryPanel` (virtualized list, FTS5 search, bộ lọc Workspace/All/Account) + `SessionCard` (hiển thị rõ badge **`Last: <Account>`** và cảnh báo lệch `Workspace Default Account`).
- [x] **P1-FE-5:** `SessionDetailDrawer` + `LogViewer` (lazy load) + **`ResumeAccountModal`** (highlight rõ **`[Acc cuối (Last used)]`** và **`[Mặc định Workspace]`**, kiểm tra tương thích `CODEX_HOME`, pre-select native resume).
- [x] **P1-FE-6:** `AccountsView` (`Add Codex Account` qua terminal login, `Import CODEX_HOME`, kiểm tra trạng thái).
- [x] **P1-FE-7:** Build `apps/ui/dist` nhúng vào Go binary qua `go:embed` + chạy E2E/integration test P0 trên Windows.

---

## Phase 2 — Desktop Shell & UX Terminal Hoàn thiện

- [x] **P2-1:** Đóng gói Wails thin wrapper (`apps/desktop`): WebView2, native folder picker (`PickFolder`), auto-start daemon tách biệt, đóng cửa sổ không dừng daemon.
- [x] **P2-2:** Split panes (ngang/dọc tối đa 4 panes), Command Palette (`Ctrl+Shift+P`), keyboard shortcuts đảm bảo pass-through cho Codex CLI, dropdown `Start Codex v` chọn nhanh account, Global Events WS realtime.
- [x] **P2-3:** Khôi phục workspace/tabs đang chạy, tùy chọn mở trong Windows Terminal bên ngoài (`POST /api/v1/terminals/open-external`).

---

## Phase 3 — Mobile Remote Terminal (P1)

- [x] **P3-1:** Remote pairing (`pair/start`, `pair`, `devices`, revoke), Device Bearer Token (SHA-256 hash) + cookie gắn `device_id` + ACL.
- [x] **P3-2:** Tài liệu & hỗ trợ cấu hình **Tailscale HTTPS (`tailscale serve`)** ([remote-tailscale-guide.md](./security/remote-tailscale-guide.md)) + allowlist `Origin`/`Host`.
- [x] **P3-3:** Mobile PWA (`manifest.webmanifest`, `sw.js`), Bottom nav (Terminal mặc định), `MobileKeyToolbar`, màn hình nhập mã Pairing 6 số, reconnect + TUI redraw, `Take Control / Fit`.

---

## Phase 4 — Antigravity theo Capability Thực tế (P1)

- [x] **P4-1:** Kiểm chứng thực tế `agy 1.5.14`, `history.jsonl` (đọc chỉ đọc không xung đột lock với `conversation_summaries.db`), `agy --conversation`, và xác nhận `globalAccountSwitch = unsupported` ([02-antigravity-probe.md](./research/02-antigravity-probe.md)).
- [x] **P4-2:** Triển khai AGY read-only history indexer (`provider = 'antigravity'`), `agy --conversation` native resume, nút mở AGY CLI trong terminal và giữ khóa `globalAccountSwitch` bằng capability flags (không tạo control giả).

---

## Phase 5 — TUI, Handoff/Fork, Chat UI tùy chọn (P2) & Release

- [x] **P5-1:** Bubble Tea TUI (`tako tui` — [internal/tui/app.go](../internal/tui/app.go)) duyệt History/Projects/Accounts/Terminals và mở shell qua daemon.
- [x] **P5-2:** Context Handoff (migration v2 bảng `handoffs`, `POST /api/v1/sessions/{id}/handoff`, mở khóa lựa chọn `Context Handoff (Phiên mới)` trong `ResumeAccountModal` khi khác `CODEX_HOME`, phân biệt tuyệt đối với Native Resume).
- [ ] **P5-3:** Structured Chat UI (`live_tasks`) — giữ tùy chọn cho bản sau, đúng nguyên tắc Terminal-first.
- [x] **P5-4:** Security & integration test suite (`TestLocalAuthAndOriginGuard`, `TestResumeOptionsHighlightsLastAndWorkspaceDefault`, `TestRemotePairingAndRevocation`, `TestTerminalControllerViewerPolicy`, `TestGitWorktreeLifecycle`), single-binary build (`tako.exe` + `tako-desktop.exe`) và live Windows E2E smoke test.

---

## v1.2 — Pro Workspace, Git Worktrees & UX/UI Polish (Tham khảo Orca)

- [x] **V12-1 (BE Git Worktrees):** `internal/projects/worktrees.go` + API `GET/POST/DELETE /projects/{id}/worktrees`, `GET /projects/{id}/branches`, `PATCH /terminals/{id}` (rename tab), kèm test tự động `TestGitWorktreeLifecycle`.
- [x] **V12-2 (FE Unified Tree & Running Terminals):** `WorkspaceTreePanel` (`Project → Worktrees` + dirty count + quick Codex + **Running Terminals** re-attach 1 chạm) + `CreateWorktreeModal`.
- [x] **V12-3 (FE Launchpad, Pane Context Strip & History Filters):** `WorkspaceLaunchpad` (quick launch + 5 recent sessions), Pane Context Strip (CWD/Account/PID/Role), History provider filter chips (`All | Codex | Antigravity`), double-click rename tab.
- [x] **V12-4 (Mobile UX Polish):** Sửa đè header, ẩn Activity Rail trên mobile, đồng bộ `visualViewport` chống bàn phím ảo che terminal, vuốt tay cuộn cả normal & alt-screen TUI + `PgUp`/`PgDn`, lưu bền vững `device_token`.
