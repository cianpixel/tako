# TAKO — THIẾT KẾ CHI TIẾT BACKEND (BE)

**Phiên bản:** 1.0 · **Tham chiếu đặc tả:** [tako-spec-v1.1.md](../spec/tako-spec-v1.1.md) · **Thiết kế FE:** [frontend-design.md](./frontend-design.md)  
**Phạm vi:** Go Daemon (`tako`), SQLite WAL + FTS5, PTY Manager (ConPTY + Job Object), History Indexer, REST API, WebSocket Protocol và Bảo mật.

---

## 1. Kiến trúc Module Go Daemon

Toàn bộ backend đóng gói thành **một binary Go duy nhất (`tako`)**, nhúng sẵn Frontend SPA (`apps/ui/dist`) qua `go:embed`.

```text
internal/
├── daemon/          # Single-instance lock (Windows Named Mutex), daemon.json, graceful shutdown
├── config/          # Load/save cấu hình host, remote allowlist, paths
├── storage/         # SQLite WAL + FTS5 (Pure-Go ưu tiên), migrations, backup trước migrate
├── auth/            # Local token, one-time bootstrap code -> HttpOnly cookie, WS ticket, Origin/Host guard, Remote ACL
├── accounts/        # Quản lý account reference, CODEX_HOME isolation, status probe
├── projects/        # Workspace registry, path canonicalization (Windows/Unix), default account binding, Git status
├── history/         # Read-only incremental JSONL parser, recursive watcher, FTS5 sync, resume resolver
├── terminal/        # PTY manager, ring buffer, TUI redraw refresh, controller/viewer lease
│   ├── windows/     # ConPTY + Windows Job Object (KILL_ON_JOB_CLOSE) + UTF-8 init
│   └── unix/        # POSIX PTY (Phase sau)
├── providers/
│   ├── contract.go  # ProviderAdapter interface & CapabilityState (supported/unsupported/unknown)
│   ├── codex/       # Codex CLI probe, login PTY flow, native JSONL parser, resume command builder
│   └── antigravity/ # Capability-gated AGY adapter (global mutex switch ở Phase 4)
├── remote/          # Pairing code/QR, paired_devices, token rotation/revoke
└── api/             # HTTP router, JSON validation, REST handlers, WS endpoints, static UI server
```

---

## 2. Thiết kế Cơ sở dữ liệu (SQLite WAL + FTS5)

> **Nguyên tắc:** Không lưu token/credential thô của provider. Nhóm bảng P2 (`live_tasks`, `session_events_index`, `handoffs`) **không tạo ở Phase 1**.

### 2.1. Schema cốt lõi (P0–P1)

