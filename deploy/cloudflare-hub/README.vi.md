# Triển khai Tako Hub (Portal, Signaling và Relay mã hóa)

[English](README.md) | [Tiếng Việt](README.vi.md)

Tako tự thử các đường LAN/Tailscale IP đã xác thực và các ứng viên WebRTC nội bộ trong tối đa 800 ms, sau đó chuyển sang WebSocket relay mã hóa qua Hub. Lỗi trực tiếp rõ ràng sẽ chuyển ngay, không chờ thêm LAN. Tako không dùng STUN hoặc TURN bên ngoài. Khi khôi phục, Tako dùng lại đường relay đã xác minh gần nhất thay vì thử trực tiếp lần nữa, kể cả sau một lần khôi phục thất bại. Khi trình duyệt báo thay đổi mạng, Tako có thể thử lại kết nối trực tiếp; kết nối thủ công dùng lại relay vừa thành công trên cùng mạng trong năm phút. Khôi phục thông thường bắt đầu sau 250 ms; các lần lỗi liên tiếp vẫn áp dụng thời gian chờ tăng dần. Các khoảng trên không bao gồm signaling, mã hóa, xác minh API và tải giao diện PC.

Cả Hub và PC cần được cập nhật để dùng relay. Trình duyệt xác minh danh tính Ed25519 đã ghim của PC qua bắt tay P-256 ECDH mới, tạo khóa AES-256-GCM riêng cho từng chiều bằng HKDF-SHA256, và từ chối bản mã bị thay đổi hoặc phát lại. Xác minh thất bại nếu thiếu khóa host hoặc WebCrypto cần thiết. Hub nhìn thấy metadata kết nối và kích thước bản mã, không thấy nội dung terminal/file. Việc cấp quyền vẫn dùng thông tin tài khoản hoặc thiết bị đã ghép nối; mã hóa đầu cuối không thay thế kiểm soát truy cập Hub.

Quản trị viên Hub có thể mở **Relay settings** sau khi đăng nhập bằng tài khoản bootstrap hoặc mật khẩu quản trị. Người dùng GitHub và điện thoại ghép nối bằng QR không thể thay đổi chính sách chung. Cài đặt lưu tập trung trong D1/SQLite, không nằm trong trình duyệt:

- Relay tự động: bật/tắt, mặc định bật.
- Thời điểm kết nối: tự động, không có cài đặt chờ dành cho quản trị viên.
- Gửi dữ liệu: ngay lập tức, không có timer gom lô hay cửa sổ ACK cấp ứng dụng.
- Giới hạn hàng đợi: 1–16 MiB mỗi đầu kết nối, mặc định 4 MiB, dùng chung giữa các kênh.

Bắt tay mã hóa yêu cầu `flow_control: "socket-v1"`; giao thức không hỗ trợ sẽ bị từ chối. Chế độ đã chọn được bao phủ bởi chữ ký PC và dữ liệu dẫn xuất khóa. Frame giữ thứ tự và được gửi ngay khi sẵn sàng. Trình duyệt chỉ xếp hàng khi socket nghẽn: giới hạn mềm là giá trị nhỏ hơn giữa 8 MiB và `queue_limit_mib`; timer thử lại 25 ms chỉ chạy khi nghẽn. Một frame có thể vượt giới hạn mềm. Go ghi chặn theo WebSocket/TCP thực, có hạn ghi tám giây và hàng đợi producer có giới hạn. Không gửi ACK cho từng frame; TCP vẫn đảm bảo thứ tự và độ tin cậy.

Thay đổi áp dụng cho kết nối mới; phiên relay đang có giữ chính sách đã thương lượng đến khi kết nối lại. Tắt relay chặn bắt tay mới. Hai đầu relay nhận chính sách từ Hub; phần Remote trên PC chỉ hiển thị chính sách và làm mới theo heartbeat hiện diện khoảng 25 giây.

Với mặc định, mỗi đầu gửi ngay và giới hạn hàng đợi ở 4 MiB. Frame quá lớn, tràn hàng đợi, nghẽn quá tám giây và kết nối bị ngắt đều thất bại thay vì giữ buffer vô hạn. API WebSocket Cloudflare quản lý buffer riêng và không cung cấp TCP drain hay xác nhận giao hàng cho Worker. Trình duyệt cũng giới hạn bản mã đang chờ giải mã ở 64 MiB hoặc 4096 frame để chịu được các đợt truyền file. Các giới hạn này không tạo thành giới hạn receiver-credit đầu cuối bên trong Cloudflare. Luồng khôi phục kết nối lại với PC đã chọn.

Relay Cloudflare dùng WebSocket Hibernation. Dữ liệu terminal không được ghi vào D1 hoặc Durable Object storage. Relay đang hoạt động tiêu thụ quota thông điệp và thực thi; gói Free không phải không giới hạn. Truyền file cũng dùng relay khi không kết nối trực tiếp được.

Kiểm tra:

