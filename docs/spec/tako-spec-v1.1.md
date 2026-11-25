# TAKO — ĐẶC TẢ SẢN PHẨM VÀ KỸ THUẬT

**Phiên bản:** 1.1 · **Ngày:** 23/11/2026 · **Trạng thái:** Đặc tả đề xuất, bàn giao triển khai  
**Sản phẩm:** Không gian làm việc **Terminal-first** cho AI coding agent, ưu tiên chạy cục bộ, nhẹ, quản lý nhiều account, native history, resume và điều khiển từ xa.  
**Quyết định kiến trúc:** Go daemon độc lập; **một** React UI responsive duy nhất (`go:embed` từ daemon); Wails chỉ là thin desktop wrapper sau khi core hoạt động; shell hệ điều hành + PTY/ConPTY + xterm.js; mobile PWA là remote client.  
**Provider ban đầu:** OpenAI Codex CLI và Google Antigravity (AGY).  
**Nền tảng:** Windows trước; macOS/Linux sau khi kiểm thử; CLI/TUI; mobile web/PWA chỉ là client từ xa.

> **Chỉ thị quan trọng cho AI triển khai:** Tài liệu mô tả yêu cầu và kiến trúc dự kiến, **không khẳng định** mọi khả năng của bên thứ ba đã được xác minh. Trước khi viết adapter, phải kiểm tra phiên bản cài đặt, tài liệu chính thức, định dạng dữ liệu, giấy phép và giao diện tích hợp thực tế. Không tự khẳng định Antigravity hỗ trợ resume, chạy nhiều account song song, ACP hay đọc trực tiếp lịch sử nếu chưa kiểm chứng. Ghi kết quả tại `docs/research/`; khóa tính năng chưa hỗ trợ bằng capability flags.

## 1. Tóm tắt dự án

Xây dựng **Tako**, ứng dụng quản lý AI coding agent **Terminal-first** gọn nhẹ, lấy trải nghiệm chạy **CLI thật của hệ điều hành** làm trung tâm. Tham khảo Orca ở khả năng quản lý phiên, lịch sử và remote, Cockpit Tools ở trải nghiệm quản lý tài khoản; không sao chép những phần orchestration hoặc tính năng nặng không cần thiết.

**Nguyên tắc quan trọng nhất:** Mở Tako hoặc mở project phải vào terminal nhanh nhất có thể. Terminal là không gian làm việc chính; Chat UI chỉ là tính năng bổ sung và không được cản trở trải nghiệm CLI gốc.

**Nguồn sự thật:** Session/chat của provider do provider sở hữu. Tako chỉ lưu chỉ mục, metadata, cấu hình, thông tin terminal do daemon quản lý và liên kết handoff; không tạo kho hội thoại cạnh tranh với native history.

### 1.1. Tiêu chí thành công

- Khởi động ứng dụng và mở terminal tương tác ngay; hỗ trợ tab, split pane, keyboard shortcuts, nhiều project.
- Chạy **Codex CLI nguyên bản** trong shell thật: slash commands, ANSI/TUI, phím điều khiển, prompt/approval và `codex resume` hoạt động đúng phiên bản đã xác minh.
- Mỗi Codex account có `CODEX_HOME` riêng; import home cũ, đăng nhập chính thức, chạy nhiều account độc lập đồng thời.
- Đọc/index lịch sử Codex native được tạo cả ngoài Tako; tìm kiếm theo project/account; resume bằng native session ID và đúng home.
- Antigravity dùng cơ chế quản lý/chuyển account được kiểm chứng; mặc định một identity hoạt động trong runtime dùng chung; không hứa chạy đồng thời nhiều account AGY.
- Daemon Go hoạt động độc lập với cửa sổ desktop; đóng giao diện không làm mất terminal đang chạy; điện thoại có thể attach terminal và xem project/history.
- CLI/TUI chạy độc lập với desktop; ứng dụng không bắt buộc Docker, WSL, cloud hoặc shell giả lập.

### 1.2. Ngoài phạm vi v1

Không viết shell riêng; không xây IDE/editor mới; không chạy agent trên điện thoại; không thay runtime của Codex/AGY; không orchestration đa agent; không tự động bypass quota/xác thực; không sửa native session để ép resume; không cam kết Chat UI có đầy đủ tính năng CLI; không triển khai relay cloud mặc định.

### 1.3. Ưu tiên sản phẩm

**P0:** Terminal + Codex account isolation + project + native history/resume + daemon (kèm local auth) + local desktop/web UI + CLI.  
**P1:** Mobile remote terminal (khuyến nghị Tailscale HTTPS), pairing, reconnect, Antigravity account switch được xác minh, TUI, split panes hoàn thiện.  
**P2:** Chat UI cấu trúc, handoff/fork, đồng bộ tùy chọn và nâng cấp trải nghiệm.

Thứ tự ưu tiên khi có xung đột: **Terminal nguyên bản > ổn định tiến trình > account isolation > history/resume > remote > Chat UI**.

## 2. Thuật ngữ và nguyên tắc bất biến

- **Host:** PC/server chạy daemon Tako và provider được hỗ trợ.
- **Client:** Desktop, terminal hoặc mobile remote.
- **Provider:** Adapter Codex hoặc Antigravity.
- **Account:** Tham chiếu danh tính provider; credential nằm trong vùng lưu trữ của provider hoặc hệ điều hành được bảo vệ.
- **Codex home:** Thư mục `CODEX_HOME` độc lập về cấu hình/xác thực/session.
- **Workspace/Project:** Thư mục trên host, có thể là Git repository.
- **Native session:** ID hội thoại và bản ghi do provider sở hữu.
- **Tako session reference:** Tham chiếu được lập chỉ mục, không phải bản sao viết lại.
- **Live task (P2):** Tiến trình/hoạt động provider dạng cấu trúc do daemon quản lý (tách biệt với terminal PTY ở P0–P1).
- **Handoff:** Tạo phiên mới kèm ngữ cảnh chọn lọc/tóm tắt; **khác** native resume.
- **Terminal session:** PTY chạy trên host, có scrollback do daemon quản lý, không chết khi client ngắt kết nối.

**Các quy tắc bắt buộc:** (1) Không trộn credential giữa các home. (2) Không sửa JSONL/database native để resume. (3) Mỗi terminal/task có một chủ thể điều khiển (`controller`); nhiều người xem được (`viewer`), thao tác ghi và resize tuân theo quyền `controller`. (4) Chuyển account AGY là thao tác toàn cục với runtime dùng chung, không phải theo chat. (5) UI phải ghi rõ **Native Resume**, **Fork** hoặc **Context Handoff**. (6) API chỉ bind loopback mặc định và **bắt buộc xác thực kể cả trên localhost** (chống CSWSH/DNS rebinding); remote cần bật thủ công và xác thực. (7) Mọi thao tác file chạy trên host; mobile chỉ thấy thư mục đã cấp quyền.

## 3. Danh sách yêu cầu theo ưu tiên