```sql
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

-- 1. Thông tin provider đã probe thực tế
CREATE TABLE providers (
    id                TEXT PRIMARY KEY,              -- 'codex' | 'antigravity'
    cli_path          TEXT,
    detected_version  TEXT,
    capabilities_json TEXT NOT NULL,                 -- map[string]('supported'|'unsupported'|'unknown')
    probed_at         TEXT NOT NULL
);

-- 2. Danh sách tài khoản (chỉ lưu reference, KHÔNG lưu secret)
CREATE TABLE accounts (
    id                TEXT PRIMARY KEY,              -- UUID
    provider          TEXT NOT NULL,                 -- 'codex' | 'antigravity'
    display_name      TEXT NOT NULL,                 -- VD: "Codex Work", "Codex Personal"
    home_path         TEXT,                          -- Canonical CODEX_HOME (NULL với AGY)
    source_type       TEXT NOT NULL,                 -- 'managed' (tạo bởi Tako) | 'imported'
    identity_label    TEXT,                          -- Email/org/account label nếu probe được an toàn
    status            TEXT NOT NULL DEFAULT 'unknown', -- 'ready'|'expired'|'unavailable'|'active'|'unknown'
    status_reason     TEXT,
    is_global_default INTEGER NOT NULL DEFAULT 0,    -- Acc mặc định toàn cục cho provider
    last_checked_at   TEXT,
    created_at        TEXT NOT NULL,
    updated_at        TEXT NOT NULL,
    UNIQUE(provider, home_path)
);

-- 3. Workspaces / Projects (có gắn account mặc định cho từng workspace)
CREATE TABLE projects (
    id                       TEXT PRIMARY KEY,       -- UUID
    name                     TEXT NOT NULL,
    canonical_path           TEXT NOT NULL UNIQUE,   -- Chuẩn hóa: c:\projects\game (lowercase drive, clean)
    display_path             TEXT NOT NULL,          -- Đường dẫn gốc đẹp để hiển thị: C:\Projects\Game
    default_codex_account_id TEXT REFERENCES accounts(id) ON DELETE SET NULL,
    default_shell            TEXT,                   -- 'pwsh' | 'powershell' | 'cmd' | NULL (auto)
    git_branch               TEXT,
    git_dirty                INTEGER DEFAULT 0,
    remote_allowed           INTEGER NOT NULL DEFAULT 1, -- Cho phép truy cập từ mobile remote
    last_opened_at           TEXT,
    created_at               TEXT NOT NULL,
    updated_at               TEXT NOT NULL
);

-- 4. Chỉ mục Native Sessions (read-only index từ file provider)
CREATE TABLE native_sessions (
    id                TEXT PRIMARY KEY,              -- Tako UUID
    provider          TEXT NOT NULL,                 -- 'codex' | 'antigravity'
    owner_account_id  TEXT REFERENCES accounts(id) ON DELETE SET NULL, -- Acc sở hữu CODEX_HOME chứa file
    last_account_id   TEXT REFERENCES accounts(id) ON DELETE SET NULL, -- Acc cuối cùng chạy/resume session này
    native_session_id TEXT NOT NULL,                 -- ID gốc của provider
    project_id        TEXT REFERENCES projects(id) ON DELETE SET NULL,
    raw_cwd           TEXT,
    title             TEXT NOT NULL,
    model             TEXT,
    turn_count        INTEGER NOT NULL DEFAULT 0,
    source_path       TEXT NOT NULL,
    source_mtime_ns   INTEGER NOT NULL DEFAULT 0,
    source_offset     INTEGER NOT NULL DEFAULT 0,    -- Byte offset đã parse tới
    availability      TEXT NOT NULL DEFAULT 'available', -- 'available'|'source_missing'|'archived'
    resumability      TEXT NOT NULL DEFAULT 'resumable', -- 'resumable'|'history_only'|'provider_unsupported'|'account_unavailable'
    resumability_note TEXT,
    created_at        TEXT NOT NULL,
    updated_at        TEXT NOT NULL,
    last_active_at    TEXT NOT NULL,
    UNIQUE(provider, owner_account_id, native_session_id)
);

CREATE INDEX idx_sessions_project_active ON native_sessions(project_id, last_active_at DESC);
CREATE INDEX idx_sessions_last_account   ON native_sessions(last_account_id, last_active_at DESC);
CREATE INDEX idx_sessions_provider       ON native_sessions(provider, last_active_at DESC);

-- 5. Preview hiển thị nhanh trên History list & drawer
CREATE TABLE session_previews (
    session_id               TEXT PRIMARY KEY REFERENCES native_sessions(id) ON DELETE CASCADE,
    first_prompt             TEXT,
    latest_user_prompt       TEXT,
    latest_assistant_preview TEXT,
    updated_at               TEXT NOT NULL
);

-- 6. FTS5 tìm kiếm toàn văn (có thể rebuild hoàn toàn từ file native)
CREATE VIRTUAL TABLE session_fts USING fts5(
    session_id UNINDEXED,
    title,
    first_prompt,
    latest_preview,
    searchable_text,
    tokenize = 'unicode61 remove_diacritics 2'
);

-- 7. Terminal sessions đang quản lý bởi daemon
CREATE TABLE terminal_sessions (
    id                   TEXT PRIMARY KEY,           -- UUID
    project_id           TEXT REFERENCES projects(id) ON DELETE SET NULL,
    account_id           TEXT REFERENCES accounts(id) ON DELETE SET NULL,
    resumed_session_id   TEXT REFERENCES native_sessions(id) ON DELETE SET NULL,
    title                TEXT NOT NULL,
    shell                TEXT NOT NULL,              -- 'pwsh' | 'powershell' | 'cmd'
    command              TEXT,                       -- NULL nếu shell thường, hoặc 'codex' / 'codex resume ...'
    cwd                  TEXT NOT NULL,
    cols                 INTEGER NOT NULL,
    rows                 INTEGER NOT NULL,
    pid                  INTEGER,
    status               TEXT NOT NULL,              -- 'running' | 'exited'
    exit_code            INTEGER,
    controller_client_id TEXT,                       -- Client ID đang giữ quyền ghi/resize
    created_at           TEXT NOT NULL,
    exited_at            TEXT
);

-- 8. Thiết bị mobile đã pair (P1)
CREATE TABLE paired_devices (
    id            TEXT PRIMARY KEY,
    device_name   TEXT NOT NULL,
    token_hash    TEXT NOT NULL UNIQUE,              -- SHA-256 hash của device bearer token
    permissions   TEXT NOT NULL,                     -- JSON ACL: ["terminal:rw","history:r","accounts:r"]
    last_seen_at  TEXT,
    revoked_at    TEXT,
    created_at    TEXT NOT NULL
);

-- 9. Cấu hình & Migrations
CREATE TABLE settings (
    key        TEXT PRIMARY KEY,
    value_json TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE schema_migrations (
    version    INTEGER PRIMARY KEY,
    applied_at TEXT NOT NULL
);
```

### 2.2. Ghi chú quan trọng về `owner_account_id` vs `last_account_id`