```bash
pnpm --filter @tako/ui test:p2p
pnpm --filter @tako/ui test:relay
node --test deploy/cloudflare-hub/relay.test.mjs
go test -tags=p2p_network_tests ./internal/p2p
```

Test tích hợp relay Go chạy controller TypeScript thực qua Hub nội bộ và PC bridge đã xác thực, trong điều kiện không có WebRTC. Nó cần Node và dependency UI, kiểm tra upload 6 MiB, phát lại terminal 2 MiB, output tức thời, phản hồi bàn phím và không có ACK relay hai chiều. Test Cloudflare kiểm tra định tuyến Durable Object và dọn kết nối với socket giả lập; sau khi triển khai cũng cần thử trên mạng di động thực.

Chọn Windows, Linux, Docker hoặc Cloudflare. Server Go và Cloudflare cùng triển khai `/api/hub/v1/*`.

## Windows

Tại thư mục gốc repository, cài các phiên bản Go, Node và pnpm đã chỉ định rồi chạy:

```powershell
pnpm install --frozen-lockfile
pnpm build:hub
.\tako-hub.exe --listen 127.0.0.1:8088 --db ./tako-hub-data/hub.sqlite
```

Để truy cập từ xa, đặt reverse proxy HTTPS có hỗ trợ WebSocket trước Hub, hoặc dùng `--tls-cert` và `--tls-key` với chứng chỉ hợp lệ.

## Linux

```sh
pnpm install --frozen-lockfile
pnpm build:hub:linux
```

Để cài systemd service tự chạy sau khi máy khởi động lại, chép
`output/linux-amd64/` lên máy Linux rồi chạy:

```sh
cd linux-amd64
sudo sh ./install.sh
```

Installer đặt Hub tại `/opt/tako-hub` và giữ database trong
`/opt/tako-hub/data/` khi cập nhật. Xem log bằng
`sudo journalctl -u tako-hub -f`. Nếu chỉ muốn chạy thủ công, dùng
`sh ./start.sh` trong thư mục đã chép binary.

Sau khi cài phiên bản có hỗ trợ cập nhật này, đăng nhập tài khoản quản trị
trong Hub và mở **Settings → Hub updates**. Hub tự kiểm tra bản phát hành
ổn định và cho phép kiểm tra thủ công. Chọn **Update and restart** để tải
binary Linux amd64 từ GitHub, xác minh SHA-256 và phiên bản, sau đó khởi động
lại service. Các kết nối sẽ tạm ngắt; database và cấu hình service được giữ lại.
Bản phát hành phải có tệp Hub tương ứng. Docker và cách chạy thủ công
cần cập nhật bằng cơ chế triển khai riêng.

Bản build này dành cho Linux amd64. Chạy sau reverse proxy HTTPS có hỗ trợ WebSocket.

## Docker

Từ thư mục gốc repository, build binary Linux amd64 trước rồi build image:

```sh
pnpm install --frozen-lockfile
pnpm build:hub:linux
docker build -f deploy/docker/Dockerfile -t tako-hub .
docker volume create tako-hub-data
docker run -d --name tako-hub --restart unless-stopped -p 127.0.0.1:8088:8088 -v tako-hub-data:/data tako-hub
docker logs tako-hub
```

Image dùng binary Linux amd64 và volume SQLite bền vững. Để truy cập từ xa, đặt reverse proxy HTTPS có hỗ trợ WebSocket trước cổng 8088. Sao lưu volume khi Hub đã dừng. Lần đầu chạy, Hub tạo tài khoản quản trị và in mật khẩu; hoặc đặt `TAKO_HUB_ADMIN_USER` và `TAKO_HUB_ADMIN_PASSWORD` khi tạo lần đầu. Đăng ký công khai ban đầu bị khóa. Cách khởi tạo này cũng áp dụng cho server Go trên Windows và Linux.

## Cloudflare Worker + D1 + Durable Objects

