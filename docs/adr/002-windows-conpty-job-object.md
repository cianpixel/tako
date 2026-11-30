# ADR 002 — Windows ConPTY (`UserExistsError/conpty`) kết hợp Windows Job Object

**Trạng thái:** Phần chọn thư viện được thay thế bởi [ADR 004](004-go-pty-cross-platform.md); quyết định Job Object vẫn áp dụng. **Ngày:** 23/11/2026

## Bối cảnh
Trên Windows, thư viện POSIX PTY (`creack/pty`) không chạy được; đồng thời đóng handle ConPTY đơn thuần không đảm bảo kết thúc toàn bộ cây tiến trình con (`powershell.exe` → `node.exe`/`codex.exe`).

## Quyết định
- Dùng **`github.com/UserExistsError/conpty`** kết hợp **`golang.org/x/sys/windows`** cho `internal/terminal/windows`.
- Mọi tiến trình PTY sinh ra trên Windows bắt buộc gắn vào một **Windows Job Object** với cờ `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`.
- Thiết lập UTF-8 mặc định khi spawn shell Windows để hiển thị chuẩn tiếng Việt và ký tự TUI.

## Bằng chứng
Spike Phase 0 ([03-conpty-sqlite-wails-spike.md](../research/03-conpty-sqlite-wails-spike.md)) xác nhận resize, UTF-8 tiếng Việt, `codex --version` và đóng Job Object dọn sạch tiến trình (`alive=false`).
