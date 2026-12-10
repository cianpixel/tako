# Đóng góp cho Tako

[English](CONTRIBUTING.md) | [Tiếng Việt](CONTRIBUTING.vi.md)

Tako sử dụng [giấy phép MIT](LICENSE). Các đóng góp nên dùng cùng giấy phép; hãy giữ nguyên thông báo bản quyền và giấy phép áp dụng cho thành phần bên thứ ba.

## Phát triển

Dùng các phiên bản công cụ được chỉ định trong `go.mod`, `apps/desktop/go.mod` và `package.json`. Cài dependency bằng `pnpm install --frozen-lockfile`, rồi chạy `pnpm dev` trên Windows. CLI của các nhà cung cấp được cài riêng. Dùng tài khoản thử nghiệm và project tạm khi kiểm tra tài khoản hoặc terminal.

Các script pnpm trên Windows dùng `scripts/run-powershell.mjs` để chạy Windows PowerShell với đường dẫn module riêng. Cách này cũng hỗ trợ pnpm được khởi chạy từ PowerShell 7 trong CI mà không thay đổi môi trường của shell đang gọi.

Giao diện PC (`apps/ui`) và Hub portal (`apps/hub`) độc lập. Build cả hai trước khi kiểm tra thay đổi đối với bộ tải kết nối hoặc tài nguyên được nhúng:

```powershell
pnpm build:ui
pnpm build:hub:ui
node --test "apps/ui/tests/*.test.mjs"
node --test "apps/hub/tests/*.test.mjs"
node --test "scripts/*.test.mjs"
node --test "deploy/cloudflare-hub/*.test.mjs"
go test ./...
go vet ./...
go run ./tools/deps verify
```

Desktop shell là một module Go riêng:

```powershell
Push-Location apps/desktop
try { go test ./... } finally { Pop-Location }
```

CI kiểm tra ConPTY đóng gói kèm và build một bộ cài Windows, tương ứng với `pnpm build:win`. Xem [hướng dẫn kiểm thử](docs/README.vi.md) cho các bước dùng trình duyệt và kiểm tra thủ công. Các test kết thúc bằng `.browser.js` cần môi trường trình duyệt được mô tả riêng; các lệnh Node ở trên không chạy chúng.

Test tích hợp mạng cần bật riêng vì chúng mở cổng lắng nghe và có thể kích hoạt yêu cầu từ Windows Firewall:

```powershell
go test -tags=p2p_network_tests ./internal/p2p
```

## Thay đổi và review

- Giữ thay đổi tập trung; giải thích hành vi người dùng nhìn thấy và cách kiểm tra.
- Giữ nguyên tính cô lập tài khoản, lịch sử gốc của nhà cung cấp và quy tắc sở hữu terminal.
- Thêm kiểm thử hồi quy khi sửa hành vi; cập nhật tài liệu vận hành khi lệnh thay đổi.
- Không đưa bundle giao diện được sinh ra, binary, cơ sở dữ liệu, log hay thông tin đăng nhập vào Git.
- Dùng kết thúc dòng LF. Giữ nguyên file giấy phép, archive và bản vá từ upstream.
- Cập nhật manifest dependency và thông báo bản quyền cùng nhau; không sửa file bên thứ ba đã cố định phiên bản chỉ để thỏa mãn công cụ định dạng. Xem [bảo trì dependency](docs/dependencies.md).
- Khi sửa tài liệu song ngữ, cập nhật cả hai bản hoặc ghi rõ bản dịch cần cập nhật và commit nguồn. File không có hậu tố là bản gốc, trừ `docs/security/remote-tailscale-guide.md` có bản gốc tiếng Việt.

Khi báo lỗi, hãy nêu phiên bản hoặc commit, phiên bản Windows, loại kết nối, các bước tái hiện và kết quả mong đợi. Xóa token, mã định danh tài khoản, đường dẫn riêng tư và nội dung terminal khỏi log hoặc ảnh trước khi đính kèm.
