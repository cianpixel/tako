# Tako

Build/deploy Hub Go: `pnpm build:hub` (current machine) or
`pnpm build:hub:botkeep` (Linux amd64 + web upload parts below 4 MB).

Run the complete Hub on Windows (builds the Hub UI and Go server first):

```powershell
pnpm hub:start
# Reuse the existing executable:
pnpm hub:start -SkipBuild
# Choose a port and database:
pnpm hub:start -Listen 0.0.0.0:9092 -Db ./tako-hub-data/hub.sqlite
# HTTPS with your certificate and private key:
pnpm hub:start -Listen :8443 -TlsCert C:/certs/fullchain.pem -TlsKey C:/certs/privkey.pem
```

Default URL: `http://localhost:8088`; database: `tako-hub-data/hub.sqlite`
relative to the repository. Stop with Ctrl+C. Existing `TAKO_HUB_LISTEN`,
`TAKO_HUB_DB`, `TAKO_HUB_TLS_CERT` and `TAKO_HUB_TLS_KEY` environment variables
are respected; command arguments override them. The first start prints the
generated admin password. `hub:dev` starts only the frontend development server.
See [Botkeep / aaPanel deployment commands](deploy/botkeep/README.md) for startup,
HTTPS and updates. Hub UI and PC workspace UI have separate builds.

**Tako** là không gian làm việc **Terminal-first** gọn nhẹ cho AI coding agent — ưu tiên chạy cục bộ trên Windows (sau đó mở rộng macOS/Linux), quản lý nhiều tài khoản độc lập, lập chỉ mục lịch sử native chỉ đọc, native resume minh bạch và điều khiển từ xa qua Mobile PWA.

> **Trạng thái dự án:** Hoàn tất triển khai **Phase 0 → Phase 5** trên Windows (`tako.exe` + `tako-desktop.exe`). Sẵn sàng chạy thực tế với OpenAI Codex CLI và Google Antigravity CLI.

---

## Khởi chạy nhanh (Windows)

```powershell
# Cách 1: Mở ứng dụng Desktop (Wails thin wrapper — tự khởi chạy daemon ngầm)
.\tako-desktop.exe

# Cách 2: Chạy Go Daemon & mở trên trình duyệt cục bộ
.\tako.exe daemon start
.\tako.exe ui

# Cách 3: Dùng TUI ngay trong terminal hệ điều hành
.\tako.exe tui

# Cách 4: Bật Mobile Remote PWA qua Tailscale HTTPS
.\tako.exe daemon start --trusted-origin "*.ts.net"
tailscale serve --bg http://127.0.0.1:47821
.\tako.exe remote pair
```

Xem hướng dẫn chi tiết remote tại [docs/security/remote-tailscale-guide.md](./docs/security/remote-tailscale-guide.md).

Các lệnh `pnpm dev`, `pnpm build` và `pnpm build:win` mặc định đóng gói ConPTY
Microsoft đi kèm để hỗ trợ preview ảnh SIXEL/Kitty. Khi cần dùng ConPTY hệ thống,
chạy `pnpm dev:system-conpty`, `pnpm build:system-conpty` hoặc thêm `-SystemConPTY`
vào script PowerShell. Xem [tùy chọn runtime](internal/conptyruntime/README.md).

---

## Triết lý cốt lõi

1. **Terminal nguyên bản là trung tâm:** Mở Tako hoặc mở project là vào terminal thật (PowerShell/CMD + ConPTY + xterm.js) nhanh nhất có thể. Không viết shell giả lập, không ép đi qua Chat UI.
2. **Nguồn sự thật thuộc về Provider:** Session và credential thuộc về OpenAI Codex CLI / Google Antigravity. Tako chỉ đọc/lập chỉ mục metadata + FTS5 trong SQLite, không sửa file JSONL native để ép resume.
3. **Cách ly & Minh bạch tài khoản:**
   - Mỗi Codex account có `CODEX_HOME` riêng, chạy song song độc lập.
   - Mỗi Workspace có thể gắn **Account mặc định**, History hiển thị rõ **Account cuối (Last used)**, và hộp thoại Resume luôn chỉ rõ cả hai trước khi khởi chạy.
   - Antigravity dùng cơ chế global runtime switch có khóa và kiểm chứng theo capability thực tế.
4. **Một Go Daemon độc lập + Một React UI duy nhất:**
   - Go daemon sở hữu PTY (kèm Windows Job Object), history indexer và bảo mật (local token + Origin check). Đóng giao diện desktop không làm chết terminal đang chạy.
   - Một SPA React responsive duy nhất (`apps/ui`) phục vụ cả Local Browser, Wails thin desktop wrapper và Mobile PWA (khuyến nghị qua Tailscale HTTPS).

**Thứ tự ưu tiên khi có xung đột:**
`Terminal nguyên bản > Ổn định tiến trình > Account isolation > History/Resume > Remote > Chat UI`

---

## Stack kỹ thuật dự kiến

