# TAKO — THIẾT KẾ CHI TIẾT FRONTEND (FE)

**Phiên bản:** 1.0 · **Tham chiếu đặc tả:** [tako-spec-v1.1.md](../spec/tako-spec-v1.1.md) · **API Contract:** [backend-design.md](./backend-design.md)  
**Phạm vi:** Một ứng dụng React + TypeScript responsive duy nhất (`apps/ui`) dùng chung cho Local Web, Wails Desktop và Mobile PWA.

---

## 1. Nguyên tắc thiết kế & Kiến trúc Frontend

### 1.1. Nguyên tắc bất biến của UI
1. **Terminal-first:** Mở app hoặc chọn project là thấy terminal tương tác ngay; không bắt đi qua màn hình Chat hay wizard rườm rà.
2. **Minh bạch danh tính (Account Transparency):** Ở mọi điểm chạm (Tab terminal, Top bar, History card, Resume dialog), người dùng luôn thấy rõ **account nào đang chạy / là acc cuối / là acc mặc định của workspace**.
3. **Không có nút giả:** Tính năng có capability `unsupported` hoặc `unknown` (đặc biệt AGY hoặc Chat/Handoff P2) phải ẩn hoặc hiển thị trạng thái disabled kèm lý do cụ thể.
4. **Hiệu năng Terminal tách biệt hoàn toàn khỏi React render tree:** Luồng byte từ WebSocket đi thẳng vào `xterm.js` qua ref/imperative controller — **tuyệt đối không lưu terminal output trong React state/store**.

### 1.2. Stack & Phân tầng State (`apps/ui`)

```text
apps/ui/src/
├── api/             # Typed REST client, WS terminal manager, global events subscriber
├── stores/          # Zustand stores nhẹ (layout, tabs, split panes, active project, modals)
├── queries/         # TanStack Query hooks (accounts, projects, sessions, resume-options, capabilities)
├── features/
│   ├── terminal/    # XtermCanvas, TabBar, SplitContainer, ControllerBanner, MobileKeyToolbar
│   ├── projects/    # ProjectSidebar, ProjectHeader, WorkspaceSettingsModal (Default Account)
│   ├── history/     # HistoryPanel, SessionCard, SessionDetailDrawer, ResumeAccountModal, LogViewer
│   ├── accounts/    # AccountsView, AddCodexModal, ImportHomeModal, AgySwitchModal
│   └── remote/      # PairingModal, PairedDevicesView, ConnectionBadge
└── components/ui/   # shadcn/ui primitives (Dialog, Badge, Command, Dropdown, Tooltip, Sheet)
```

- **Server State (TanStack Query):** `accounts`, `projects`, `sessions`, `capabilities`, `terminals`. Tự động invalidate chọn lọc khi nhận sự kiện từ `WS /api/v1/events` (`history.updated`, `account.changed`, `terminal.created/exited`).
- **UI/Layout State (Zustand + localStorage):** danh sách tab đang mở, cấu trúc split pane (`horizontal`/`vertical`), `activeProjectId`, `activeTabId`, `sidebarSection` (`projects` | `history` | `accounts`).
- **Terminal I/O Runtime (Non-React Singleton `TerminalRegistry`):** Giữ map `terminalId -> { xterm, fitAddon, ws, role, cols, rows }`. Chuyển tab chỉ ẩn/hiện DOM container (`display: none` / `visibility`), **không unmount `xterm` và không ngắt WS**, đảm bảo chuyển tab tức thì không mất scrollback.

---

## 2. Kiến trúc Thông tin & Bố cục (Wireframes)

### 2.1. Desktop Layout (`>= 1024px` — Browser / Wails)

