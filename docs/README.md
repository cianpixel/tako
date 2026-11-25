# Tài liệu Tako (Documentation Hub)

Thư mục `docs/` chứa toàn bộ đặc tả, thiết kế kiến trúc, báo cáo kiểm chứng và quyết định kỹ thuật của **Tako**.

## Cấu trúc thư mục

```text
docs/
├── README.md                          # Mục lục tài liệu (tệp này)
├── spec/
│   ├── tako-spec-v1.1.md              # Đặc tả sản phẩm & kỹ thuật chuẩn hiện hành (v1.1)
│   └── archive/
│       └── tako-spec-v1.0.md          # Bản lưu trữ v1.0 để đối chiếu thay đổi
├── architecture/
│   ├── backend-design.md              # Thiết kế chi tiết BE: Go daemon, SQLite DDL, API, WS, Auth
│   └── frontend-design.md             # Thiết kế chi tiết FE: React SPA, Wireframes, Resume Picker, UX
├── research/                          # Bằng chứng probe thực tế Phase 0 (Codex, AGY, ConPTY, SQLite, Wails)
└── adr/                               # Architecture Decision Records (quyết định kỹ thuật đã chốt)
```

## Thứ tự đọc khuyến nghị

1. **[tako-spec-v1.1.md](./spec/tako-spec-v1.1.md)** — Nắm tầm nhìn Terminal-first, phạm vi P0/P1/P2, nguyên tắc bất biến và lộ trình triển khai.
2. **[backend-design.md](./architecture/backend-design.md)** — Nắm chi tiết schema SQLite, thuật toán Resume Resolution, PTY Controller/Viewer, REST API và giao thức WebSocket.
3. **[frontend-design.md](./architecture/frontend-design.md)** — Nắm bố cục Desktop/Mobile, luồng Workspace Default Account, History & Resume Account Picker Modal, phân tầng state và hiệu năng xterm.js.
4. **`docs/research/` & `docs/adr/`** *(sẽ được tạo ở Phase 0)* — Xem bằng chứng thực nghiệm trên môi trường Windows trước khi code Phase 1.

## Quy ước đặt tên tài liệu

- Dùng `kebab-case` tiếng Anh cho tên file và thư mục để tương thích tốt trên Windows/macOS/Linux và tiện liên kết trong code/CI.
- Khi nâng phiên bản đặc tả lớn, giữ bản mới nhất tại `docs/spec/` và chuyển bản cũ vào `docs/spec/archive/`.
- Mọi tính năng bên thứ ba chưa được kiểm chứng thực tế phải ghi rõ trạng thái `UNKNOWN` trong `docs/research/`.