| Mã | Ưu tiên | Yêu cầu | Điều kiện nghiệm thu |
|---|---|---|---|
| TER-01 | P0 | Terminal-first, shell native | Mở project → terminal tương tác; không cần Chat UI |
| TER-02 | P0 | PTY/ConPTY thật | Codex CLI TUI, ANSI, phím, Ctrl+C, resize hoạt động |
| TER-03 | P0 | Tab terminal + nhiều project | Mở nhiều terminal, cwd/account riêng, không trộn input |
| TER-04 | P0 | Terminal tồn tại độc lập UI | Đóng/mở desktop vẫn attach lại được nếu daemon còn sống |
| TER-05 | P1 | Split pane, tìm scrollback, reconnect | Resize theo controller, redraw TUI sạch, không mất tiến trình |
| ACC-01 | P0 | Thêm Codex account bằng login chính thức | Home riêng và xác thực đúng identity |
| ACC-02 | P0 | Import `CODEX_HOME` | Đăng ký home hiện có, không sửa/xóa dữ liệu gốc |
| ACC-03 | P0 | Chạy Codex account song song | Hai terminal dùng hai home độc lập |
| ACC-04 | P1 | AGY account switch toàn cục | Khóa chuyển, xác minh identity mới, rollback lỗi |
| HIS-01 | P0 | Index native Codex history chỉ đọc | Session ngoài Tako được tìm thấy |
| HIS-02 | P0 | History theo project/account, search/log | First prompt, latest turns, full log theo yêu cầu |
| SES-01 | P0 | Native Codex resume trong terminal | Đúng session ID, cwd và `CODEX_HOME` |
| SES-02 | P2 | Context handoff/fork | Phân biệt với native resume |
| PRO-01 | P0 | Quản lý workspace/project | Chọn folder, cwd, branch, terminal và history |
| CLI-01 | P0 | CLI độc lập GUI | daemon/accounts/projects/history/terminal hoạt động |
| TUI-01 | P1 | TUI trong terminal hệ điều hành | Điều khiển daemon không cần Desktop |
| REM-01 | P1 | Mobile PWA remote terminal | Điều khiển shell host, reconnect, phím bổ trợ |
| REM-02 | P1 | Pairing và quyền remote | Localhost có token + Origin check; remote bật thủ công & auth |
| CHAT-01 | P2 | Chat UI tùy chọn | Chỉ bật với provider capability đã xác minh |
| OPS-01 | P0 | Daemon lifecycle và recovery | Single-instance, Job Object không orphan process, status/stop/log |

P0 phải chạy được end-to-end trên Windows trước khi đầu tư Chat UI.

## 4. Nền tảng và stack kỹ thuật

| Lớp | Công nghệ ưu tiên | Ghi chú |
|---|---|---|
| Host daemon | **Go stable** | Một tiến trình độc lập; goroutine quản lý PTY/WS; serve UI qua `go:embed` |
| HTTP/API | `net/http` + `chi` (tùy chọn) | REST có version; hạn chế dependency |
| WebSocket | `github.com/coder/websocket` hoặc tương đương được đánh giá | Terminal binary stream, auth, Origin check, reconnect |
| Database | SQLite WAL + FTS5 | Ưu tiên **Pure-Go SQLite** (`modernc.org/sqlite` hoặc `ncruces/go-sqlite3`) để không phụ thuộc CGO/MinGW trên Windows; chốt sau benchmark Phase 0 |
| UI duy nhất | **React + TypeScript + Vite + Tailwind CSS 4 + shadcn/ui** | Một SPA responsive duy nhất dùng chung cho Local Web, Desktop (Wails) và Mobile PWA; terminal chiếm diện tích chính |
| Desktop shell | **Wails** (thin wrapper) | Chỉ làm native wrapper (WebView2, system tray, native folder picker, auto-start daemon); không buộc Wails ở Phase 1 |
| Terminal renderer | **xterm.js** + fit addon | Chỉ render terminal, không giả lập shell/runtime |
| Windows PTY | **Windows ConPTY + Job Object** qua thư viện Go đã kiểm chứng | Không dùng `creack/pty` cho Windows; dùng Job Object dọn sạch process tree |
| macOS/Linux PTY | `github.com/creack/pty` hoặc thư viện phù hợp | Chạy shell native |
| Shell | PowerShell / CMD / bash / zsh | Windows Terminal là host UI ngoài, không phải shell |
| CLI | Cobra hoặc standard `flag` | Một binary `tako`, hỗ trợ `--json` |
| TUI | Bubble Tea + Lip Gloss (tùy chọn) | Không viết lại giao diện Codex CLI |
| Mobile | Cùng React UI (responsive PWA) | Remote-only, dùng cùng daemon; khuyến nghị Tailscale HTTPS |
| Testing | Go tests + Vitest + Playwright | Windows E2E, PTY, remote browser |
| Build | Go binary (single binary); Wails installer khi sẵn sàng | Không Docker/WSL bắt buộc |

**Không chọn mặc định:** Rust/Tauri, Electron/Node.js, Redis, Kubernetes, cloud relay hoặc microservice. Có thể thay đổi theo ADR nếu benchmark thực tế hoặc hạn chế tích hợp buộc phải đổi.

**Lưu ý:** Wails là thin desktop shell, không phải daemon và không duy trì bản sao React UI riêng. Daemon phải có thể chạy khi Wails chưa khởi động hoặc đã đóng. Việc chọn Wails v2/v3 và cơ chế packaging cần được xác minh ở Phase 0; không giả định các API beta là ổn định.

## 5. Kiến trúc hệ thống

```text
Windows Desktop (Wails thin shell)   Local Browser / Mobile PWA   CLI/TUI (Go)
                 \                        |                        /
                  +----- Authenticated HTTP/WS (Token + Origin) --+
                                          |
                                    Tako Go Daemon
                        (serves single React UI via go:embed)
                                          |
        +---------------------------------+---------------------------------+
        |                                 |                                 |
 Project/Account                     PTY Manager                     Native History
 Registry                         ConPTY + Job Object                SQLite + FTS5
        |                                 |                                 |
        |                         Native System Shell                       |
        |                          PowerShell/CMD/...                       |
        |                                 |                                 |
        +------------------------- Provider Adapters -----------------------+
                                          |
                                     Codex / AGY
                                 (capability-gated)
```

### Vòng đời và phát hiện Daemon (Discovery & Single-Instance)

- Go daemon sở hữu trạng thái tiến trình terminal, quyền truy cập và việc index. Desktop/web/mobile chỉ là client.
- **Single-instance:** Daemon tạo khóa độc quyền (Windows Named Mutex / lockfile) để ngăn hai instance chạy đè nhau.
- **Runtime discovery:** Khi khởi động, daemon ghi file runtime vào `%LOCALAPPDATA%\tako\daemon.json` (Windows) hoặc `$XDG_RUNTIME_DIR/tako/daemon.json` (Unix) với quyền ACL/permission **chỉ current user được đọc**, chứa `pid`, `addr` (port đang nghe), `version`, và `local_token` sinh ngẫu nhiên mỗi phiên khởi động.
- Desktop/CLI đọc `daemon.json` để kết nối; nếu phát hiện lệch `version` giữa client và daemon đang chạy nền thì cảnh báo rõ để người dùng restart daemon có chủ đích.
- Đóng cửa sổ desktop không tự động dừng daemon. Cần lệnh `start`/`stop`/`status` và shutdown an toàn (dọn Job Object khi dừng daemon có chủ đích).

