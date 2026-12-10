# Triển khai Tako Hub Go trên Botkeep

[English](README.md) | [Tiếng Việt](README.vi.md)

Botkeep có lựa chọn hosting miễn phí; hãy xem [Botkeep](https://botkeep.cloud/) để kiểm tra giới hạn và khả năng sử dụng hiện tại. Với Windows, Linux, Docker và Cloudflare, xem [hướng dẫn triển khai Hub](../cloudflare-hub/README.vi.md).

## Build tại thư mục gốc repository

```sh
pnpm install --frozen-lockfile

# Chỉ giao diện workspace PC; không bắt buộc để triển khai Hub.
pnpm build:ui
# Chỉ giao diện Hub portal.
pnpm build:hub:ui
# Giao diện Hub và binary cho máy hiện tại (Windows: tako-hub.exe).
pnpm build:hub
# Giao diện Hub, binary Linux amd64 và các phần upload web dưới 4 MB.
pnpm build:hub:botkeep
# Lệnh đóng gói Linux tương đương.
pnpm build:hub:linux
```

Các lệnh Linux cũng chạy trên Windows; chúng chỉ đặt `GOOS=linux`, `GOARCH=amd64` và `CGO_ENABLED=0` cho tiến trình build Go.

Kết quả:

- `output/botkeep-linux-amd64/tako-hub`: binary Linux có nhúng giao diện Hub.
- `output/botkeep-linux-amd64/tako-hub.gz`: binary nén để upload qua SFTP.
- `output/botkeep-linux-amd64/start.sh`: chạy binary đã giải nén.
- `output/botkeep-web-upload/`: các phần binary nén và `start.sh` để ghép lại; mỗi file nhỏ hơn giới hạn upload web 4 MB.

## Upload và khởi động

Gói này chạy Hub Linux amd64 đã biên dịch, bao gồm giao diện portal. Server không cần mã nguồn Go, `go.mod`, Node.js hay bước build.

1. Dừng server và upload **tất cả file** trong `output/botkeep-web-upload/` vào thư mục gốc Files của server. Giữ nguyên tên, không upload cả thư mục; không cần giải nén trên panel.
2. Đặt lệnh khởi động là `sh ./start.sh`, thay cho các lệnh `go run`, `go build` hoặc `go mod`.
3. Sử dụng `SERVER_PORT` do Botkeep cấp. Script lắng nghe trên mọi interface.
4. Khởi động server. Lần đầu, console in thông tin quản trị ban đầu. Có thể đặt `TAKO_HUB_ADMIN_USER` và `TAKO_HUB_ADMIN_PASSWORD` trong Environment trước lần chạy đầu; đặt sau đó không đặt lại tài khoản đã có.
5. Cấu hình địa chỉ HTTPS trong Domains trỏ tới cổng được cấp. Kiểm tra cả đăng nhập và kết nối relay tới PC thật; relay cần WebSocket.

```sh
sh ./start.sh
```

Script dùng `gzip` để ghép binary và chạy:

```sh
./tako-hub --listen "0.0.0.0:${SERVER_PORT}" --db ./data/hub.sqlite
```

Không hardcode cổng đã quan sát như 9092. Nếu thiếu `go.mod`, panel vẫn đang cố chạy mã nguồn thay vì binary. Nếu thiếu `SERVER_PORT`, hãy cấu hình cổng được cấp trong Environment. Nếu upload SFTP không bị giới hạn web, có thể upload `tako-hub` và `start.sh` từ `output/botkeep-linux-amd64/` và dùng cùng lệnh khởi động.

## HTTPS

Trong **Domains**, tạo alias hoặc thêm tên miền riêng trỏ tới cổng HTTP được cấp. Với tên miền riêng, làm theo hướng dẫn xác minh DNS của Botkeep và chờ chứng chỉ sẵn sàng. Botkeep xử lý HTTPS; Go nhận HTTP nội bộ. Xem [tài liệu hosting Botkeep](https://botkeep.cloud/docs/hosting).

Mở địa chỉ HTTPS và đăng nhập. Cấu hình địa chỉ này làm Hub URL trong app PC, sau đó ghép nối điện thoại. Hãy thử một kết nối relay thật: chỉ mở được portal chưa chứng minh WebSocket hoạt động.

## Cập nhật và sao lưu

Hub điện thoại có năm tab (Feed, Bots, Agents, Usage, Automations) và cần daemon PC tương ứng để dùng Bots, Automations và mở agent đã chọn. Build lại và khởi động app PC bằng `pnpm dev`, hoặc cài bộ cài `pnpm build:win` mới. Chỉ cập nhật Hub không bổ sung API thực thi cho PC. Thông tin ghép nối và thư mục `data/` của Hub vẫn được giữ qua cập nhật.

Bot và tác vụ theo lịch chạy trên PC, dùng tài khoản và quyền nhà cung cấp đã chọn. Giữ PC và daemon hoạt động để chạy tác vụ; điện thoại và Hub không chạy các CLI job. Lịch dùng múi giờ được cấu hình. Tác vụ bị lỡ quá thời hạn cho phép sẽ bị bỏ qua; tác vụ bị ngắt sau khi daemon khởi động lại được đánh dấu kết quả không xác định thay vì tự chạy lại.

Dừng Hub, thay binary hoặc **toàn bộ** các file chia nhỏ cùng `start.sh` tương ứng, rồi khởi động lại. Không trộn file từ các bản build khác nhau. Script sinh ra chỉ định rõ từng phần nên bỏ qua các phần cũ còn thừa.

Giữ và sao lưu `data/` khi cập nhật; thư mục chứa tài khoản, ghép nối và cài đặt trong SQLite. Dừng Hub trước khi sao chép cơ sở dữ liệu và không thay thế hoặc xóa thư mục khi upload bản mới.

Nếu gặp `Exec format error`, kiểm tra kiến trúc CPU của server: gói này dành cho x86-64 (amd64), không phải ARM64.