- Khi indexer quét thấy một session trong `CODEX_HOME` của Account A, cả `owner_account_id` và `last_account_id` mặc định là Account A.
- Khi người dùng mở resume thành công bằng một account nào đó qua Tako, daemon cập nhật `last_account_id` và `last_active_at`.
- Tách riêng 2 cột giúp BE luôn biết:
  1. File session thực sự nằm ở home của account nào (`owner_account_id` — điều kiện để **Native Resume**).
  2. Account nào là **acc cuối cùng** người dùng đã làm việc trên session đó (`last_account_id` — hiển thị badge `Last: ...` trên History và highlight trong Resume Dialog).

---

## 3. Nghiệp vụ cốt lõi & State Machine

### 3.1. Resume Resolution Engine (Tính toán lựa chọn Account khi bấm Resume)

Thay vì để FE tự suy đoán account nào resume được, BE cung cấp endpoint chuyên biệt **`GET /api/v1/sessions/{id}/resume-options`**.

**Thuật toán xử lý ở BE:**
1. Tra cứu `native_sessions` theo `{id}`, kiểm tra file `source_path` còn tồn tại trên đĩa không.
2. Tra cứu `project` tương ứng (hoặc `project_id` đang mở trên UI truyền qua query `?workspace_project_id=...`) để lấy `default_codex_account_id` (**Workspace Default Account**).
3. Lấy toàn bộ danh sách `accounts` cùng `provider`.
4. Với từng account, đánh giá khả năng tương thích:
   - **Trường hợp 1 (`account.id == session.owner_account_id` và `account.status == 'ready'` và `file exists`):**
     - `mode = "native_resume"`
     - `recommended = true`
     - `reason = "Trùng CODEX_HOME gốc của session — hỗ trợ Native Resume nguyên bản."`
   - **Trường hợp 2 (`account.id == session.owner_account_id` nhưng `account.status != 'ready'`):**
     - `mode = "account_action_required"`
     - `reason = "Account gốc đang hết hạn hoặc không khả dụng. Cần kiểm tra/đăng nhập lại trước khi Native Resume."`
   - **Trường hợp 3 (`account.id != session.owner_account_id`):**
     - Với Codex (khác `CODEX_HOME`):
       - Nếu P2 Handoff đã bật: `mode = "handoff_only"`, `reason = "Khác CODEX_HOME gốc — không thể Native Resume xuyên home, chỉ hỗ trợ Context Handoff (tạo phiên mới kèm ngữ cảnh)."`
       - Ở P0–P1 (chưa có Handoff): `mode = "incompatible"`, `reason = "Khác CODEX_HOME gốc — không thể Native Resume bằng account này (Handoff sẽ có ở P2)."`
5. Gắn 2 cờ định danh rõ ràng trên từng candidate:
   - `is_last_used`: `account.id == session.last_account_id`
   - `is_workspace_default`: `account.id == workspace.default_codex_account_id`
6. Trả về thêm `mismatch_warning: bool` nếu `last_account_id != workspace.default_codex_account_id` (để FE hiển thị cảnh báo trực quan ngay trong dialog).

### 3.2. PTY Manager & Chính sách Multi-Client (Controller / Viewer)

Mỗi `ManagedTerminal` chạy trong bộ nhớ Go daemon gồm:
- `ptyHandle` (ConPTY + Windows Job Object handle).
- `ringBuf`: circular byte buffer cố định (mặc định **2 MB** / terminal) kèm `baseSeq` và `currentSeq` (monotonic byte offset).
- `clients`: map `clientID -> ClientConn` (`role: 'controller' | 'viewer'`, buffered outbound channel có backpressure — nếu client chậm quá ngưỡng thì ngắt client đó thay vì block PTY).
- `controllerID`: ID của client duy nhất được phép ghi stdin và gửi `resize`.

**Luồng chuyển quyền & Resize:**
1. Client mở terminal mới mặc định trở thành `controller`.
2. Client thứ 2 attach vào cùng `terminal_id` mặc định vào chế độ `viewer` (chỉ nhận output, **không gửi resize**).
3. Nếu `controller` hiện tại ngắt kết nối (đóng tab/rớt mạng), `controllerID` chuyển về `""` (không tự động nhường cho viewer trừ khi viewer chủ động bấm **Take Control**, tránh Mobile đột ngột làm co kích thước PTY khi Desktop vừa F5).
4. Khi client gọi `POST /api/v1/terminals/{id}/control` với `{ "fit_cols": 80, "fit_rows": 24 }` (tùy chọn `fit`):
   - Daemon cập nhật `controllerID = clientID`.
   - Nếu client yêu cầu `fit`, daemon gọi `pty.Resize(cols, rows)`.
   - Broadcast event `terminal.control_changed` cho mọi client đang attach.
5. **TUI Redraw khi Reconnect:** Sau khi gửi xong phần replay từ `ringBuf`, nếu client gửi cờ `request_redraw=true` (khi vừa attach/reconnect), daemon kích hoạt nhẹ ConPTY resize refresh (nếu client là `controller` hoặc PTY đang rảnh) để TUI toàn màn hình vẽ lại sạch sẽ.