Cloudflare có gói miễn phí với giới hạn sử dụng; lưu lượng relay tiêu thụ quota. Xem [giới hạn](https://developers.cloudflare.com/workers/platform/limits/) và [giá hiện tại](https://developers.cloudflare.com/workers/platform/pricing/).

1. Build giao diện Hub portal từ thư mục gốc:

   ```bash
   pnpm build:hub:ui
   ```

2. Tạo cấu hình triển khai cục bộ, database D1 và áp dụng `schema.sql`. Với checkout mới, sao chép file ví dụ một lần; giữ `wrangler.toml` hiện có khi cập nhật:

   ```bash
   cd deploy/cloudflare-hub
   # Chỉ với checkout mới:
   cp wrangler.example.toml wrangler.toml
   npx wrangler d1 create tako-hub-db
   # Thay database_id toàn số 0 trong wrangler.toml bằng ID vừa nhận.
   npx wrangler d1 execute tako-hub-db --remote --file=./schema.sql
   ```

   `wrangler.toml` bị Git bỏ qua và chứa binding D1 của bản triển khai. Chỉ commit thay đổi của `wrangler.example.toml`, giữ database ID mẫu là `00000000-0000-0000-0000-000000000000`. Lưu thông tin đăng nhập bằng `wrangler secret put`, không đặt trong hai file TOML.

3. Đặt mật khẩu quản trị ban đầu; hoặc theo dõi `npx wrangler tail` khi có request đầu tiên để lấy mật khẩu 20 ký tự được tạo tự động:

   ```bash
   npx wrangler secret put TAKO_HUB_ADMIN_PASSWORD
   ```

   Nếu dùng GitHub OAuth, đặt thêm:

   ```bash
   npx wrangler secret put GITHUB_CLIENT_ID
   npx wrangler secret put GITHUB_CLIENT_SECRET
   npx wrangler secret put GITHUB_ALLOWED_USERS
   ```

4. Triển khai:

   ```bash
   npx wrangler deploy
   ```

## Các bản build Hub và giao diện PC độc lập

- `apps/hub` chỉ build portal và loader kết nối vào `internal/hubembed/dist`.
- `apps/ui` build workspace vào `internal/uiembed/dist` bằng `pnpm build:ui`.
- `packages/remote` chứa mã kết nối, ghép nối và truyền tải mã hóa dùng chung.
- Go Hub chỉ nhúng `hubembed`; Cloudflare chỉ upload cùng output Hub đó.
- `pnpm build:hub` build portal và `tako-hub.exe` trên Windows.

Sau khi xác minh kết nối PC, portal tải manifest của PC và chạy entry trong iframe cùng origin. Script PC, lazy chunk, worker, font và media được tải qua kết nối đã xác thực. Portal không đi kèm workspace dự phòng và không yêu cầu bundle PC trước khi kết nối. Cache tài nguyên được băm theo danh tính PC và bản build; mỗi tab Hub có namespace định tuyến riêng. Thiếu tài nguyên PC sẽ báo lỗi thay vì chuyển sang tài nguyên Hub. File giao diện được tải đầy đủ trước khi đưa cho module loader hoặc cache, giới hạn 16 MiB mỗi file và thử tối đa ba lần khi body bị ngắt hoặc server lỗi. Portal theo dõi tiến độ thay vì thất bại sau 20 giây với lần tải đầu: cho phép 30 giây không tiến triển và tối đa hai phút tổng cộng. Lỗi tải ban đầu hoặc lazy cho phép Retry mà không phải đóng ứng dụng điện thoại. Luồng terminal vẫn tức thời.

Chỉ Hub cần Service Worker. Truy cập Hub từ xa cần HTTPS (localhost hỗ trợ phát triển). HTTP từ xa không an toàn hoặc Service Worker bị chặn sẽ báo lỗi kết nối thay vì mở workspace đóng gói. PC đã chọn phải còn kết nối kể cả khi tài nguyên UI được cache. Cập nhật PC thay đổi manifest/build mà không cần triển khai lại Hub. Khóa lưu ghép nối không đổi, nên điện thoại đã ghép nối không cần ghép lại.

## Ghép nối một lần, tự chọn đường kết nối

PC và trình duyệt đã cập nhật dùng lại ghép nối Hub cho LAN, Tailscale, WebRTC và Hub relay mã hóa. Không cần PIN LAN thứ hai hoặc nhập IP. Hub cấp quyền kết nối trực tiếp ngắn hạn, dùng một lần, gắn với khóa mã hóa tạm thời của điện thoại. PC ký danh sách ứng viên; trình duyệt kiểm tra khóa PC đã ghim và thử API PC mã hóa trước khi chọn đường hoạt động đầu tiên. Các đường còn lại được đóng. Thay đổi mạng sẽ kết nối lại cùng host, giữ trạng thái khôi phục workspace/terminal.

PC mở một listener tạm riêng, chỉ cung cấp bắt tay cho đường mã hóa này, không mở HTTP API chưa xác thực. Hub signaling giữ lease cấp quyền mà không chuyển lưu lượng terminal trực tiếp. Thu hồi điện thoại đã ghép nối sẽ đóng lease signaling và các phiên trực tiếp, WebRTC, relay tương ứng. Kết nối tự động mới cần truy cập được Hub; ghép nối LAN độc lập vẫn có trong Advanced.

Tailscale là tùy chọn. Nếu đã cài và đăng nhập, Tako kết nối trực tiếp tới IP và cổng daemon mà không cần lệnh Serve hay cấu hình thêm. PC chỉ đọc `tailscale serve status --json` trong nền để tìm HTTPS proxy hiện có trỏ tới Tako; không tự bật, sửa hay đặt lại Serve. Các đường IP không chờ việc tìm kiếm này. HTTPS route phù hợp vẫn có thể được đưa ra như phương án tương thích trình duyệt ở những lần sau. Trình duyệt có thể yêu cầu quyền mạng nội bộ một lần; nếu bị từ chối hoặc không hỗ trợ WebSocket nội bộ, Tako tự chuyển đường khác.
