# ADR 004 — go-pty và runtime ConPTY đóng gói kèm

**Ngày:** 30/11/2026 · **Trạng thái:** Đã triển khai để dùng thử

Thay wrapper dựa trên UserExistsError/conpty bằng
`github.com/aymanbagabas/go-pty` v0.2.3. Dùng chung API quản lý lệnh, I/O,
resize và chờ tiến trình cho Windows, Linux, macOS và các hệ Unix mà thư viện hỗ trợ.

Mặc định Windows dùng runtime ConPTY của hệ điều hành, không nhúng runtime vào
binary. `pnpm build:bundled-conpty`, cờ `-BundleConPTY` của script build hoặc Go
build tag `bundled_conpty` cho phép đóng gói kèm runtime Microsoft. Thử nghiệm
trên máy phát triển xác nhận ConPTY hệ thống loại bỏ chuỗi điều khiển ảnh, nên
chế độ mặc định không bảo đảm thumbnail trên mọi Windows. Upstream go-pty chưa có
API chọn DLL nên dùng bản sao v0.2.3 trong `third_party/go-pty`, được nối bằng
`replace` trong cả module gốc và module desktop. `TAKO_PATCHES.md` và
`tako.patch` ghi rõ thay đổi để so sánh khi cập nhật upstream.

`internal/conptyruntime` chỉ giải nén runtime và gọi
`ConptyReleasePseudoConsole` sau khi tạo tiến trình ở bản bundled. Thao tác release
cho phép đầu đọc nhận EOF sau khi client cuối cùng thoát mà vẫn nhận hết output.
Ở bản system, gọi CloseConsole sau khi shell thoát và giữ pipe để đọc hết output.
Windows tiếp tục dùng Job Object để đóng cả cây tiến trình. Unix dùng session
và process group do go-pty tạo; bản sao slave ở tiến trình cha được đóng sau spawn.

Thêm kiểm thử context thư mục/biến môi trường, UTF-8, exit code khác không,
output cuối cùng và EOF, resize/input, Wait/Close lặp lại, truyền SIXEL/Kitty,
dọn tiến trình con Windows và số handle qua nhiều phiên.

Đã chạy kiểm thử trên Windows và xác nhận thumbnail trong Codex thật qua
backend mới. Package terminal, bộ test và CLI được cross-build cho Linux/macOS
với CGO tắt; chưa xác nhận chạy trên máy Linux/macOS thật. Điều này không đồng nghĩa
toàn bộ ứng dụng desktop đã được kiểm chứng trên cả ba nền tảng.

Runtime assets now use a versioned filename and a machine-readable manifest.
Builds verify the upstream fork plus patch and package dependency notices.
GitHub Actions covers native Windows (both runtime modes), Linux and macOS;
see [dependency maintenance](../dependencies.md).