### 3.3. Daemon Lifecycle, Discovery & Auth

- **Single-instance (Windows):** Tạo Named Mutex `Global\TakoDaemon_<UserSID>` (hoặc `Local\TakoDaemon`). Nếu đã tồn tại, trả lỗi rõ kèm PID đang chạy.
- **File `daemon.json`** tại `%LOCALAPPDATA%\tako\daemon.json` (Windows ACL chỉ cấp quyền cho current user):
  ```json
  {
    "pid": 14820,
    "addr": "127.0.0.1:47821",
    "version": "0.1.0",
    "local_token": "<64-hex-random>",
    "started_at": "2026-11-23T11:30:00+07:00"
  }
  ```
- **Xác thực 3 lớp:**
  1. **Origin & Host Guard:** Mọi HTTP/WS request phải có `Host` thuộc `127.0.0.1:<port>`, `localhost:<port>` hoặc remote domain đã cấu hình (vd `*.ts.net`). Mọi request có `Origin` phải khớp allowlist.
  2. **Không miễn auth theo IP:** Không bao giờ bỏ qua auth chỉ vì `RemoteAddr` là `127.0.0.1`.
  3. **Credential chấp nhận:**
     - `Authorization: Bearer <local_token | remote_device_token>` (dùng cho CLI, Wails, API automation).
     - Cookie `tako_session` (`HttpOnly; SameSite=Strict; Path=/`) sinh ra từ **one-time bootstrap code** của lệnh `tako ui` hoặc luồng remote pairing (dùng cho Browser / PWA).
     - WebSocket trên browser: xác thực bằng `tako_session` cookie + `Origin` check, hoặc query `?ticket=<one-time-30s-ticket>` lấy từ `POST /api/v1/ws-ticket`.

---

## 4. Hợp đồng REST API (P0–P1)

**Quy ước chung:**
- Content-Type: `application/json; charset=utf-8`
- Format lỗi thống nhất:
  ```json
  {
    "error": {
      "code": "RESUME_ACCOUNT_MISMATCH",
      "message": "Account đã chọn không khớp CODEX_HOME gốc của session.",
      "details": { "owner_account_id": "acc_1", "selected_account_id": "acc_2" }
    }
  }
  ```

### 4.1. System & Auth

| Method | Endpoint | Mô tả |
|---|---|---|
| `GET` | `/api/v1/health` | Trạng thái daemon (`version`, `uptime_sec`, `active_terminals`). |
| `GET` | `/api/v1/capabilities` | Trả về bảng capability đã probe của `codex` và `antigravity` (`supported`/`unsupported`/`unknown`). |
| `POST` | `/api/v1/auth/bootstrap` | Đổi `one_time_code` (từ `tako ui`) lấy cookie `HttpOnly; SameSite=Strict`. |
| `POST` | `/api/v1/ws-ticket` | Cấp ticket ngắn hạn (TTL 30s, dùng 1 lần) để mở WebSocket từ trình duyệt. |

### 4.2. Accounts

| Method | Endpoint | Request / Response chính |
|---|---|---|
| `GET` | `/api/v1/accounts` | Danh sách account kèm `status`, `home_path`, `identity_label`, `is_global_default`, `active_terminal_count`. |
| `POST` | `/api/v1/accounts/codex` | `{ "display_name": "Work" }` → Tạo `CODEX_HOME` mới + mở 1 terminal PTY chạy `codex login`, trả về `{ account, login_terminal_id }`. |
| `POST` | `/api/v1/accounts/codex/import` | `{ "display_name": "Personal", "home_path": "C:\\Users\\Me\\.codex" }` → Validate thư mục tồn tại, không sửa file gốc, kích hoạt index. |
| `PATCH` | `/api/v1/accounts/{id}` | Đổi `display_name`, đặt `is_global_default`. |
| `POST` | `/api/v1/accounts/{id}/check` | Probe lại trạng thái login/tồn tại của home. |
| `DELETE` | `/api/v1/accounts/{id}` | Gỡ account khỏi registry Tako (`?delete_home=false` mặc định, không xóa thư mục gốc). |
| `POST` | `/api/v1/accounts/antigravity/switch` | *(P1, capability-gated)* Global mutex switch + kiểm tra tiến trình chạy + verify/rollback. |

### 4.3. Projects / Workspaces