```text
+-----------------------------------------------------------------------------------+
| [Project: Game v] [Workspace Acc: Codex Personal v] | [+ Shell] [+ Codex v] [Split]|
+----+-----------------------+------------------------------------------------------+
|    | SIDEBAR (collapsible) | [Tab 1: codex (Work) x] [Tab 2: pwsh x] [+]          |
| P  |                       |------------------------------------------------------|
| r  | [Search history...]   | (Banner nếu Viewer: "Desktop-2 đang điều khiển"      |
| o  | [Filter: Workspace v] |                     [Take Control] [Take & Fit])     |
| j  |                       |                                                      |
| -- | v Game (12 sessions)  |   PS C:\Projects\Game> codex resume 019a2b...        |
| H  |  +------------------+ |                                                      |
| i  |  | Fix ConPTY race  | |   > Codex CLI Native TUI chạy trực tiếp tại đây      |
| s  |  | Last: Codex Work | |     (xterm.js chiếm trọn vùng trung tâm)             |
| t  |  | [!] Khác WS Acc  | |                                                      |
| -- |  | 10m ago · 14 turns| |                                                      |
| A  |  | [Log]  [Resume..]| |                                                      |
| c  |  +------------------+ |                                                      |
| c  |  +------------------+ |                                                      |
| -- |  | Refactor indexer | |                                                      |
| S  |  | Last: Personal   | |                                                      |
| e  |  | 2h ago · 8 turns | |                                                      |
| t  |  +------------------+ |                                                      |
+----+-----------------------+------------------------------------------------------+
| ● Daemon OK (v0.1.0) | C:\Projects\Game (main*) | Acc: Codex Work | Role: Control |
+-----------------------------------------------------------------------------------+
```

### 2.2. Mobile PWA Layout (`< 768px` — Ưu tiên Terminal 1 tay)

```text
+-----------------------------------+
| [Game v] [Tab: codex (Work) v] [+] |
+-----------------------------------+
| [Viewer] [Take Control] [Fit]     |  <-- Chỉ hiện khi ở chế độ Viewer
+-----------------------------------+
|                                   |
|   xterm.js Terminal Viewport      |
|   (Hỗ trợ cuộn/pan khi xem        |
|    terminal kích thước Desktop)   |
|                                   |
+-----------------------------------+
| [Esc][Tab][Ctrl][↑][↓][←][→][📋]  |  <-- Mobile Key Toolbar (dính trên bàn phím ảo)
+-----------------------------------+
| [Terminal] [History] [Projects] [Acc] |  <-- Bottom Tab Bar (Terminal là tab mặc định)
+-----------------------------------+
```

---

## 3. Thiết kế Chi tiết các Luồng Tương tác (User Flows)

### 3.1. Luồng 1: Workspace & Gán Account Mặc định (`Workspace Default Account`)

- Mỗi Workspace/Project có thể gắn một **Account mặc định** (`default_codex_account_id`) ngay trên Top Bar hoặc trong **Workspace Settings**.
- **Hiển thị trên Top Bar:** Dropdown `WS Acc: Codex Personal` (nếu chưa set thì hiện `WS Acc: Theo mặc định chung`).
- **Workspace Tree & Git Worktrees (`WorkspaceTreePanel`):** Cây `Project → Worktrees` (hiển thị nhánh, badge `+N` dirty files, chấm xanh số terminal đang chạy, nút `+` tạo worktree, nút ⚡ chạy Codex ngay trong worktree, nút xóa an toàn) + mục **Running Terminals** để re-attach mọi terminal chạy nền chỉ với 1 chạm.
- **Workspace Launchpad (`WorkspaceLaunchpad`):** Thay màn hình trống bằng bảng điều khiển nhanh (Start Codex CLI, Mở Shell Native, Tạo Git Worktree) + 5 session gần nhất để Resume 1 chạm.
- **Pane Context Strip (`TerminalView`):** Thanh ngữ cảnh mỏng trong từng pane hiển thị CWD (click copy), Account badge, PID, kích thước `cols×rows` và vai trò `controller`/`viewer`; hỗ trợ double-click tab để đổi tên (`PATCH /api/v1/terminals/{id}`).
- **Mobile Touch & Viewport Sync:** Đồng bộ chiều cao `window.visualViewport` (`interactive-widget=resizes-content`), ẩn Bottom Nav khi mở bàn phím ảo, hỗ trợ vuốt tay cuộn cả normal scrollback lẫn Codex alt-screen TUI (SGR mouse wheel) + nút `PgUp`/`PgDn`.
  - Gọi `PATCH /api/v1/projects/{id}` với `{ default_codex_account_id }`.
  - Hiện toast nhẹ: *"Đã đặt Codex Personal làm account mặc định cho workspace Game (áp dụng cho terminal mới, không đổi các tab đang chạy)."*
  - Khi bấm **`+ Codex`** trên Top Bar: mặc định mở ngay Codex bằng `Workspace Default Account`; bấm mũi tên cạnh nút `+ Codex v` cho phép chọn nhanh bất kỳ account nào khác cho riêng tab đó.

---

### 3.2. Luồng 2: Native History & Resume Account Picker (Chi tiết trọng tâm)