### 5.1. Hợp đồng Provider Adapter

Thiết kế bằng capability rõ ràng; không mặc định provider nào cũng có đủ tính năng.

```ts
type CapabilityState = 'supported' | 'unsupported' | 'unknown';
interface ProviderCapabilities {
  addAccount: CapabilityState;
  importHome: CapabilityState;
  parallelAccounts: CapabilityState;
  nativeHistoryRead: CapabilityState;
  nativeResume: CapabilityState;
  structuredChat: CapabilityState;
  nativeFork: CapabilityState;
  approvalEvents: CapabilityState;
  globalAccountSwitch: CapabilityState;
}
interface ProviderAdapter {
  id: 'codex' | 'antigravity';
  probe(): Promise<ProviderProbe>;
  capabilities(): ProviderCapabilities;
  listAccounts(): Promise<AccountSummary[]>;
  discoverSessions(scope: DiscoveryScope): AsyncIterable<NativeSessionSummary>;
  resume?(request: ResumeRequest): Promise<TerminalOrTaskHandle>;
  start?(request: StartRequest): Promise<TerminalOrTaskHandle>;
  switchAccount?(accountId: string): Promise<SwitchResult>;
}
```

Đây là hợp đồng khái niệm minh họa bằng TypeScript; triển khai thực tế bằng Go interfaces, sinh API types cho frontend. Capability lấy từ probe thực tế, có trạng thái `supported`/`unsupported`/`unknown`, không hardcode lời hứa.

### 5.2. Tích hợp Codex

- **Mặc định chạy Codex CLI chính thức trong PTY native** để giữ nguyên trải nghiệm terminal. Giao diện máy-máy có cấu trúc (nếu phiên bản được kiểm chứng hỗ trợ) chỉ dành cho chức năng phụ như Chat UI/structured events ở P2; **không parse ANSI/text của terminal để giả làm structured API**.
- Mỗi account được tạo mới có `CODEX_HOME` riêng. Với home import, lưu đường dẫn và quyền truy cập; không copy `auth.json` mặc định.
- Mọi tiến trình được spawn với môi trường tối thiểu, `CODEX_HOME` đúng, working directory đúng, tránh rò biến môi trường giữa các account.
- Luồng `Add Account` chạy lệnh đăng nhập chính thức của Codex trong PTY tương tác (xác minh ở Phase 0 cách xử lý OAuth callback/device code trên local và remote để tránh xung đột port).
- Phát hiện session native từ thư mục được xác minh; parser chịu được JSONL ghi dở, file bị cắt và thay đổi schema.
- Native resume chỉ khi ID/home/project và cách gọi được xác minh. Nếu không thể resume, UI phải báo rõ và cung cấp handoff, không giả thành công.
- Không đọc token để tự gọi API thay Codex; không can thiệp cơ chế quota.

### 5.3. Tích hợp Antigravity — bắt buộc nghiên cứu trước

- Theo giả định sản phẩm, Antigravity dùng **một account active trong runtime dùng chung**. Không hứa chạy đồng thời nhiều account.
- Khảo sát phương pháp Cockpit Tools và tài liệu/giới hạn của Antigravity; chỉ áp dụng cơ chế được xác minh hợp lệ, ổn định.
- Không thiết kế `AGY_HOME` như Codex; không có tính năng import home AGY trong MVP.
- Chuyển account phải có global mutex, kiểm tra tiến trình/task đang chạy, xác nhận hành động có thể làm gián đoạn, kích hoạt account, kiểm tra lại và xử lý thất bại/rollback.
- Khả năng đọc native history, chat tích hợp, ACP và native resume đều **UNKNOWN** cho tới khi có bằng chứng thực nghiệm. Không tạo UI nút bấm giả cho khả năng chưa có.
- Nếu không có chat/resume native khả dụng: chỉ hiển thị các tính năng đã xác minh, ví dụ quản lý account hoặc lịch sử có thể đọc hợp lệ.

## 6. Lập chỉ mục lịch sử native

### 6.1. Mô hình nguồn dữ liệu

File/session store của provider là nguồn chính. SQLite lưu ID, provider, account/home, workspace, thời gian, tiêu đề, prompt đầu, preview cuối, đường dẫn nguồn, offset/hash/checkpoint, trạng thái tương thích và FTS. Không sao chép bí mật hay tự sửa file native.

### 6.2. Pipeline discovery/index

1. Phát hiện home/root từ cài đặt mặc định và home đã import.
2. Probe phiên bản provider, định dạng và quyền truy cập.
3. Quét ban đầu theo trang/batch; bỏ qua file không hợp lệ, không crash toàn hệ thống.
4. Parse tăng dần bằng buffered reader (mở chỉ đọc, có retry ngắn khi gặp Windows sharing violation lúc provider đang rotate/flush file); chấp nhận dòng JSONL cuối đang ghi dở và thử lại sau.
5. Chuẩn hóa metadata/session events vào index; tránh trùng bằng khóa `(provider, home, native_id)`.
6. Cập nhật qua file watcher **có tự động đăng ký watcher cho thư mục con mới tạo** (khắc phục giới hạn non-recursive của `fsnotify` trên Windows), kết hợp quét đối soát định kỳ; không full scan mỗi lần mở app.
7. Nếu file biến mất, đánh dấu `unavailable`/`archived` thay vì âm thầm xóa lịch sử.
8. Cho phép rebuild index hoàn toàn từ nguồn native và backup SQLite trước migration.

### 6.3. Giao diện History

- Bộ lọc **Workspace / Project / All**, provider, account, thời gian, trạng thái.
- Search toàn văn bằng FTS5, sắp xếp cập nhật gần nhất, phân trang và virtual list.
- Nhóm theo project; mỗi session có tiêu đề, provider, account, model nếu có, số lượt, cập nhật gần nhất.
- Khi mở rộng: **First Prompt**, **Latest Turns**, thông tin account, **View Log** (đọc trực tiếp từ file nguồn theo yêu cầu, bao gồm tool calls nếu nguồn có).
- Các thao tác: **Native Resume**, **Resume in New Chat/Fork** khi hỗ trợ, **Handoff** (P2), copy prompt, mở thư mục/project.
- Trạng thái rõ: `resumable`, `history-only`, `source_missing`, `provider_unsupported`, `account_unavailable`.

### 6.4. Resume, Fork và Handoff