| Method | Endpoint | Request / Response chính |
|---|---|---|
| `GET` | `/api/v1/projects` | Danh sách workspace kèm `default_codex_account`, `git_branch`, `active_terminal_count`, `session_count`, `last_active_at`. |
| `POST` | `/api/v1/projects` | `{ "path": "C:\\Projects\\Game", "name": "Game", "default_codex_account_id": "acc_1" }`. |
| `PATCH` | `/api/v1/projects/{id}` | Cập nhật `name`, `default_codex_account_id` (**gán acc mặc định cho workspace**), `default_shell`, `remote_allowed`. |
| `DELETE` | `/api/v1/projects/{id}` | Gỡ workspace khỏi danh sách (không xóa thư mục trên đĩa). |
| `GET` | `/api/v1/projects/{id}/worktrees` | Liệt kê Git worktrees (`git worktree list --porcelain`) kèm `branch`, `head`, `is_main`, `dirty_count`. |
| `POST` | `/api/v1/projects/{id}/worktrees` | Tạo Git worktree mới (`git worktree add -b <branch> <path> [base]`) dưới `.tako-worktrees/` cạnh repo. |
| `DELETE` | `/api/v1/projects/{id}/worktrees` | Xóa worktree an toàn (`git worktree remove`, chặn `409 WORKTREE_DIRTY` nếu có file chưa commit trừ khi `force=true`). |
| `POST` | `/api/v1/projects/{id}/worktrees/removal-check` | Kiểm tra trước khi dừng terminal/xóa; trả `requires_force` và `reason` nếu có thay đổi, file ignored cần giữ, lock hoặc submodule. Không sửa Git hay filesystem. |
| `GET` | `/api/v1/projects/{id}/branches` | Danh sách nhánh cục bộ phục vụ chọn base branch khi tạo worktree. |
| `GET/PUT` | `/api/v1/worktree-settings` | Host-owned directory layout, preparation limit, base refresh and cumulative copy budgets. |
| `GET/PUT` | `/api/v1/projects/{id}/worktree-options` | Project path/layout override and resolved `workspace_root`. |
| `POST` | `/api/v1/projects/{id}/worktrees/prepare` | Optional `{base_branch}` selects which checkout to prefetch and prepare. |

Worktree mutations are serialized per canonical Git common directory, including
prepared checkouts and project removal. Linked project entries share that gate;
other repositories remain parallel, and cancelled requests can stop waiting.
Removal requires both Git registration and a reciprocal `.git`/admin `gitdir`
identity. Unregistered folders are refused even under `.tako-worktrees`; Git
removal failures never trigger a recursive filesystem deletion fallback.

Non-forced removal compares ignored files with the main project checkout before
deleting. Identical copies and regenerable dependency/cache directories
(`node_modules`, `.venv`, `__pycache__`) are tolerated. Unique or edited ignored
files require explicit force confirmation. Failed Git probes, exhausted scan
budgets (8 seconds, 2,000 entries, 64 MiB compared bytes) and unsafe paths fail
closed. The UI performs a preflight before stopping terminals; the deletion
endpoint repeats its checks afterward.

Detached commits without a durable branch/tag/remote reference are pinned before
removal to `tako-recovery/detached-<UUID>`, including a missing checkout whose
HEAD still exists in Git registration. Failure to create this branch cancels
removal. The result includes `preserved_branch` and the UI reports its name.

Settings → General → Git worktrees stores global options in `worktree_settings`
and project overrides in `worktree_paths.<projectID>` on the executing daemon.
Remote Hub clients edit that PC's settings; paths are never interpreted on the
phone or Hub server. New installations default to `~/tako/workspaces/<repo>/<branch>`, with folder-per-project enabled and local base fast-forward disabled. Persisted directories and existing checkouts stay in place.
Custom roots accept absolute, repo-relative and `~/` paths, with optional repo
nesting. Existing worktrees are not moved. Git admin markers preserve Tako
ownership when a custom location is used, so the sidebar keeps showing them.

Preparation reservations are keyed by project, root and base ref, with a
host-wide maximum of 3 (configurable 0–3), coalesced requests, exclusive claims,
LRU eviction and cancellation on project removal/config changes. Eviction only
deletes verified, clean Tako preparation checkouts; unexpected edits survive.
Background adds disable Git checkout hooks. Creating a workspace can consume
a ready checkout at the requested root or use ordinary Git add when none is
available. Fetch is attempted in background prefetch with a 5-second deadline
and a 30-second request cache; foreground creation uses cached refs.

Base refresh fast-forwards only when the local commit is an ancestor of its
upstream. An unoccupied branch uses compare-and-swap `update-ref`; a clean
checked-out base uses `merge --ff-only` without hooks/autostash or ignored-file
overwrite. Dirty bases remain unchanged while the new checkout can use the
cached upstream commit; diverged/local-only bases retain their local commit.
The creation response reports `base_refresh` when a decision needs explanation.

Include materialization measures entries before copying, with a cumulative
default budget of 2 GiB / 50,000 entries / 30 seconds. Refused entries do not
consume the copy budget, but traversal has a separate finite budget. Symlink
copying is refused to avoid loops/escapes; explicitly shared directories use
links. Each include entry is staged inside the new checkout before publication;
existing destinations are preserved and failures/cancellation clean up owned
staging files. Responses expose `copy_report` and `warnings`, shown by the UI.
Windows junction creation uses the native reparse-point API, without a shell.