#### A. Hiển thị trên danh sách History (`SessionCard`)
Mỗi thẻ session trong danh sách (virtualized list) hiển thị rõ:
1. **Dòng 1:** Tiêu đề session + thời gian hoạt động gần nhất (`10m ago`).
2. **Dòng 2 (Identity & Status Badges):**
   - Badge Provider (`Codex`).
   - **Badge Account cuối (`Last: Codex Work`)** kèm chấm màu trạng thái (`xanh = ready`, `vàng = expired`, `đỏ = unavailable`).
   - **Chỉ báo lệch Workspace Account:** Nếu `last_account.id !== workspace.default_codex_account_id`, hiện tag phụ nhỏ màu hổ phách: `Khác acc workspace`.
   - Badge trạng thái resume (`Resumable` / `History-only` / `Source missing`).
3. **Dòng 3:** Trích đoạn **First Prompt** (1–2 dòng, có highlight từ khóa khi search FTS5) + số lượt (`14 turns`) + model nếu có.
4. **Hành động nhanh (khi hover hoặc chọn):** `Details / Log` và nút nổi bật **`Resume...`**.

#### B. Chi tiết Session (`SessionDetailDrawer` / Expand)
Khi bấm vào thẻ session:
- Hiển thị **First Prompt** đầy đủ, **Latest Turns** (prompt cuối + preview trả lời cuối).
- Khối **Thông tin Account & Nguồn**:
  - `Account cuối (Last used):` **Codex Work** (`dev@company.com`) — trạng thái `ready`.
  - `Account mặc định workspace:` **Codex Personal** (`developer@example.com`).
  - `Thư mục gốc (CWD):` `C:\Projects\Game` (kèm nút copy path).
  - `Native Session ID:` `019a2b...` (kèm nút copy).
- Nút **`View Full Log`** (mở modal/pane đọc lazy từ `GET /api/v1/sessions/{id}/log`, có bộ lọc ẩn/hiện tool calls).
- Nút **`Resume Session...`** (luôn mở **Resume Account Picker Modal**).

#### C. Modal Chọn Account khi bấm Resume (`ResumeAccountModal`)

Khi bấm **`Resume...`**, FE gọi `GET /api/v1/sessions/{id}/resume-options?workspace_project_id=<activeProjectId>` và mở modal:

```text
+--------------------------------------------------------------------+
| Resume Codex Session                                           [X] |
|--------------------------------------------------------------------|
| Session:  Fix ConPTY resize race condition                         |
| Project:  Game (C:\Projects\Game) · Native ID: 019a2b...           |
|                                                                    |
| [!] Lưu ý: Session này lần cuối chạy bằng "Codex Work", khác với   |
|     account mặc định của workspace hiện tại ("Codex Personal").    |
|                                                                    |
| Chọn account để tiếp tục phiên:                                    |
|                                                                    |
| (●) Codex Work  (dev@company.com)                                  |
|     [Acc cuối (Last used)] [Native Resume]                         |
|     ✓ Trùng CODEX_HOME gốc — tiếp tục trực tiếp phiên cũ.          |
|                                                                    |
| ( ) Codex Personal  (developer@example.com)                                 |
|     [Mặc định Workspace] [Khác CODEX_HOME]                         |
|     ⚠ Khác CODEX_HOME gốc — không thể Native Resume xuyên home.   |
|       (Context Handoff sang account khác sẽ có ở P2)               |
|                                                                    |
| ( ) Codex Staging  (staging@company.com)            [Hết hạn]      |
|     ⚠ Account đang hết hạn — không khả dụng.                       |
|                                                                    |
|--------------------------------------------------------------------|
| Working Directory: [ C:\Projects\Game                          ]   |
|                                                                    |
|                     [ Hủy ]   [ Native Resume với Codex Work -> ]  |
+--------------------------------------------------------------------+
```

**Quy tắc UX bắt buộc của `ResumeAccountModal`:**
1. **Luôn phân biệt 2 vai trò bằng badge cố định:**
   - **`Acc cuối (Last used)`** (màu xanh dương/emerald) — gắn cho `last_account_id`.
   - **`Mặc định Workspace`** (màu tím/indigo) — gắn cho `workspace_default_account_id`.
   - Nếu cả 2 là **cùng một account**, hiển thị đồng thời cả 2 badge (`[Acc cuối] [Mặc định Workspace]`) và **không** hiện banner cảnh báo lệch.
