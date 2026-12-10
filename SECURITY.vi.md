# Báo cáo vấn đề bảo mật

[English](SECURITY.md) | [Tiếng Việt](SECURITY.vi.md)

Không đăng thông tin đăng nhập, khóa riêng, mã ghép nối, nội dung phiên hoặc chi tiết khai thác trong issue công khai.

Nếu repository đã bật báo cáo lỗ hổng riêng tư trên GitHub, hãy dùng **Security → Report a vulnerability**. Nếu tùy chọn đó không khả dụng, hãy mở issue để xin kênh liên hệ riêng mà không đưa thông tin nhạy cảm vào issue. Dự án chưa thiết lập cam kết về thời gian phản hồi hoặc các phiên bản được hỗ trợ.

Báo cáo riêng tư hữu ích nên có commit hoặc phiên bản bị ảnh hưởng, nền tảng, loại kết nối, các bước tái hiện, tác động và ví dụ tối thiểu dùng dữ liệu giả.

Tako có thể chạy lệnh và truy cập file thông qua CLI của nhà cung cấp. Truy cập từ xa và ghép nối cho phép truy cập workspace đó. Hãy cập nhật desktop, Hub và các công cụ nhà cung cấp, đồng thời xem kỹ quyền được chọn cho từng agent.

Cơ sở dữ liệu runtime, thư mục home của tài khoản, log, file môi trường và khóa TLS cần được giữ ngoài version control. Nếu thông tin đăng nhập bị lộ, hãy thu hồi hoặc đổi tại nơi cấp; xóa file hay commit không tự vô hiệu hóa thông tin đó.