For WSL UNC repositories, worktree Git commands run through the same distro's
`wsl.exe --distribution ... --exec git`, with path translation in both directions.
Linux absolute roots stay in that distro; Windows absolute roots mirror under
its home directory. Shared links run `ln -s` inside WSL. This is worktree Git/path
routing, not an SSH host implementation or an agent/account migration to WSL.
Workspace identity preserves Linux/WSL path case and normalizes the two WSL UNC
aliases; native Windows drive paths remain case-insensitive. Backend account
lookup and UI workspace keys use the same separator/case rules.

### 4.4. Native History & Resume (Trọng tâm)

#### `GET /api/v1/sessions`
Query params: `?project_id=&provider=&account_id=&q=&status=&limit=50&cursor=`

**Response mẫu:**
```json
{
  "items": [
    {
      "id": "ses_01J...",
      "provider": "codex",
      "native_session_id": "019a2b...",
      "project_id": "prj_game",
      "project_name": "Game",
      "title": "Fix ConPTY resize race condition",
      "model": "gpt-5-codex",
      "turn_count": 14,
      "availability": "available",
      "resumability": "resumable",
      "owner_account": {
        "id": "acc_work",
        "display_name": "Codex Work",
        "status": "ready"
      },
      "last_account": {
        "id": "acc_work",
        "display_name": "Codex Work",
        "status": "ready"
      },
      "workspace_default_account_id": "acc_personal",
      "account_matches_workspace_default": false,
      "first_prompt": "Hãy kiểm tra lỗi resize khi mở split pane...",
      "latest_preview": "Đã sửa mutex quanh ConPTY resize và thêm test.",
      "last_active_at": "2026-11-23T10:15:00+07:00"
    }
  ],
  "next_cursor": "..."
}
```

#### `GET /api/v1/sessions/{id}/log`
Đọc lazy trực tiếp từ file native nguồn (`?offset=0&limit=100`), trả về danh sách turns (user prompt, assistant response, tool calls nếu nguồn có).

#### `GET /api/v1/sessions/{id}/resume-options?workspace_project_id=...`
Trả về đầy đủ ngữ cảnh để FE hiển thị **Resume Account Picker Modal**:
```json
{
  "session": {
    "id": "ses_01J...",
    "native_session_id": "019a2b...",
    "provider": "codex",
    "title": "Fix ConPTY resize race condition",
    "cwd": "C:\\Projects\\Game",
    "availability": "available"
  },
  "last_account_id": "acc_work",
  "workspace_default_account_id": "acc_personal",
  "mismatch_warning": true,
  "candidates": [
    {
      "account": {
        "id": "acc_work",
        "display_name": "Codex Work",
        "identity_label": "dev@company.com",
        "status": "ready"
      },
      "is_last_used": true,
      "is_workspace_default": false,
      "mode": "native_resume",
      "recommended": true,
      "reason": "Trùng CODEX_HOME gốc của session — hỗ trợ Native Resume nguyên bản."
    },
    {
      "account": {
        "id": "acc_personal",
        "display_name": "Codex Personal",
        "identity_label": "developer@example.com",
        "status": "ready"
      },
      "is_last_used": false,
      "is_workspace_default": true,
      "mode": "incompatible",
      "recommended": false,
      "reason": "Account mặc định của workspace nhưng khác CODEX_HOME gốc — không thể Native Resume xuyên home (Handoff sẽ có ở P2)."
    }
  ]
}
```

#### `POST /api/v1/sessions/{id}/resume`
**Request:**
```json
{
  "account_id": "acc_work",
  "cwd": "C:\\Projects\\Game",
  "cols": 120,
  "rows": 36
}
```
**Hành vi BE:**
- Xác minh `account_id` tương thích `native_resume` (từ chối bằng `409 RESUME_ACCOUNT_MISMATCH` nếu sai `CODEX_HOME`).
- Spawn PTY với `CODEX_HOME` của `account_id`, `cwd` tương ứng, và lệnh native resume đã xác minh ở Phase 0.
- Cập nhật `native_sessions.last_account_id` và `last_active_at`.
- Trả về `201 Created` chứa đối tượng `terminal_session` mới để FE tự động mở tab và attach WebSocket ngay.

### 4.5. Terminals

| Method | Endpoint | Mô tả |
|---|---|---|
| `GET` | `/api/v1/terminals` | Danh sách terminal đang chạy/vừa thoát kèm `account`, `project`, `controller_client_id`, `cols`, `rows`. |
| `POST` | `/api/v1/terminals` | Tạo terminal mới: `{ project_id, account_id?, command?, shell?, cols, rows, title? }`. Nếu `command="codex"` mà không truyền `account_id`, fallback theo `project.default_codex_account_id` → `global_default`. |
| `DELETE` | `/api/v1/terminals/{id}` | Kill process tree (đóng Windows Job Object) và đánh dấu `exited`. |
| `POST` | `/api/v1/terminals/{id}/resize` | `{ cols, rows }` — Chỉ chấp nhận nếu caller là `controller` hiện tại (nếu không trả `403 NOT_CONTROLLER`). |
| `POST` | `/api/v1/terminals/{id}/control` | `{ client_id, fit?: { cols, rows } }` — Giành quyền `controller` (takeover) và tùy chọn fit PTY theo kích thước màn hình caller. |

