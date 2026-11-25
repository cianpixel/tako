# ADR 003 — Một React UI duy nhất (`go:embed`) & Wails làm Thin Desktop Wrapper

**Trạng thái:** Đã chốt · **Ngày:** 23/11/2026

## Bối cảnh
Tako cần phục vụ 3 bề mặt giao diện có cùng luồng nghiệp vụ:
1. Local Web Browser (Phase 1 — dùng trước khi đóng gói desktop).
2. Windows Desktop App (Phase 2 — có system tray, native folder picker, auto-start daemon).
3. Mobile PWA (Phase 3 — remote client qua Tailscale HTTPS).

## Quyết định
- Xây dựng **một React + TypeScript + Vite SPA responsive duy nhất** tại `apps/ui`, được biên dịch tĩnh và nhúng thẳng vào binary Go daemon qua `go:embed`.
- Không tạo ứng dụng React thứ hai cho Wails. Ở Phase 2, `apps/desktop` (Wails + WebView2 `157.0.4341.60` đã xác minh sẵn trên Windows 11) chỉ đóng vai trò **thin native wrapper** load UI từ daemon và cung cấp các tiện ích OS (system tray, native folder picker, auto-start daemon).

## Hệ quả
- **Tích cực:** Giảm một nửa công sức bảo trì frontend; 100% tính năng nhất quán giữa Web, Desktop và Mobile PWA; đơn giản hóa phân phối thành một binary Go.
- **Lưu ý:** Mọi tương tác dữ liệu đi qua Authenticated HTTP/WS của Go daemon (kể cả trên Wails), không ràng buộc logic nghiệp vụ vào Wails IPC bindings.
