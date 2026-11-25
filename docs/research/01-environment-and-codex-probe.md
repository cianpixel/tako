# Phase 0 Research 01 — Environment & OpenAI Codex CLI Probe

**Ngày kiểm chứng:** 23/11/2026  
**Host kiểm thử:** Windows 11 (`Microsoft Windows NT 10.0.26300.0`)

---

## 1. Môi trường Host & Toolchain

| Thành phần | Trạng thái | Chi tiết thực tế |
|---|---|---|
| OS | VERIFIED | Windows 11 (`10.0.26300.0`) |
| Shell | VERIFIED | `powershell.exe` (Windows PowerShell 5.1), `cmd.exe` (chưa cài `pwsh.exe` 7+) |
| Git | VERIFIED | `C:\Program Files\Git\cmd\git.exe` |
| Node.js | VERIFIED | `v26.13.0` |
| pnpm | VERIFIED | `12.18.0` |
| WebView2 Runtime | VERIFIED | `157.0.4341.60` (Microsoft Edge WebView2 Runtime đã có sẵn) |
| Go | INSTALLING | Chưa có trong PATH lúc đầu; cài đặt qua `winget` (`GoLang.Go`) |
| Wails CLI | NOT INSTALLED | Chưa bắt buộc ở Phase 0–1 (chỉ cần khi sang Phase 2) |

---

## 2. OpenAI Codex CLI Probe (`codex-cli 0.171.0`)

- **Đường dẫn:** `C:\Users\Example\AppData\Roaming\npm\codex.ps1`
- **Phiên bản:** `codex-cli 0.171.0`

### 2.1. Ma trận Capability đã xác minh

| Capability | Trạng thái | Bằng chứng thực tế |
|---|---|---|
| `addAccount` | `supported` | `codex login` (interactive OAuth) và `codex login --device-auth` (headless/remote friendly) |
| `importHome` | `supported` | Biến môi trường `CODEX_HOME` cách ly hoàn toàn; `codex login status` trả `ExitCode=0` với home đã login và `ExitCode=1` (`Not logged in`) với home trống |
| `parallelAccounts` | `supported` | Mỗi tiến trình con nhận `CODEX_HOME` riêng (lưu ý: Codex từ chối tạo helper binaries trong thư mục `%TEMP%` → managed homes **phải** đặt tại thư mục cố định như `%LOCALAPPDATA%\tako\homes\codex\<id>`) |
| `nativeHistoryRead` | `supported` | Lưu tại `$CODEX_HOME/sessions/YYYY/MM/DD/rollout-*.jsonl` và `$CODEX_HOME/archived_sessions/` (máy hiện tại có 50 file active rollout JSONL) |
| `nativeResume` | `supported` | `codex resume [OPTIONS] [SESSION_ID] [PROMPT]` hỗ trợ UUID, `-C/--cd <DIR>`, `--no-alt-screen`, `--no-daemon`, `-m/--model`, `-p/--profile` |
| `nativeFork` | `supported` | Lệnh chính thức `codex fork` + cờ `--worktree` |
| `structuredChat` | `supported` (P2) | Có `codex app-server` (experimental), `codex exec`, `--remote` |
| `approvalEvents` | `supported` (P2) | Có trong `app-server` / interactive CLI (`-a on-request|never`) |

### 2.2. Phát hiện quan trọng về `CODEX_HOME` & Schema JSONL

1. **Kiểm tra trạng thái login an toàn (không đọc `auth.json`):**
   - Chạy `codex login status` với `CODEX_HOME=<home_path>`:
     - Đã đăng nhập: stdout `"Logged in using ChatGPT"`, exit code `0`.
     - Chưa đăng nhập: stdout `"Not logged in"`, exit code `1`.
   - Không cần đọc hay giải mã `auth.json`.
2. **Tránh đặt managed `CODEX_HOME` trong `%TEMP%`:**
   - Khi thử `CODEX_HOME` trong `AppData\Local\Temp`, Codex CLI phát cảnh báo `Refusing to create helper binaries under temporary dir`.
   - **Quyết định thiết kế:** Tako lưu managed Codex homes tại `%LOCALAPPDATA%\tako\homes\codex\<account-id>\`.
3. **Cấu trúc Rollout JSONL (`rollout-<ts>-<uuid>.jsonl`):**
   - Dòng đầu `type: "session_meta"`, `payload` chứa:
     - `id`, `session_id`, `timestamp`, `cwd`, `runtime_workspace_roots`, `cli_version`, `creator_account_id`, `model_provider`, `source`, `history_mode`.
   - Các loại dòng chính trong hội thoại:
     - `response_item` (`payload.type="message"`, `payload.role="user"`): User prompt → trích xuất `first_prompt` và `latest_user_prompt`.
     - `response_item` (`payload.type="message"`, `payload.role="assistant"`): Assistant response → trích xuất `latest_assistant_preview`.
     - `response_item` (`payload.type="custom_tool_call"` / `custom_tool_call_output`): Tool calls cho tính năng **View Log**.
     - `turn_context`: Chứa thông tin model / cấu hình turn.
     - `event_msg` (`task_started`, `task_complete`, `token_count`): Đếm số lượt và trạng thái.
4. **Cờ hữu ích cho Terminal PTY:**
   - `--no-alt-screen` (chạy TUI inline nếu cần bảo toàn scrollback) và mặc định alt-screen (trải nghiệm nguyên bản). Tako chạy **mặc định nguyên bản**, chỉ ghi nhận tồn tại của cờ này.