- **Native Resume:** tiếp tục đúng native session ID trong provider/home tương thích; không sửa dữ liệu gốc.
- **Fork (P2):** tạo session/nhánh mới từ ngữ cảnh cũ theo cơ chế hợp lệ; Git worktree là tùy chọn và phải xác nhận trước khi thay đổi workspace.
- **Context Handoff (P2):** tạo session mới với phần ngữ cảnh được chọn/tóm tắt, lưu `source_session_id`, `target_session_id`, account/provider đích và cảnh báo có thể mất chi tiết.
- Chuyển account Codex không đồng nghĩa chắc chắn resume xuyên home. Phải thử cơ chế native; nếu không được thì handoff.
- Chuyển account AGY tác động toàn runtime; cần dừng/đợi tiến trình trước, rồi mới handoff hoặc resume nếu đã xác minh.
- Không bao giờ ghi nhãn handoff là resume nguyên bản.

## 7. Quản lý tài khoản

**Codex:** `Add Account` tạo home độc lập và khởi chạy đăng nhập chính thức; `Import Home` đăng ký thư mục hiện có. Cho phép đặt tên, kiểm tra login, chọn account theo session, nhiều tiến trình độc lập, đổi account có chủ đích. Xóa account khỏi danh sách không được xóa home gốc nếu chưa có xác nhận riêng.

**Antigravity:** `Add/Manage Account` theo cơ chế Cockpit Tools đã kiểm chứng; chỉ một active account toàn cục. Hiển thị cảnh báo tiến trình đang chạy, khóa thao tác chuyển đồng thời, xác minh identity mới, không báo thành công khi chưa xác minh. Credential không lưu thô trong SQLite/log.

**Chung:** Phân biệt account reference với bí mật đăng nhập; hỗ trợ trạng thái `ready`/`expired`/`unavailable`/`active`, báo lỗi có hướng xử lý; không xây tự động né quota.

## 8. Projects và Workspaces