### 4.6. Remote Pairing (P1)

| Method | Endpoint | Mô tả |
|---|---|---|
| `POST` | `/api/v1/remote/pair/start` | *(Localhost only)* Sinh mã pairing 6 số / QR ngắn hạn (hết hạn sau 2 phút). |
| `POST` | `/api/v1/remote/pair` | Thiết bị mobile gửi `{ pair_code, device_name }` → nhận `device_token` (chỉ trả 1 lần) + cookie session. |
| `GET` | `/api/v1/remote/devices` | Danh sách thiết bị đã ghép nối. |
| `DELETE` | `/api/v1/remote/devices/{id}` | Thu hồi quyền thiết bị ngay lập tức (ngắt toàn bộ WS của thiết bị đó). |

---

## 5. Giao thức WebSocket

### 5.1. Terminal Stream (`WS /api/v1/terminals/{id}/stream?client_id=...&after_seq=...&redraw=true`)

Dùng **2 loại frame** để vừa đạt hiệu năng binary tối đa vừa dễ debug điều khiển:
- **Binary Frame (Server → Client):** Dữ liệu stdout/stderr gốc từ PTY (đẩy thẳng vào `xterm.write(uint8Array)` không qua JSON decode).
- **Binary Frame (Client → Server):** Input bàn phím/paste (chỉ chấp nhận nếu `client_id == controller_client_id`, ngược lại bỏ qua và gửi warning).
- **Text Frame (JSON Control Messages):**
  - Server → Client:
    - `{"type":"hello","terminal_id":"...","role":"controller"|"viewer","cols":120,"rows":36,"seq":104200}`
    - `{"type":"replay_end","seq":104200}`
    - `{"type":"control_changed","controller_client_id":"...","role":"controller"|"viewer"}`
    - `{"type":"resized","cols":120,"rows":36}`
    - `{"type":"exited","exit_code":0}`
  - Client → Server:
    - `{"type":"resize","cols":140,"rows":40}` (nhanh hơn gọi REST khi user kéo cạnh cửa sổ; vẫn kiểm tra quyền `controller`).
    - `{"type":"ping","ts":1763870000}`

### 5.2. Global Event Bus (`WS /api/v1/events?after_seq=...`)

Mọi sự kiện hệ thống dùng cùng envelope:
```json
{
  "event_id": "evt_01J...",
  "sequence": 42,
  "timestamp": "2026-11-23T11:35:00+07:00",
  "type": "history.updated",
  "payload": {
    "project_id": "prj_game",
    "session_id": "ses_01J...",
    "change": "upserted"
  }
}
```
Danh sách `type` ở P0–P1: `terminal.created`, `terminal.exited`, `terminal.control_changed`, `account.changed`, `project.updated`, `history.updated`, `daemon.status`.


Worktree settings follow Orca's ownership and save behavior: General / Workspace folder owns the global directory and folder grouping; Project / Worktree defaults owns the project's base ref and location; Git owns Keep local main up to date. Path fields save on blur or Enter, Escape restores the saved value, and switches save immediately. Failed saves remain visible with retry. Global edits do not write project overrides. Preparation capacity and include-copy budgets remain internal controls rather than settings UI. A project `base_branch` is used when a create or preparation request omits an explicit base; explicit selections take precedence.


### Desktop startup scheduling

The Wails window and daemon bootstrap run concurrently. The window initially hosts a small local starting page and navigates to the authenticated daemon origin once the one-time bootstrap URL is available. Warm startup performs one health check. Installed builds do not probe Vite; the development launcher opts in with `TAKO_DEV_UI=1` (`TAKO_NO_DEV=1` still overrides it).

API construction detects CLI paths/features without executing version commands. `StartProviderProbes` runs both version probes concurrently in cancellable background tasks and publishes `capabilities.updated`. Default Codex home registration does not execute login status; unverified account checks, Antigravity reconciliation and history watching begin after the initial two-second startup grace period. Shared-session links and agent hooks remain initialized before serving because new terminals depend on them.

The UI loads xterm only when a terminal is first visible. Previously visited terminals retain their renderer and socket when hidden; unvisited restored tabs do not allocate WebGL or request replay. Sidebar worktree queries are gated by visibility, expansion and background readiness, with the active project prioritized. Usage and checkout warming wait until the first replay is applied and the browser gets an idle turn (bounded fallback for an empty/offline workspace). All lazy UI code now warms automatically after startup settles, including Monaco as the final entry. Intent on a known text/code file can bring its viewer and engine forward; this does not read files, mount editors, create models or start workers. Images, binary formats and unknown extensions do not trigger an extra editor intent load.

