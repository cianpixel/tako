# Kết nối trực tiếp qua Tailscale HTTPS (tùy chọn)

[English](remote-tailscale-guide.en.md) | [Tiếng Việt](remote-tailscale-guide.md)

Với Hub, chỉ cần ghép nối một lần: Tako tự thử LAN/Tailscale IP/WebRTC và
chuyển sang Hub relay khi cần. Không cần bật Serve để dùng Tailscale qua Hub.
Xem [hướng dẫn Hub](../../deploy/cloudflare-hub/README.md) cho luồng kết nối này.
Các bước dưới đây dành cho truy cập trực tiếp bằng URL HTTPS của PC.

Tako mặc định **chỉ lắng nghe trên `127.0.0.1`** và **bắt buộc xác thực** cho mọi kết nối (kể cả localhost).

Để sử dụng đầy đủ tính năng **Mobile PWA** (cài đặt ra màn hình chính trên iOS Safari / Android Chrome và dùng Clipboard API), kết nối bắt buộc phải chạy qua **HTTPS có chứng chỉ hợp lệ**.

## Truy cập trực tiếp bằng Tailscale HTTPS (`tailscale serve`)

Không cần mở port router, không cần tự cài self-signed certificate và không cần cloud relay trung gian.

### Bước 1: Khởi chạy Tako Daemon cho phép domain Tailscale
```powershell
.\tako-cli.exe daemon start --trusted-origin "*.ts.net"
```

### Bước 2: Bật Tailscale HTTPS proxy tới Tako Daemon
```powershell
tailscale serve --bg http://127.0.0.1:47821
```
Tailscale sẽ hiển thị URL HTTPS riêng tư của máy tính bạn (ví dụ: `https://my-pc.tailnet-xxxx.ts.net`).

### Bước 3: Ghép nối điện thoại (Pairing)
1. Trên Desktop Tako (hoặc chạy `tako-cli remote pair`), bấm **Tạo mã Pairing 6 số** (mã chỉ có hiệu lực 2 phút và dùng 1 lần).
2. Trên điện thoại (đã bật cùng mạng Tailscale), mở `https://my-pc.tailnet-xxxx.ts.net`.
3. Nhập **Mã 6 số** và tên thiết bị → bấm **Kết nối**.
4. *(Tùy chọn)* Chọn **Add to Home Screen / Cài đặt ứng dụng** để dùng như app PWA độc lập.

### Bước 4: Thu hồi thiết bị bất cứ lúc nào
Vào mục **Remote / Pairing** trên Desktop (hoặc chạy `tako-cli remote revoke <device-id>`) để thu hồi ngay lập tức cả Bearer token lẫn phiên trình duyệt của thiết bị đó.