- Tự phát hiện project từ đường dẫn trong native sessions; cho phép thêm root thủ công.
- **Chuẩn hóa đường dẫn (Path Canonicalization):** Trên Windows phải chuẩn hóa nhất quán (lowercase chữ cái ổ đĩa, `filepath.Clean`, bỏ tiền tố `\\?\` không cần thiết, xử lý symlink) trước khi nhóm session, tránh tách trùng cùng một project.
- Xử lý nhiều home trỏ cùng project, đường dẫn không còn tồn tại và project đổi tên.
- Hiển thị tên, đường dẫn host, Git branch/status nếu có, terminal đang chạy và lịch sử gần đây của project.
- Workspace trên mobile là thư mục **của host**, không phải filesystem điện thoại.
- Remote chỉ được thao tác trong các root đã cấp quyền; ngăn path traversal, symlink escape và truy cập file ngoài phạm vi.

## 9. Terminal native — tính năng cốt lõi

### 9.1. Định nghĩa

Tako **không xây shell riêng** và **không thay thế terminal của hệ điều hành**. Tako khởi chạy shell/CLI thật trên host, nối vào PTY native (ConPTY trên Windows, PTY trên Unix) và render luồng ký tự bằng xterm.js. `PowerShell`, `cmd.exe`, `bash`, `zsh` là shell; **Windows Terminal** là một ứng dụng terminal bên ngoài. Khi cần có thể mở shell trong Windows Terminal bên ngoài, nhưng việc attach từ desktop/mobile đòi hỏi PTY do daemon sở hữu.

### 9.2. Terminal-first UX

- Mở ứng dụng: khôi phục project/tab cuối hoặc hiện project picker + nút **New Terminal** rõ ràng.
- Mở project: vùng nội dung chính là terminal; không buộc đi qua Chat UI hoặc tạo agent session dạng chat.
- Thanh bên: Projects, Terminals, Native History, Accounts, Settings. Chat UI ở mục phụ khi được hỗ trợ (P2).
- Thanh tab: tên project, shell, provider/account; tạo tab mới, duplicate cấu hình, close, rename.
- Split horizontal/vertical ở P1; focus nhanh bằng bàn phím, resize mượt; không chia sẻ input giữa panes.
- Context menu: Open Shell, Start Codex, Resume Native Session, Copy Path, Open in External Terminal.
- Phím tắt có thể cấu hình, tránh chiếm các phím mà Codex CLI cần; ưu tiên pass-through đến CLI.
- Trạng thái terminal: `running`/`exited`/`disconnected`/`reconnecting`; PID/cwd/account/shell và trạng thái `controller`/`viewer` hiển thị rõ.

### 9.3. Quy trình khởi chạy Codex

1. Chọn project/cwd trên host.
2. Chọn Codex account đã import hoặc đăng nhập; xác minh `CODEX_HOME` tồn tại và hợp lệ.
3. Daemon tạo PTY với cwd và môi trường tối thiểu, set `CODEX_HOME` cho **chính tiến trình con**.
4. Khởi chạy CLI chính thức (`codex` hoặc lệnh hợp lệ đã probe), không dựng giả UI Codex.
5. Luồng stdin/stdout đi qua PTY; lệnh slash, approval, màu sắc, cursor, interactive prompts do Codex xử lý.
6. Khi resume, dùng lệnh/native interface được phiên bản Codex hiện tại hỗ trợ, với đúng home + cwd + session ID; không chỉnh JSONL.

### 9.4. PTY, process và vòng đời

- Mỗi terminal có `terminal_id`, `project_id`, `account_id` tùy chọn, cwd, shell/command, PID/process handle, trạng thái, kích thước (`cols x rows`) và bounded scrollback.
- **Process tree cleanup (Windows):** Mỗi PTY trên Windows phải được gắn vào **Windows Job Object** (`JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`) để khi đóng terminal có xác nhận hoặc dừng daemon, toàn bộ cây tiến trình con (shell + `codex`/node) được dọn sạch, không tạo orphan process.
- Daemon sở hữu process; client chỉ attach/detach; đóng tab phải hỏi khi có tác vụ đang chạy, không đồng nghĩa kill nếu chưa xác nhận.
- Đóng Wails/browser **không tự động dừng daemon**; terminal vẫn chạy nếu daemon còn sống. Nếu daemon chết, tiến trình có thể chết theo — không hứa giữ sống xuyên crash/reboot.
- Hỗ trợ Ctrl+C/interrupt, resize, copy/paste, ANSI, UTF-8, IME, Unicode, bracketed paste khi phù hợp; trên Windows ưu tiên phát hiện `pwsh.exe` (PowerShell 7+) nếu có, thiết lập UTF-8 (codepage 65001) khi spawn `powershell.exe`/`cmd.exe` và kiểm thử ConPTY thực tế.
- **Chính sách đa client (Input & Resize Policy):**
  - Mỗi terminal chỉ có **một `controller`** tại một thời điểm (được quyền gửi input và thay đổi kích thước `cols x rows` của PTY); các client khác ở chế độ `viewer` (chỉ đọc).
  - Client `viewer` (ví dụ Mobile xem terminal đang mở trên Desktop) hiển thị theo kích thước hiện tại của PTY kèm khả năng cuộn/thu phóng, **không tự động ép resize PTY** làm vỡ TUI trên Desktop.
  - Khi muốn thao tác, client chủ động bấm **Take Control** (và tùy chọn **Fit to Screen** nếu muốn resize PTY theo màn hình mình).
- **Reconnect & TUI Redraw:** Output lớn có ring buffer/scrollback có giới hạn, backpressure, rate limits và sequence cursor để reconnect. Riêng với TUI toàn màn hình (alternate screen buffer), khi client attach/reconnect phải hỗ trợ cơ chế **kích hoạt vẽ lại khung hình** (ví dụ re-trigger resize refresh qua ConPTY/SIGWINCH) để không bị vỡ giao diện do replay byte cắt giữa chừng. Không lưu bí mật terminal ra log mặc định.
- Không yêu cầu cài `node-pty`; thư viện Go/ConPTY cụ thể được chọn qua spike và ADR.

### 9.5. Kiểm thử bắt buộc

- PowerShell/CMD + Codex CLI thật trên Windows, kiểm tra `/status`, `/help`, resume, prompt nhập, approval và Ctrl+C theo phiên bản thực tế.
- Terminal ANSI full-screen, resize liên tục, paste Unicode tiếng Việt, tab switching, disconnect/reconnect (kiểm tra redraw TUI), đóng desktop và dọn process tree bằng Job Object.
- Hai Codex account khác nhau chạy song song với hai `CODEX_HOME`, không rò môi trường/credential.
- Desktop + Mobile cùng attach một terminal: kiểm tra quyền `controller`/`viewer`, không làm vỡ layout lẫn nhau.
- Mở terminal bên ngoài (Windows Terminal) là tùy chọn, không được giả là terminal có thể attach remote nếu chưa có cơ chế quản lý PTY tương ứng.

## 10. Mobile Remote — terminal là mặc định

Mobile chỉ là client kết nối **Go daemon trên PC/server** (dùng chung một React UI responsive), không chạy Codex/AGY hay giữ provider credential. **Màn hình ưu tiên khi chọn project là Terminal**, không phải Chat.

- **Hosts/Pairing:** ghép nối, chọn host, tình trạng online, thu hồi thiết bị.
- **Projects:** chọn workspace host, terminal đang chạy, account gắn với từng tab.
- **Terminal:** xem output thật, nhập lệnh, nút **Take Control / Fit**, Ctrl/Esc/Tab/mũi tên, copy/paste, keyboard toolbar, scrollback, reconnect.
- **History:** tìm native sessions, preview, mở log, bấm Resume → mở terminal gắn đúng account/home.
- **Accounts:** xem/switch trong phạm vi quyền; AGY switch là global, cần xác nhận.
- **Chat (P2):** tùy chọn, chỉ khi adapter hỗ trợ cấu trúc thật.

**Kênh kết nối & yêu cầu HTTPS cho PWA:**

- Service Worker (cài đặt PWA trên iOS Safari / Android Chrome) và Clipboard API **bắt buộc chạy qua HTTPS có chứng chỉ hợp lệ**.
- **Phương án khuyến nghị chuẩn:** **Tailscale (`tailscale serve`)** — cung cấp HTTPS/TLS hợp lệ tự động, không cần mở port router, không cần tự cài self-signed cert và không cần cloud relay.
- **Phương án dự phòng:** LAN HTTP thuần chỉ hỗ trợ chạy như web app trong trình duyệt (không cam kết cài đặt PWA hoặc Clipboard API đầy đủ).
- Mặc định daemon chỉ bind loopback; bật remote là hành động thủ công có pairing và xác thực. Không đưa shell điều khiển ra Internet công khai không bảo vệ.
- Reconnect phải attach lại `terminal_id`, không tạo shell/Codex process mới.

## 11. Đặc tả Desktop UI — Terminal-first

**Bố cục mặc định:** sidebar trái Projects/History/Accounts; top bar có project, account, New Terminal, split; **vùng trung tâm là terminal xterm.js** với tabs/panes; bottom status bar có daemon/host/cwd/provider. Không đặt Chat UI làm màn hình chính.

**Hành vi chính:**

1. Khởi động nhanh, chọn project hoặc khôi phục workspace gần nhất.
2. `New Terminal` mở shell native; `Start Codex` mở Codex CLI trong terminal mới với account được chọn.
3. Chọn account trên terminal mới; đổi account không được lén thay đổi credential của terminal đang chạy.
4. `History` là sidebar/panel; bấm Resume mở terminal mới hoặc attach vào phiên phù hợp; ghi rõ loại Resume/Handoff.
5. Đổi project không kill các terminal khác; tab/pane vẫn giữ session.
6. UI phải có loading/error/expired/disconnected states, keyboard shortcuts và khả năng điều khiển không dùng chuột.
7. Chat UI (P2) có thể bật qua view switch sau này, nhưng không thay thế terminal, không bắt buộc dùng Chat UI để resume.
8. Đóng cửa sổ desktop không kill daemon; có tùy chọn Stop Daemon rõ ràng, xác nhận hậu quả.

**Nguyên tắc hiệu năng:** virtualize history, lazy load logs, không render hàng nghìn dòng output bằng React; dùng xterm.js cho terminal; tách terminal I/O khỏi state rerender toàn ứng dụng.

**Không có control giả:** tính năng AGY/chat chưa xác minh phải ẩn hoặc hiển thị unavailable có lý do.

## 12. CLI và TUI

Một binary **`tako`** chạy độc lập với Desktop, có `--json` cho automation. Cú pháp dự kiến (không khẳng định đã triển khai):

```bash
tako daemon start
tako daemon status
tako daemon stop
tako ui                           # Mở Web UI cục bộ kèm one-time bootstrap auth
tako accounts list --json
tako accounts add codex
tako accounts import codex --home "C:\Users\Me\.codex"
tako projects add "C:\Projects\Game"
tako projects list
tako terminal new --project game --shell powershell
tako terminal new --project game --account codex-a --command codex
tako terminal list
tako terminal attach <terminal-id>
tako history list --project game
tako history search "combat"
tako sessions resume <session-id> --account codex-a
tako tui
```

**TUI (P1)** dùng Bubble Tea: duyệt project/account/history/terminal; khi attach interactive CLI phải pass-through/PTY đúng, không dựng lại Codex TUI. Lệnh `attach` trong CLI yêu cầu xử lý terminal raw mode, resize và detach rõ ràng. CLI và desktop/mobile cùng gọi daemon/API (xác thực qua `daemon.json`), không tạo state cạnh tranh.

## 13. Thiết kế dữ liệu SQLite ban đầu

### Nhóm bảng cốt lõi (P0–P1)

- `hosts`: host ID, tên, trạng thái, cấu hình listen.
- `providers`: provider ID, phiên bản đã probe, capability JSON, timestamp.
- `accounts`: account ID, provider, display name, home reference, trạng thái; **không lưu token**.
- `projects`: project ID, đường dẫn đã chuẩn hóa (canonical path), tên, Git metadata.
- `native_sessions`: khóa duy nhất `(provider, home/account, native_id)`, project, title, timestamps, source path, availability, resumability, index checkpoint.
- `session_previews`: first prompt, latest turns, metadata hiển thị.
- `session_fts`: FTS5 cho title/prompt/nội dung có thể lập chỉ mục an toàn.
- `terminal_sessions`: PTY ID, project, shell, account/home reference, cwd, PID/host handle, controller client ID, kích thước hiện tại, trạng thái, scrollback checkpoint; không lưu nội dung nhạy cảm mặc định.
- `paired_devices`: thiết bị, quyền (ACL), khóa/credential tham chiếu, trạng thái thu hồi.
- `settings` và `schema_migrations`.

### Nhóm bảng mở rộng (P2 — không tạo sớm ở Phase 1)

- `live_tasks`: task ID, session reference, account, provider, owner, state, event cursor (chỉ dùng khi có structured chat/ACP).
- `session_events_index`: event references/offsets phục vụ structured log/chat.
- `handoffs`: nguồn, đích, account/provider, loại và thời gian.

Yêu cầu migration có transaction, WAL, index phù hợp, backup trước nâng cấp; khóa ngoại và unique constraint tránh session trùng. FTS có thể rebuild từ native files; dữ liệu nhạy cảm không ghi vào DB/log.

## 14. API và sự kiện realtime

API versioned, typed, validate đầu vào; **mọi endpoint đều yêu cầu xác thực** (kể cả localhost, ngoại trừ phần tối thiểu cần cho health/pairing handshake theo thiết kế bảo mật).

### Endpoints cốt lõi (P0–P1)

```text
GET    /api/v1/health
GET    /api/v1/capabilities
GET    /api/v1/accounts
POST   /api/v1/accounts/codex
POST   /api/v1/accounts/codex/import
DELETE /api/v1/accounts/{id}
POST   /api/v1/accounts/antigravity/switch   # P1 (capability-gated)
GET    /api/v1/projects
POST   /api/v1/projects
DELETE /api/v1/projects/{id}
GET    /api/v1/sessions
GET    /api/v1/sessions/{id}
GET    /api/v1/sessions/{id}/log             # Đọc log theo yêu cầu từ file nguồn
POST   /api/v1/sessions/{id}/resume
GET    /api/v1/terminals
POST   /api/v1/terminals
DELETE /api/v1/terminals/{id}
POST   /api/v1/terminals/{id}/resize         # Chỉ controller được phép
POST   /api/v1/terminals/{id}/control        # Giành quyền controller (takeover)
POST   /api/v1/remote/pair                   # P1
GET    /api/v1/remote/devices                # P1
DELETE /api/v1/remote/devices/{id}           # P1
POST   /api/v1/ws-ticket                     # Cấp WS ticket ngắn hạn dùng 1 lần (cho browser)
WS     /api/v1/events
WS     /api/v1/terminals/{id}/stream
```

### Endpoints mở rộng (P2 — chỉ bật khi có capability tương ứng)

```text
POST   /api/v1/sessions/{id}/handoff
POST   /api/v1/tasks/{id}/cancel
```

Dùng event envelope có `event_id`, `sequence`, `timestamp`, `type`, `payload`; hỗ trợ replay từ cursor, chống xử lý trùng, backpressure.
- **Events P0–P1:** `terminal.created`, `terminal.exited`, `terminal.control_changed`, `account.changed`, `history.updated`, `daemon.status`. (Dữ liệu terminal stream đi qua binary WS riêng `/api/v1/terminals/{id}/stream`).
- **Events P2:** `task.started`, `chat.delta`, `tool.started`, `approval.requested`, `task.completed`, `task.failed`.

Các lệnh có tác động phải có authorization và idempotency khi phù hợp. Không trả secret trong API.

## 15. Bảo mật, riêng tư và độ tin cậy

- **Bảo mật Localhost & Reverse Proxy (chống RCE / CSWSH / DNS Rebinding):**
  - API bind `127.0.0.1` mặc định và **bắt buộc xác thực ngay cả cho kết nối cục bộ**; **không bao giờ** miễn xác thực dựa trên IP nguồn `127.0.0.1` (vì reverse proxy như `tailscale serve` chuyển tiếp traffic từ mạng ngoài vào loopback).
  - CLI và Wails đọc `local_token` từ file `daemon.json` (Windows ACL / POSIX `0600` chỉ current user được đọc) và gửi qua `Authorization: Bearer`.
  - Với trình duyệt cục bộ (Phase 1 chưa có Wails): lệnh `tako ui` mở trình duyệt bằng **one-time bootstrap code** để đổi lấy cookie `HttpOnly; SameSite=Strict` rồi redirect xóa code khỏi URL. WebSocket trên browser xác thực bằng `HttpOnly` cookie (kèm kiểm tra `Origin`) hoặc **one-time WS ticket ngắn hạn** (`POST /api/v1/ws-ticket`), không đưa token dài hạn lên URL query string.
  - Từ chối mọi HTTP/WS request có `Origin` hoặc `Host` header không nằm trong allowlist (chống CSWSH và DNS Rebinding); cho phép cấu hình thêm domain remote tin cậy (ví dụ domain `*.ts.net` khi dùng `tailscale serve`).
- **Bảo mật Remote:** Bật remote là hành động có chủ đích, có pairing, xác thực, phân quyền (ACL), khuyến nghị Tailscale HTTPS hoặc kênh TLS tương đương. Không công khai API điều khiển terminal ra Internet không bảo vệ; hỗ trợ thu hồi thiết bị và session.
- Không lưu token provider thô trong SQLite/log; ưu tiên kho bí mật của OS/provider, không tự trích xuất credential.
- Giới hạn root project được phép truy cập; chống path traversal và symlink escape.
- Sanitize Markdown/HTML và tool output, không thực thi script từ nội dung hiển thị.
- Giới hạn request, kích thước message, tốc độ stream, số terminal, hàng đợi sự kiện và scrollback.
- Sanitize môi trường tiến trình; không rò credential của home A sang home B.
- Index native history chỉ đọc, không chiếm exclusive lock hoặc ghi ngược; chịu được provider ghi đồng thời.
- Backup database trước migration; có khả năng rebuild index từ nguồn native.
- Parser theo phiên bản; fixture kiểm thử; khi provider đổi định dạng phải fail-safe và báo không tương thích.

## 16. Mục tiêu hiệu năng (chưa phải kết quả đo)

- Go daemon idle: **mục tiêu ≤ 80 MB RAM** trên Windows tham chiếu, **không tính** Codex/AGY, PTY đang chạy và WebView; đo lại bằng benchmark.
- Khởi động daemon và mở terminal đầu tiên: mục tiêu nhanh, đo p50/p95 trên máy Windows thực; không khẳng định con số trước benchmark.
- Desktop Wails/WebView idle: mục tiêu nhẹ hơn một ứng dụng Electron tương đương, nhưng phải so sánh cùng workload.
- History đã index 10.000 session: mục tiêu tải trang đầu ≤ 1,5 giây; FTS p95 ≤ 300 ms trên corpus mẫu.
- Echo terminal qua LAN: mục tiêu ≤ 100 ms khi shell phản hồi tức thì, không tính lệnh chạy.
- Reconnect mobile LAN/Tailscale: mục tiêu ≤ 3 giây sau khi mạng ổn định.
- Không full-scan native history mỗi lần mở; index incremental; ring buffer terminal có giới hạn; không để stream làm nghẽn UI.

Các số trên là **SLO đề xuất**, không phải benchmark đã xác minh.

## 17. Cấu trúc repository đề xuất

```text
tako/
├── cmd/
│   └── tako/                     # Go CLI entrypoint: daemon, accounts, history, terminal, tui
├── internal/
│   ├── daemon/                   # Lifecycle, single-instance lock, daemon.json discovery
│   ├── api/                      # HTTP/WS, local/remote auth, Origin check, go:embed UI
│   ├── accounts/                 # Account registry, CODEX_HOME isolation
│   ├── providers/
│   │   ├── codex/                # Codex CLI/native session adapter
│   │   └── antigravity/          # Capability-gated AGY adapter
│   ├── terminal/                 # PTY manager, controller/viewer, buffer, lifecycle
│   │   ├── windows/              # ConPTY + Windows Job Object implementation
│   │   └── unix/                 # POSIX PTY implementation
│   ├── history/                  # Native read-only indexer + recursive watcher
│   ├── projects/                 # Workspace registry + path canonicalization
│   ├── storage/                  # SQLite/FTS/migrations
│   ├── remote/                   # Pairing/permissions
│   └── config/
├── apps/
│   ├── ui/                       # Một React + Vite responsive SPA duy nhất (Desktop + Mobile PWA)
│   └── desktop/                  # Thin Wails wrapper (WebView2, tray, folder picker, auto-start)
├── packages/
│   └── contracts/                # OpenAPI/TS types, WS events
├── docs/
│   ├── README.md                 # Mục lục tài liệu (Docs Hub)
│   ├── spec/                     # Đặc tả sản phẩm & kỹ thuật (tako-spec-v1.1.md, archive/)
│   ├── architecture/             # Thiết kế chi tiết BE (backend-design.md) & FE (frontend-design.md)
│   ├── research/                 # Bằng chứng probe Codex/AGY/Wails/ConPTY/SQLite
│   ├── adr/                      # Quyết định kỹ thuật
│   └── implementation-plan.md
├── fixtures/                     # Session mẫu đã ẩn thông tin nhạy cảm
├── tests/                        # Integration/E2E
├── go.mod
├── pnpm-workspace.yaml
└── README.md
```

**Một Go daemon binary** (kèm `apps/ui` được nhúng bằng `go:embed`), không tách thành microservices và không nhân đôi mã nguồn React cho desktop/web. Wails desktop là thin client có thể khởi chạy/attach daemon nhưng không sở hữu vòng đời của daemon.

## 18. Lộ trình triển khai — terminal trước chat

### Phase 0 — Nghiên cứu và spike khả thi (bắt buộc)

- Probe Codex CLI chính thức: phiên bản, login OAuth trong PTY, `CODEX_HOME`, native history/resume, tương tác TUI và approval.
- Spike **Go + Windows ConPTY + Job Object**: PowerShell, CMD, chạy Codex CLI thật, ANSI, resize, Ctrl+C, Unicode, đóng client/attach lại (kiểm chứng redraw TUI) và kiểm chứng không để lại orphan process.
- Spike **Pure-Go SQLite + FTS5** trên Windows với corpus giả lập 10.000 sessions để chốt không phụ thuộc CGO/MinGW (hoặc có ADR nếu bắt buộc CGO).
- Spike Go daemon lifecycle (`daemon.json`, single-instance lock, local token + Origin check) và xterm.js trong trình duyệt; đo độ trễ và RAM.
- Đánh giá Wails version/API/packaging và WebView2 (vai trò thin wrapper); chọn theo ADR sau spike, không buộc desktop shell từ đầu.
- Probe Antigravity: cơ chế switch account, history/resume, phạm vi global runtime; đánh dấu `VERIFIED`/`UNSUPPORTED`/`UNKNOWN`.
- **Gate:** demo terminal Codex thật trong browser kết nối Go daemon (có local auth), không giả lập UI; hai `CODEX_HOME` tách biệt; kill tab/daemon dọn sạch process con.

### Phase 1 — Go daemon + terminal-first Codex vertical slice

- CLI `tako daemon`, Go API/WS (có local auth + Origin check), PTY manager Windows (Job Object + controller/viewer), project registry (canonical path), account add/import và `CODEX_HOME` isolation.
- React terminal workspace duy nhất (`apps/ui`, serve qua `go:embed`): New Terminal, Start Codex, tabs, output/input, cwd, account.
- Native Codex history read-only (incremental + recursive watcher), search FTS5, preview, resume vào terminal với đúng home/session.
- **Gate:** hai Codex account chạy song song; resume session native; đóng browser không dừng terminal; CLI không cần desktop.

### Phase 2 — Desktop shell và UX terminal hoàn thiện

- Đóng gói Wails thin wrapper nếu spike đạt; sidebar project/history/account, terminal tabs, shortcuts, trạng thái daemon, system tray, native folder picker.
- Split panes, bounded scrollback, keyboard focus, restore workspace references, external terminal option.
- **Gate:** toàn bộ P0 trên Windows desktop, Codex slash commands và approval không bị phá; đóng Wails không kill daemon.

### Phase 3 — Remote mobile terminal

- Pairing, auth, ACL, hướng dẫn Tailscale HTTPS (`tailscale serve`), WebSocket replay + TUI redraw, reconnect, nút Take Control/Fit, PWA mobile terminal keyboard toolbar.
- History/project/account remote; Chat UI **không phải điều kiện qua phase**.
- **Gate:** điện thoại attach terminal Codex đang chạy khi desktop đã đóng; không sinh terminal trùng; không phá layout desktop khi chỉ ở chế độ viewer; quyền remote đúng.

### Phase 4 — Antigravity theo capability thực tế

- Account registry/switch toàn cục theo cơ chế được xác minh; history nếu hợp lệ; terminal launch hoặc structured integration chỉ khi được chứng minh.
- **Gate:** switch có kiểm chứng/rollback, không ảnh hưởng sai các tiến trình khác, không quảng cáo tính năng unsupported.

### Phase 5 — TUI, handoff, Chat UI tùy chọn và release

- Bubble Tea TUI, handoff/fork tùy khả năng, structured Chat UI (`live_tasks`) chỉ nếu provider API hỗ trợ, security/performance audits, installer, docs.
- **Gate:** regression/E2E Windows đạt; bản phát hành có log lỗi rõ ràng, không mock chức năng chưa có.

## 19. Ma trận kiểm thử và nghiệm thu

**Terminal P0:** PowerShell/CMD thật; Codex CLI chạy nguyên bản; `/status`/lệnh slash theo phiên bản; ANSI, cursor, prompt tương tác, approval, Unicode tiếng Việt, resize, Ctrl+C, output lớn, đóng/mở UI, redraw TUI khi reconnect, terminal tab switching, cwd, dọn sạch process tree bằng Job Object.

**Account isolation:** Hai home Codex A/B cùng chạy; kiểm tra account/credential từng process; import không sửa file; home lỗi/hết hạn có thông báo; xóa account reference không xóa home.

**History/Resume:** Session tạo ngoài Tako xuất hiện (kể cả trong thư mục con mới tạo); JSONL đang ghi/khuyết hoặc sharing violation không crash; native resume đúng session/home/project; handoff (P2) có ID mới và nhãn riêng; source file biến mất thì báo rõ.

**Remote:** Mobile attach terminal host thật qua Tailscale HTTPS; keyboard toolbar, Take Control/Fit, không ép resize khi chỉ là viewer, reconnect; mất mạng không kill shell; không tạo terminal trùng.

**Bảo mật:** loopback mặc định **có bắt buộc `local_token` và kiểm tra `Origin`/`Host`** (chặn CSWSH); auth bắt buộc khi remote; revoke hiệu lực; path scope/symlink kiểm tra; token không xuất hiện trong log/DB; history parser chỉ đọc; môi trường home không trộn.

**Đa nền tảng:** Windows 10/11 + WebView2 làm chuẩn; macOS/Linux sau khi PTY adapter được kiểm thử; Android Chrome/iOS Safari cho PWA. **Không tuyên bố tương thích nền tảng chưa kiểm thử.**

## 20. Định nghĩa hoàn thành (Definition of Done)

Một tính năng chỉ được coi là xong khi có: triển khai hoạt động thật; phát hiện capability; UX và xử lý lỗi được ghi rõ; unit/integration test; kiểm tra bảo mật; cập nhật API/schema; kiểm tra hồi quy hiệu năng nếu phù hợp; không có nút giả; README/ADR cập nhật. Các luồng cốt lõi phải được demo end-to-end với provider thực trên host, không chỉ fixture/mock.

## 21. Quy tắc bắt buộc dành cho AI coding agent

1. Đọc hết đặc tả; kiểm tra repo và làm Phase 0 trước, không scaffold mọi module một cách mù quáng.
2. Viết `docs/implementation-plan.md` gồm task nhỏ, phụ thuộc, test nghiệm thu, rủi ro; cập nhật checkbox tiến độ.
3. Ghi quyết định vào ADR; giao diện bên thứ ba chưa xác minh phải ghi `UNKNOWN`.
4. Làm theo lát cắt end-to-end: Go daemon → ConPTY + Job Object → Codex CLI thật → Authenticated WS → xterm.js → test. Hoàn thiện terminal-first Codex trước khi làm AGY/chat theo suy đoán.
5. Ưu tiên API/protocol chính thức và hành vi CLI có tài liệu; không sửa native session để ép resume hoặc tái sử dụng credential.
6. Native history chỉ đọc; SQLite chỉ lưu index/metadata Tako; không tạo trước bảng/event P2 ở Phase 1.
7. Cách ly credential; bảo mật cả localhost (token + Origin check); khóa chuyển AGY toàn cục; không xây bypass quota hoặc trích xuất token trái phép.
8. Báo lỗi rõ ràng và dùng capability flags; không có control giả hoặc thông báo thành công giả.
9. Test bằng fixture đã ẩn thông tin và smoke test provider thật; không commit `auth.json`, token, session riêng tư hay đường dẫn cá nhân.
10. Sau mỗi phase, báo file đã thay đổi, lệnh/test đã chạy, tiêu chí đạt/chưa đạt, vấn đề còn lại và bước tiếp theo. Không tuyên bố xong khi thiếu bằng chứng test.

## 22. Prompt khởi đầu giao AI coding agent

> Hãy triển khai **Tako**, ứng dụng quản lý AI coding agent **Terminal-first**, theo tài liệu này (v1.1). **Ưu tiên tuyệt đối terminal CLI thật**, không xây Chat UI trước. Stack: Go daemon độc lập (kèm single-instance lock, `daemon.json`, local auth + Origin check), SQLite/FTS5 (ưu tiên Pure-Go), **một** React + xterm.js UI duy nhất serve qua `go:embed`; Windows ConPTY + Job Object và shell PowerShell/CMD native; Wails chỉ là thin desktop wrapper sau khi chứng minh core chạy tốt. Codex dùng CLI chính thức với mỗi account một `CODEX_HOME`; native history index chỉ đọc và resume đúng session/home. Mobile PWA chỉ remote đến daemon (khuyến nghị Tailscale HTTPS), không chạy agent trên điện thoại. Bắt đầu **Phase 0**: probe Codex và Antigravity, làm spike ConPTY + Job Object + Codex CLI thực tế, xterm.js/WS, benchmark Pure-Go SQLite FTS5, đo hiệu năng; viết `docs/research/*`, ADR và `docs/implementation-plan.md`. Sau đó hoàn thiện Phase 1 end-to-end: Go daemon → PTY → Codex CLI → React terminal → history/resume → tests. Không viết shell giả, không mô phỏng Codex, không đoán API AGY, không tạo control giả. Báo rõ lệnh test, bằng chứng, những phần chưa xác minh sau mỗi phase.

## 23. Những câu hỏi phải giải quyết ở Phase 0

- Phiên bản Codex nào được cài và API/giao thức chạy có cấu trúc, resume nào được hỗ trợ?
- Luồng đăng nhập chính thức của Codex (`codex login` — browser OAuth callback hay device code) hoạt động ra sao khi chạy trong PTY của daemon, làm sao xác nhận login thành công và lấy metadata account mà không đọc/copy token thô?
- Native session ID/file được ánh xạ thế nào giữa các home đã import và archived sessions?
- Phiên bản AGY, nền tảng và cơ chế chuyển account nào được phép, ổn định?
- AGY native history có đọc được từ bên ngoài không? Runtime chính thức có hỗ trợ external chat/resume không?
- Host nào thực sự chạy được Antigravity? Server headless có phương án fallback nào?
- Go ConPTY adapter nào hoạt động đúng trên Windows với Codex TUI, Ctrl+C, resize, Unicode, reconnect redraw và Windows Job Object để dọn sạch process tree?
- Pure-Go SQLite (`modernc.org/sqlite` hoặc `ncruces/go-sqlite3`) có đạt SLO FTS5 (p95 ≤ 300 ms trên 10.000 sessions) trên Windows mà không cần CGO/MinGW không?
- Cơ chế detach/attach của Go daemon (`daemon.json`, single-instance lock) có duy trì terminal khi đóng Wails không?
- Wails phiên bản nào phù hợp Windows cho vai trò thin wrapper (WebView2, tray, folder picker, auto-start daemon)?
- Pairing remote tối thiểu nào an toàn trên Tailscale HTTPS / LAN mà không cần cloud?
- Benchmark tài nguyên nào phù hợp để chứng minh Tako “nhẹ” so với Orca/Cockpit thực tế?

---

**Giới hạn đặc tả:** Tài liệu xác định hành vi mong muốn và ràng buộc triển khai, **không chứng nhận** tính tương thích của bên thứ ba, quyền sử dụng tên thương mại hoặc API reverse-engineered. Phải xác minh độc lập trước khi cam kết với người dùng.