| Lớp | Công nghệ | Vai trò |
|---|---|---|
| **Daemon & CLI** | Go (single binary `tako`) | Quản lý PTY, API/WS, SQLite indexer, serve UI qua `go:embed` |
| **Database** | SQLite WAL + FTS5 (ưu tiên Pure-Go) | Metadata, history index, tìm kiếm toàn văn |
| **Windows PTY** | Windows ConPTY + Job Object | Chạy shell/CLI thật, dọn sạch cây tiến trình con |
| **Frontend UI** | React + TypeScript + Vite + Tailwind CSS 4 + shadcn/ui + xterm.js | Một SPA responsive duy nhất cho Desktop, Web và Mobile PWA |
| **Desktop Shell** | Wails (thin wrapper — từ Phase 2) | WebView2, system tray, native folder picker, auto-start daemon |
| **Remote Mobile** | Mobile PWA + Tailscale HTTPS (`tailscale serve`) | Remote client vào daemon trên host, không chạy agent trên điện thoại |

---

## Tài liệu dự án

Xem mục lục đầy đủ tại [docs/README.md](./docs/README.md):

- **Đặc tả sản phẩm & kỹ thuật (chuẩn hiện hành):** [docs/spec/tako-spec-v1.1.md](./docs/spec/tako-spec-v1.1.md)
- **Thiết kế chi tiết Backend (Go Daemon, SQLite, API, WS):** [docs/architecture/backend-design.md](./docs/architecture/backend-design.md)
- **Thiết kế chi tiết Frontend (React SPA, UX Flows, Resume Picker):** [docs/architecture/frontend-design.md](./docs/architecture/frontend-design.md)
- **Bằng chứng nghiên cứu Phase 0:** `docs/research/` *(sẽ cập nhật trong Phase 0)*
- **Quyết định kiến trúc (ADR):** `docs/adr/` *(sẽ cập nhật trong Phase 0)*

---

## Lộ trình triển khai

- [x] **Phase 0 — Research & Feasibility Spike:** Probe Codex CLI (`0.171.0`), Antigravity (`1.5.14`), spike Go ConPTY + Job Object + xterm.js, benchmark Pure-Go SQLite FTS5 (`p95 = 11.51 ms` / 10k sessions), viết `docs/research/*`, ADRs và `docs/implementation-plan.md`.
- [x] **Phase 1 — Go Daemon + Terminal-first Codex Vertical Slice (P0):** Daemon (local auth + Origin check), PTY manager, account add/import (`CODEX_HOME`), native history + FTS5 + Resume Account Picker, React UI (`go:embed`), CLI.
- [x] **Phase 2 — Desktop Shell & UX Hoàn thiện:** Wails thin wrapper (`tako-desktop.exe`), split panes (tối đa 4 panes), Command Palette (`Ctrl+Shift+P`), keyboard shortcuts pass-through, Global Events WS, External Terminal.
- [x] **Phase 3 — Mobile Remote Terminal (P1):** Pairing 6 số, Device Token (SHA-256) + Revocation, Tailscale HTTPS guide, Mobile PWA (`manifest.webmanifest`, `sw.js`), Mobile Key Toolbar, `Take Control / Fit`.
- [x] **Phase 4 — Antigravity theo Capability thực tế:** Đọc chỉ đọc `history.jsonl` (tránh lock DB), `agy --conversation` native resume, mở AGY CLI trong terminal, khóa `globalAccountSwitch = unsupported` (không tạo nút giả).
- [x] **Phase 5 — TUI, Context Handoff & Release Audit:** Bubble Tea TUI (`tako tui`), Context Handoff xuyên `CODEX_HOME` (phân biệt rõ với Native Resume), full security/integration test suite. *(Structured Chat UI giữ tùy chọn cho bản sau, đúng nguyên tắc Terminal-first.)*
- [x] **v1.2 — Pro Workspace, Git Worktrees & UX/UI Polish:** First-class Git Worktrees (`git worktree add/list/remove` kèm dirty check), cây `Workspace → Worktrees` + **Running Terminals** re-attach 1 chạm, **Workspace Launchpad**, Pane Context Strip, bộ lọc Provider trên History, double-click đổi tên tab, và tối ưu Mobile PWA (viewport chống che bàn phím, touch-scroll cả TUI, lưu bền vững `device_token`).

---

## Quy tắc đóng góp / Triển khai bằng AI Agent

- Đọc kỹ [tako-spec-v1.1.md](./docs/spec/tako-spec-v1.1.md), [backend-design.md](./docs/architecture/backend-design.md) và [frontend-design.md](./docs/architecture/frontend-design.md) trước khi viết code.
- **Bắt buộc hoàn thành Phase 0** và ghi bằng chứng thực nghiệm vào `docs/research/` trước khi triển khai adapter.
- Không hardcode lời hứa với API bên thứ ba chưa kiểm chứng; dùng capability state (`supported` | `unsupported` | `unknown`).
- Không commit `auth.json`, token, session riêng tư hoặc đường dẫn cá nhân lên repository.

Dependency provenance, update commands, CI and release license packaging: [docs/dependencies.md](docs/dependencies.md).