2. **Mặc định chọn sẵn (pre-select)** account có `recommended: true` (ưu tiên `Acc cuối` nếu còn `ready` và hỗ trợ `native_resume`) để người dùng chỉ cần bấm `Enter` là vào terminal ngay — nhanh nhưng vẫn tuyệt đối minh bạch.
3. **Chống bấm nhầm / chống giả Native Resume:**
   - Nếu user chọn account có `mode === "incompatible"`: nút hành động chính bị **disable** kèm giải thích rõ (ở P0–P1). Khi có P2 Handoff (`mode === "handoff_only"`), nút chính đổi màu và đổi nhãn thành **`Mở phiên mới (Context Handoff) ->`** (tuyệt đối không ghi "Native Resume").
   - Nếu user chọn account có `mode === "account_action_required"` (hết hạn): hiển thị nút **`Đăng nhập lại account này`** ngay trong dòng đó.
4. **Sau khi bấm xác nhận:** Gọi `POST /api/v1/sessions/{id}/resume` → tự động tạo tab terminal mới, đặt tên tab theo tiêu đề session + badge account, focus ngay vào `xterm.js` để tương tác.

---

### 3.3. Luồng 3: Terminal Tabs, Split Panes & Multi-Client Control

- **Tab Header:** Hiển thị `[Icon Shell/Codex] [Tên Tab] [Badge Account nhỏ] [Chấm trạng thái] [x]`.
- **Đóng Tab đang chạy (`running`):**
  - Hiện hộp thoại nhỏ 3 lựa chọn:
    1. **`Đóng tab (giữ tiến trình nền)`** — chỉ detach khỏi UI, vẫn mở lại được từ mục Terminals / Mobile.
    2. **`Dừng tiến trình & đóng tab`** — gọi `DELETE /api/v1/terminals/{id}` (kill Job Object).
    3. **`Hủy`**.
- **Trạng thái `Viewer` (Multi-client):**
  - Khi attach vào terminal đang có client khác điều khiển, thanh banner mỏng hiện ngay phía trên `xterm.js`:
    - *"Chỉ xem — Thiết bị khác đang điều khiển (140×40)"* + nút **`Take Control`** (giành quyền gõ, giữ nguyên kích thước 140×40) và **`Take Control & Fit`** (giành quyền gõ + resize PTY theo màn hình hiện tại).
  - Nếu user gõ phím khi đang ở chế độ `Viewer`, không gửi ký tự đi mà nháy nhẹ nút **`Take Control`** để tránh hiểu lầm là terminal bị đơ.
- **Split Panes (P1):**
  - Hỗ trợ chia ngang/dọc tối đa 4 panes trong 1 workspace view; viền màu nhấn nhẹ cho pane đang focus; mỗi pane giữ `terminalId` độc lập, không bao giờ chia sẻ input.

---

### 3.4. Luồng 4: Quản lý Account (Codex & Antigravity)

- **Trang `Accounts`:** Chia theo nhóm Provider (`Codex` và `Antigravity`).
- **Codex:**
  - **`+ Add Account`:** Nhập tên hiển thị → BE tạo `CODEX_HOME` mới và trả về `login_terminal_id` → FE mở ngay tab terminal chạy `codex login` nguyên bản để user hoàn tất đăng nhập chính thức; có nút `Kiểm tra trạng thái` sau khi login xong.
  - **`Import CODEX_HOME`:** Chọn thư mục (qua Wails native folder picker trên Desktop, hoặc nhập đường dẫn host trên Web) + đặt tên → gọi `POST /api/v1/accounts/codex/import`.
  - **`Xóa khỏi Tako`:** Xác nhận rõ *"Chỉ gỡ khỏi danh sách Tako, KHÔNG xóa thư mục `CODEX_HOME` gốc trên đĩa"*.
- **Antigravity (Phase 4 — Capability-gated):**
  - Nếu capability `globalAccountSwitch !== 'supported'`: hiển thị panel thông báo trạng thái probe thực tế, không hiện nút switch giả.
  - Khi đã xác minh: hiển thị rõ badge **`Global Active Runtime`**; bấm chuyển account mở modal cảnh báo toàn cục (liệt kê tiến trình liên quan nếu có), khóa nút trong lúc chuyển và chỉ báo thành công sau khi BE xác minh identity mới.

---

### 3.5. Luồng 5: Kết nối & Reconnect (Local & Mobile)

