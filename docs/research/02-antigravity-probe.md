# Phase 0 & Phase 4 Research 02 — Google Antigravity (AGY) Probe

**Ngày kiểm chứng:** 23/11/2026 (cập nhật Phase 4)  
**Host kiểm thử:** Windows 11 (`10.0.26300.0`)

---

## 1. Cài đặt thực tế trên Host

- **Binary:** `C:\Users\Example\AppData\Local\agy\bin\agy.exe` (`1.5.14`)
- **Trạng thái CLI:** `agy models` hoạt động trực tiếp (trả về danh sách model live).
- **Thư mục dữ liệu mặc định:** `%USERPROFILE%\.gemini\antigravity-cli\`
  - **`history.jsonl`** (`~43 KB`): Đọc chỉ đọc (read-only) **không bị khóa lock**, mỗi dòng JSON chứa: `display`, `timestamp`, `workspace`, `conversationId`.
  - **`conversation_summaries.db`**: Bị tiến trình AGY đang chạy giữ **exclusive lock** trên Windows → **KHÔNG đọc file này** để tránh xung đột lock.

---

## 2. Ma trận Capability đã xác minh (Phase 4)

| Capability | Trạng thái | Bằng chứng thực tế |
|---|---|---|
| `nativeHistoryRead` | `supported` | Đọc chỉ đọc `history.jsonl` (gom nhóm theo `conversationId` + `workspace` + `display`, lập chỉ mục FTS5) |
| `nativeResume` | `supported` | `agy --conversation <conversationId>` chạy trong PTY native |
| `addAccount` | `unknown` | Có `agy acp --login` (tương tác 1 runtime), chưa có registry đa tài khoản chính thức |
| `importHome` | `unsupported` | Không thiết kế `AGY_HOME` theo đặc tả v1.1 |
| `parallelAccounts` | `unsupported` | Runtime dùng chung 1 active identity |
| `globalAccountSwitch` | `unsupported` | Chưa có lệnh CLI chính thức để chuyển đổi account an toàn không đụng credential thô → giữ khóa trên UI, không tạo nút giả |
| `structuredChat` | `unknown` (P2) | Có `agy acp` và `--output-format stream-json`; chỉ bật khi xác minh protocol ở P2 |

---

## 3. Quyết định triển khai Phase 4

- Bật **đọc/lập chỉ mục lịch sử chỉ đọc** cho `history.jsonl` của Antigravity (`provider = 'antigravity'`).
- Bật **Start AGY** và **Native Resume (`agy --conversation <id>`)** trong terminal PTY thật.
- **Không** tạo nút switch account AGY giả; hiển thị rõ trạng thái `unsupported` kèm lý do trên trang Accounts.
