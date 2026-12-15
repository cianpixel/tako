# Tako

[English](README.md) | [Tiếng Việt](README.vi.md)

![Giao diện Tako trên desktop và điện thoại với các phiên demo mô phỏng](docs/assets/tako-desktop-mobile-agents.png)

Tako là không gian làm việc dành cho các AI coding agent, lấy terminal làm trung tâm. Bạn có thể quản lý project, Git worktree, tài khoản nhà cung cấp và lịch sử phiên, sau đó kết nối từ điện thoại qua Tako Hub.

Ứng dụng desktop hỗ trợ Windows và Ubuntu amd64.

Tako chạy CLI của các nhà cung cấp trong PTY thực. Daemon Go quản lý các tiến trình terminal; cửa sổ desktop và các thiết bị kết nối từ xa cùng truy cập vào những tiến trình đó.

## Vì sao tôi tạo Tako

Tôi rất yêu thích [Orca](https://github.com/stablyai/orca). Đây là một dự án lớn với mã nguồn đồ sộ. Khi tự bổ sung các tính năng theo nhu cầu, tôi nhận thấy việc merge các bản cập nhật từ dự án gốc và build bộ cài mất khá nhiều thời gian trên chiếc máy không quá mạnh của mình. Vào thời điểm tôi bắt đầu Tako, Orca cũng mất khoảng 10 giây để khởi động trên máy của tôi. Đây là trải nghiệm cá nhân tại thời điểm đó, không phải kết quả đánh giá cho các thiết bị hay phiên bản khác.

Vì vậy, tôi bắt đầu Tako để có một không gian làm việc gọn hơn, dễ build, cập nhật và tùy chỉnh theo cách làm việc của mình. Đây là dự án cá nhân được truyền cảm hứng từ một ứng dụng mà tôi rất yêu thích.

Trong giai đoạn phát triển, tôi sử dụng giao diện của Orca làm tham khảo và tham khảo nhiều chức năng của Orca để tiết kiệm thời gian, tập trung vào các tính năng cốt lõi của Tako. Khi dự án phát triển hơn, tôi sẽ chỉnh sửa những phần này với sự tôn trọng dành cho Orca và các quyền của dự án.

## Tako có gì

- **Tiếp tục phiên Codex giữa các tài khoản.** Mở lại một phiên bằng tài khoản Codex khác mà vẫn giữ lịch sử trò chuyện.
- **Import tài khoản Codex.** Thêm tài khoản có sẵn từ thư mục home của Codex do bạn chọn.
- **Kết nối thiết bị qua Hub của riêng bạn.** Triển khai Hub để quản lý thiết bị, ghép nối một lần và để Tako tự chọn kết nối khả dụng qua mạng nội bộ, P2P hoặc relay.
- **Gửi nhiều ảnh từ điện thoại.** Chọn và đính kèm nhiều ảnh vào một phiên terminal trong cùng một lần.
- **Làm việc với project và terminal.** Quản lý thư mục và Git worktree trong khi daemon giữ các tiến trình terminal hoạt động độc lập với cửa sổ desktop.

Tako là dự án cá nhân nên vẫn còn nhiều thiếu sót, tính năng chưa hoàn thiện và lỗi. Tôi không thể tự chăm chút mọi thứ một cách chu toàn. Tôi rất hoan nghênh mọi người báo lỗi, góp ý, sửa lỗi và đóng góp cho dự án; hãy xem [hướng dẫn đóng góp](CONTRIBUTING.vi.md) để bắt đầu.

## Cài đặt nhanh

Các lệnh dưới đây tải bản phát hành ổn định mới nhất từ GitHub và kiểm tra
SHA-256 trước khi cài. Cần bản phát hành có đầy đủ gói tương ứng; thay đổi
trong mã nguồn chưa được phát hành sẽ chưa xuất hiện trong bộ cài.

Trên Linux, lệnh sau tự chọn desktop nếu đang ở phiên đồ họa, hoặc server nếu
đang dùng SSH hay không có màn hình. Cần `curl`; script cài `jq` nếu thiếu.

```sh
curl -fsSLo install.sh https://raw.githubusercontent.com/cianpixel/tako/main/install.sh && sh install.sh
```

Các lệnh bên dưới cho phép chọn rõ chế độ, bao gồm cài Hub.

### Tako Hub trên Ubuntu/Debian có systemd (amd64)

Dán một dòng sau vào terminal (cần `curl`; script tự cài `jq` nếu thiếu):

```sh
curl -fsSLo install.sh https://raw.githubusercontent.com/cianpixel/tako/main/install.sh && sudo sh install.sh hub
```

Lần cài đầu sẽ in tên tài khoản và mật khẩu quản trị ngay trong terminal.
Hãy lưu lại mật khẩu; khi cài lại, script giữ nguyên database và mật khẩu cũ.
Hub được cài tại `/opt/tako-hub`, tự chạy qua systemd và mặc định lắng nghe
cổng 8088. Truy cập từ bên ngoài qua HTTPS reverse proxy hỗ trợ WebSocket.

```sh
takohub service status
takohub service start
takohub service stop
takohub service restart
sudo journalctl -u tako-hub -f
```

Dùng `takohub service install` để bật service và `takohub service uninstall`
để dừng, gỡ service; dữ liệu Hub được giữ lại. Các lệnh thay đổi service sẽ
tự yêu cầu sudo khi cần.

Nếu Hub đã được cài trước khi có lệnh `takohub`, cập nhật Hub rồi chạy
`sudo ln -s /opt/tako-hub/tako-hub /usr/local/bin/takohub` một lần.

Sau khi đăng nhập quản trị, mở **Settings → Hub updates** để kiểm tra và cài
bản Hub mới. Nếu đang dùng service Hub ở đường dẫn khác, cần chuyển đổi thủ
công; script sẽ không ghi đè service đó.

### Tako desktop trên Windows amd64

Mở PowerShell, dán dòng sau và chấp thuận yêu cầu quyền quản trị của Windows:

```powershell
irm https://raw.githubusercontent.com/cianpixel/tako/main/install.ps1 -OutFile install.ps1 -ErrorAction Stop; powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\install.ps1
```

Mở Tako từ Start sau khi cài. Bộ cài cũng thêm lệnh `tako` cho terminal;
mở lại PowerShell sau khi cài rồi chạy `tako` hoặc `tako serve`.
Windows cần WebView2; bộ cài sẽ xử lý runtime.

### Tako desktop trên Ubuntu 24.04 trở lên (amd64)

Cần `curl`; script tự cài `jq` nếu thiếu.

```sh
curl -fsSLo install.sh https://raw.githubusercontent.com/cianpixel/tako/main/install.sh && sudo sh install.sh desktop
```

Mở Tako trong menu ứng dụng hoặc chạy `tako` để mở desktop. Chạy `tako web`
để mở workspace web, hoặc `tako serve` để chạy server từ terminal.

### Tako trên Ubuntu Server không có màn hình

```sh
curl -fsSLo install.sh https://raw.githubusercontent.com/cianpixel/tako/main/install.sh && sh install.sh server
```

Script cài `tako` vào `~/.local/bin`, không cài GTK/WebKit và không tạo
service. Chạy `tako` để mở workspace web hoặc nhận URL và hướng dẫn SSH
tunnel. Nếu terminal chưa tìm thấy lệnh, chạy `~/.local/bin/tako` hoặc thêm
`~/.local/bin` vào PATH.

Dùng `tako serve` để chạy server ở foreground. Để tự chạy sau reboot, dùng:

```sh
tako serve service install
tako serve service status
tako serve service uninstall
```

Lệnh cài có thể yêu cầu quyền quản trị để giữ service chạy sau khi đăng xuất.
Xem [hướng dẫn Ubuntu](docs/ubuntu.md) để biết thêm.

## Chạy từ mã nguồn

Sử dụng phiên bản Go trong [go.mod](go.mod), cùng phiên bản Node.js và pnpm được chỉ định trong [package.json](package.json). Các script build lấy phiên bản công cụ Wails v3 từ [apps/desktop/go.mod](apps/desktop/go.mod). Ứng dụng desktop cần WebView2. Bạn cần cài riêng CLI của các nhà cung cấp muốn sử dụng.

```powershell
pnpm install --frozen-lockfile
pnpm dev
```

`pnpm dev` build và mở ứng dụng desktop cùng server phát triển giao diện trên máy. `pnpm ui:dev` chỉ chạy server giao diện.

## Build

| Lệnh | Kết quả |
| --- | --- |
| `pnpm build` | Ứng dụng desktop `tako.exe` |
| `pnpm build:win` | Ứng dụng desktop và bộ cài Windows; cần NSIS |
| `pnpm build:all` | Ứng dụng desktop và lệnh headless tại `output/cli/tako.exe` |
| `pnpm build:cli` | Lệnh headless tại `output/cli/tako.exe` |
| `pnpm build:desktop:linux` | Build ứng dụng desktop trên Ubuntu |
| `pnpm package:linux` | Đóng gói `.deb` và CLI cho Linux sau khi build desktop |
| `pnpm build:ui` | Giao diện workspace PC được nhúng vào daemon |
| `pnpm build:hub` | Giao diện Hub độc lập và server Go `tako-hub.exe` |
| `pnpm build:hub:linux` | Hub Linux amd64, script khởi động và cài đặt systemd |

Build desktop sử dụng cache cho giao diện, tài nguyên và các thành phần đầu vào của bộ cài. `pnpm build:force` bỏ qua cache. Microsoft ConPTY đi kèm là lựa chọn mặc định; xem [tùy chọn runtime](internal/conptyruntime/README.md) để build với ConPTY của hệ thống. Việc kiểm tra dependency và thông báo bản quyền bên thứ ba là một phần của quá trình đóng gói bản phát hành.

GitHub CI build bộ cài Windows, gói desktop và CLI Ubuntu amd64. Xem [hướng dẫn Ubuntu](docs/ubuntu.md) để cài đặt và chạy trên máy chủ không có giao diện.

Sau khi cài desktop, mở ứng dụng từ Start hoặc chạy `tako`. Để mở workspace
web từ PowerShell:

```powershell
tako web
```

Lệnh web tự chạy daemon ngầm khi cần và mở workspace. Trên server không có
giao diện, CLI in URL đăng nhập một lần và hướng dẫn tạo SSH tunnel. Dùng
`tako --print-url` để chỉ in URL, hoặc `tako daemon status` và
`tako daemon stop` để quản lý daemon.

## Phiên bản ứng dụng

Chỉ cần thay đổi `version` trong [package.json](package.json) ở thư mục gốc, sau đó build lại. Các binary Go nhúng giá trị này khi biên dịch, kể cả khi chạy trực tiếp `go build`. Build desktop dùng cùng giá trị để tạo metadata file Windows, phiên bản bộ cài và tên file. Không cần sửa phiên bản riêng trong mã Go hay metadata Windows.

Sử dụng định dạng `X.Y.Z`, với mỗi thành phần từ 0 đến 65535, để tương thích với tài nguyên và bộ cài Windows. Phiên bản của các package workspace private chỉ là metadata của package và không quyết định phiên bản ứng dụng.

## Hub và truy cập từ điện thoại

Hub portal và workspace PC là hai ứng dụng riêng với các bản build riêng. Sau khi kết nối, Hub tải giao diện workspace từ PC được chọn; build lại giao diện desktop không yêu cầu nhúng lại giao diện đó vào Hub.

Ghép nối điện thoại trong phần Remote của ứng dụng desktop. Tako thử các đường kết nối trực tiếp đã xác thực và có thể chuyển sang WebSocket relay được mã hóa qua Hub. Xem [hướng dẫn kết nối và triển khai](deploy/cloudflare-hub/README.vi.md) để biết chi tiết và các giới hạn.

Chạy Hub đầy đủ trên Windows:

```powershell
pnpm hub:start
pnpm hub:start -SkipBuild
pnpm hub:start -Listen 0.0.0.0:9092 -Db ./tako-hub-data/hub.sqlite
pnpm hub:start -Listen :8443 -TlsCert C:/certs/fullchain.pem -TlsKey C:/certs/privkey.pem
```

URL mặc định là `http://localhost:8088`; cơ sở dữ liệu mặc định là `tako-hub-data/hub.sqlite`. Lần khởi động đầu tiên sẽ in mật khẩu quản trị được tạo tự động. Tham số dòng lệnh được ưu tiên hơn các biến `TAKO_HUB_LISTEN`, `TAKO_HUB_DB`, `TAKO_HUB_TLS_CERT` và `TAKO_HUB_TLS_KEY`. `pnpm hub:dev` chỉ chạy server phát triển giao diện Hub. Xem [hướng dẫn triển khai Hub](deploy/cloudflare-hub/README.vi.md) để biết thêm về hosting, HTTPS và cập nhật.

## Phát hành Windows

Đẩy một tag có chú thích `vX.Y.Z` khớp với phiên bản trong `package.json` ở thư mục gốc. Workflow CI Windows sẽ chạy kiểm tra, build bộ cài và tạo GitHub Release với file `Tako-X.Y.Z-amd64-setup.exe`, dùng nội dung tag làm ghi chú phát hành. Nếu cùng commit đã được đẩy lên `main`, lượt chạy của tag sẽ chờ và dùng lại bộ cài đó. Nếu không có bản build thành công và artifact còn hạn, workflow sẽ tự kiểm tra và build tag. Trình cập nhật trong ứng dụng tìm release này và kiểm tra mã băm của file.

Để phát hành một tag đã có sau khi workflow được đưa lên nhánh mặc định, mở **Actions → Build and verify → Run workflow**, nhập tag vào `release_tag` và chạy. Workflow sẽ checkout và build tag đó; nó không thay thế release đã tồn tại. Để trống trường này nếu chỉ muốn chạy CI mà không phát hành.

## Cấu trúc repository

| Thư mục | Vai trò |
| --- | --- |
| `apps/desktop` | Ứng dụng desktop Wails; module Go riêng |
| `apps/ui` | Giao diện workspace React cho desktop và thiết bị từ xa |
| `apps/hub` | Hub portal độc lập và bộ tải kết nối |
| `cmd/tako` | Điểm chạy CLI và daemon không có giao diện |
| `cmd/tako-hub` | Hub server tự triển khai |
| `internal` | Các dịch vụ backend và giao diện được nhúng |
| `deploy` | File triển khai Cloudflare và tự lưu trữ |
| `scripts` | Công cụ phát triển, build và đóng gói |
| `third_party` | Dependency được cố định phiên bản, giấy phép và bản vá |

## Phát triển và trạng thái dự án

Xem [hướng dẫn đóng góp](CONTRIBUTING.vi.md) để biết các quy ước phát triển và kiểm tra, [hướng dẫn bảo mật](SECURITY.vi.md) để báo cáo vấn đề nhạy cảm, và [mục lục tài liệu](docs/README.vi.md) để tìm hướng dẫn về kiến trúc và kiểm thử. Windows là nền tảng desktop được kiểm tra trong CI; không nên giả định các nền tảng khác có mức độ hỗ trợ desktop tương đương.

Tako được phát hành theo [giấy phép MIT](LICENSE), bản quyền 2026 Cian. Các thành phần bên thứ ba giữ giấy phép và thông báo bản quyền riêng, được đưa vào bộ cài Windows. Các quyết định phát hành còn lại được theo dõi trong [danh sách kiểm tra phát hành](docs/publication.md).