- **Local Web Bootstrap (Phase 1):** Khi user chạy `tako ui`, trình duyệt mở `/auth/bootstrap?code=...` → FE/BE đổi sang cookie `HttpOnly` và redirect về `/` mượt mà không cần nhập token. Nếu session hết hạn, hiện màn hình hướng dẫn chạy lại `tako ui`.
- **Mobile Reconnect:** Khi mất mạng hoặc chuyển app trên điện thoại, hiển thị badge vàng `Reconnecting...` trên thanh tiêu đề (không xóa nội dung terminal đang hiển thị). Khi mạng hồi phục, tự động kết nối lại WS với `after_seq` + `redraw=true` vào đúng `terminal_id` cũ.

---

## 4. Phím tắt (Keyboard Shortcuts) & Nguyên tắc Pass-through

> **Quy tắc vàng:** Mọi tổ hợp phím mà shell hoặc Codex CLI sử dụng (`Ctrl+C`, `Ctrl+D`, `Ctrl+R`, `Ctrl+L`, `Tab`, `Esc`, `Up/Down`, `Enter`, `Shift+Enter`) phải đi thẳng vào `xterm.js` (pass-through), tuyệt đối không bị UI chặn.

| Tổ hợp phím (mặc định, cho phép tùy chỉnh) | Hành động |
|---|---|
| `Ctrl + Shift + T` | Mở tab Shell mới trong workspace hiện tại |
| `Ctrl + Shift + K` | Mở tab Codex mới (dùng Workspace Default Account) |
| `Ctrl + Shift + H` | Mở/đóng panel Native History + focus ô tìm kiếm |
| `Ctrl + Shift + P` | Mở Command Palette (chuyển project, resume nhanh, đổi account) |
| `Ctrl + Shift + W` | Đóng tab hiện tại (hỏi nếu đang running) |
| `Ctrl + Shift + \` / `-` | Chia pane dọc / ngang (P1) |
| `Alt + 1..9` | Chuyển nhanh giữa các tab terminal |
| `Ctrl + Shift + C` / `V` | Copy / Paste trong terminal |

---

## 5. Ma trận Trạng thái Lỗi & Rỗng (Empty / Error States)

| Tình huống | Cách hiển thị trên FE |
|---|---|
| Chưa có project nào | Màn hình chào tối giản: nút **`+ Thêm Project`** và **`Mở Shell nhanh`**. |
| Daemon bị tắt hoặc mất kết nối | Banner đỏ ở bottom bar + nút **`Thử kết nối lại`**; hướng dẫn chạy `tako daemon start`. |
| Lệch phiên bản giữa UI/Desktop và Daemon | Banner cảnh báo ở top bar: *"Daemon đang chạy phiên bản cũ hơn UI — hãy khởi động lại daemon khi các terminal đã xong việc"*. |
| File JSONL nguồn bị xóa (`source_missing`) | Giữ bản ghi trên History với badge xám `Source missing`, khóa nút `Resume` và `View Log`, giải thích rõ file gốc không còn trên đĩa. |
| Codex CLI chưa được cài trên host | Capability `codex` báo `unsupported` kèm hướng dẫn kiểm tra `PATH` / cài đặt Codex CLI; vẫn cho phép dùng Shell native bình thường. |

---

## 6. Thứ tự Triển khai FE theo Phase

1. **Phase 0 (Spike):** 1 trang HTML/React tối giản kết nối `xterm.js` ↔ authenticated WS ↔ Go ConPTY + Codex CLI để đo độ trễ, test Ctrl+C, Unicode, resize, reconnect redraw.
2. **Phase 1 (P0 Vertical Slice):**
   - Layout chính (Sidebar Projects/History/Accounts + Top Bar có Workspace Default Account + Terminal Tabs).
   - `HistoryPanel` + `SessionCard` (hiện rõ `Last Account` & cảnh báo lệch Workspace Account) + **`ResumeAccountModal`**.
   - `AccountsView` (Add Codex Account qua terminal login + Import `CODEX_HOME`).
3. **Phase 2 (Desktop Polish):** Split panes, Command Palette, keyboard shortcuts, tích hợp Wails thin wrapper (native folder picker, system tray).
4. **Phase 3 (Mobile PWA):** Responsive bottom nav, `MobileKeyToolbar`, `Take Control / Fit` UX, Pairing screen.
5. **Phase 4–5:** AGY Global Switch UI (theo capability thực tế), Handoff/Chat UI (P2).