Set `TAKO_STARTUP_TRACE=1` before starting the desktop EXE to append timing records to `<TAKO_HOME>/startup-trace.jsonl` (default `~/.tako/startup-trace.jsonl`). Records include PID, component, stage, elapsed milliseconds and UTC time, with no credentials or workspace content. Desktop milestones: process-start, bootstrap-start, daemon-ready, window-created, application-started, ui-navigate. Daemon milestones: start, database-ready, api-initialized, http-serving. UI milestones: ui-shell, data-ready, terminal-ready. UI milestones also appear as `tako:*` Performance marks in the browser. The shell mark is the first committed UI frame, not proof that all data has loaded. Terminal-ready follows the initial replay's queued writes and a render frame. Compare fresh-daemon and existing-daemon launches separately; a constructor microbenchmark is not end-to-end startup time.


### Startup and steady-state performance follow-up

History indexing loads the source-path/mtime index in one SQLite query per account directory, rather than querying SQLite for every unchanged rollout. Legacy malformed-cache repair runs once per history service instance. Directory watches are registered during the indexing walk, removing a second full directory traversal. Antigravity history scans serialize and skip an unchanged path/mtime/size fingerprint; the fingerprint advances only after all session, preview and FTS transactions succeed. Turn-completion bursts use one bounded reconciliation worker and one debounce; the Codex reconciliation already includes Antigravity history, so no second AGY scan is dispatched. Initial login-status checks run separately from the history watcher to avoid blocking history on a slow CLI/network check.

Usage quota refreshes share a cancellable work gate and recheck the existing quota cache after acquiring it. Overlapping requests therefore share completed refreshes, including overlapping force requests; an explicit subsequent refresh still bypasses cached results. Cancelled refreshes do not publish quota results into the shared cache. Token analytics uses the existing 20-second cache policy per normalized range (7d, 30d, 90d, all), with one filesystem/aggregation computation at a time. Force refresh bypasses cached analytics, and cancelled computations never populate the analytics cache. No HTTP handler waits on these gates unless it actually requests Usage.

The startup background scheduler has one shared fallback/idle callback for all project rows, rather than one per hook consumer. After the first terminal is ready (or an empty workspace has settled), App owns one ordered code-warming queue for all lazy components, regardless of sidebar visibility or mobile/desktop layout. It loads smaller dialogs first, then Settings and inspector panels, Git Graph and file/diff viewers, followed by TerminalView/xterm and finally Monaco. Settings includes its statically imported account/remote/usage sections. React.lazy shares the same cached import functions, including the terminal renderer. These imports themselves never mount panels, create editor models/workers, open terminal sockets or run component data queries. Unvisited terminals remain unmounted.

The queue yields between imports and pauses future turns while the document is hidden. A failed speculative import can retry when explicitly opened. The general startup grace-period fallback does not permit speculative warming before startup has actually settled. Pointer/keyboard intent can prioritize an explicitly targeted component. Sidebar state and previously visited terminal renderers retain their existing behavior.

The resume account picker is first in the warming queue and is also mounted closed after startup settles and its module loads successfully. Its hooks/query observer initialize ahead of the first click; a null session keeps the compatibility query disabled and renders no dialog. The closed instance is retained after dismissal, with transient selection/error state reset. Session-specific compatibility data still loads only when the user requests Resume; activation never launches an agent. A failed optional module load does not mount the picker during startup.

On desktop, the inspector is retained after startup even when its sidebar is closed. Explorer, History, Git and Checks activate sequentially in idle turns, each behind its own Suspense boundary so a background load cannot replace the visible tab. This activation mounts the components and requests their initial read-only workspace data. Inactive tabs remain mounted with hidden/inert containers, preserving drafts, filters and DOM across tab switches. Inspector activity context gates focus, menu keyboard listeners, watcher renewal and Git/Checks polling; selecting a tab catches up stale data. Closing the sidebar deactivates every tab without discarding its state. Mobile still creates the inspector instance only when its drawer is opened.

Session consumers share canonical query keys for identical project/provider/account/search filters, with a 30-second freshness interval. Scoped queries still execute their scoped server requests; the limited global session list is not used to approximate project history. While the document is hidden, secondary queries and polling are disabled and realtime invalidations mark caches stale without refetching. Returning refetches stale active queries without cancelling an existing request. Terminal streams and notification delivery remain active.

On the local synthetic benchmark of 1,000 unchanged Codex rollout files (three iterations), `BenchmarkUnchangedCodexDirectory` decreased from about 19.9 ms to 2.9 ms per scan. This measures indexing overhead, not complete app startup. The release startup assets at this revision are approximately 880 KiB uncompressed / 234 KiB gzip on disk, down from approximately 917 / 241 KiB before splitting sidebar dialogs and 1,093 / 286 KiB in the first startup optimization. Fonts and on-demand panels are excluded from those initial-asset totals.
