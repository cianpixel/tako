# Activity: các khác biệt còn lại so với Orca

Ghi chú này mô tả phạm vi còn thiếu sau khi bổ sung Activity inbox, lưu sự kiện terminal tại host và đồng bộ dấu đọc/xóa trong Tako. Đây là danh sách công việc để xem xét sau, không phải tuyên bố rằng hai ứng dụng đã tương đương hoàn toàn.

## Nguồn dữ liệu chưa có

- **Bot item “Needs you”**: inbox Orca tổng hợp các item bot đang cần chủ sở hữu, có trạng thái đọc và thao tác mở hoặc trả lời nhanh. Tako chưa có mô hình item và sự kiện tương đương; không nên tự suy diễn task ở trạng thái `review` thành yêu cầu của bot.
- **Yêu cầu truy cập**: Orca hiển thị yêu cầu truy cập đang chờ và cho phép xử lý. Tako chưa có nguồn dữ liệu, vòng đời hoặc giao diện xử lý tương ứng trong Activity.
- Orca nhận diện và loại các child worker do agent điều phối khỏi inbox chính. Tako hiện tổng hợp theo terminal và chưa có đầy đủ danh tính điều phối để áp dụng cùng quy tắc trong mọi trường hợp.

## Trải nghiệm Activity Center

- Tako có inbox ở sidebar với tìm kiếm, lọc, chọn nhiều, phím tắt và danh sách ảo hóa. Chưa có Activity Center dạng trang riêng với danh sách thread, vùng chi tiết/terminal portal, nhóm theo project/worktree/agent và các tùy chọn trình bày như bề mặt tương ứng của Orca.
- Các dòng lịch sử còn thông tin workspace có thể điều hướng về workspace; Tako chưa có cơ chế khôi phục/mở lại mọi pane đã đóng hoặc quick reply cho bot item như Orca.

## Lịch sử và đồng bộ

- Daemon Tako ghi tối đa 2.000 sự kiện terminal gần nhất; chỉ những sự kiện phát sinh sau khi có cơ chế này được ghi. Notification cũ của từng thiết bị không tự được nhập ngược thành lịch sử host.
- Dấu đọc/xóa được gộp trên host theo từng khóa, có hàng đợi cục bộ khi mất kết nối. Cơ chế này chưa có đầy đủ phân biệt chủ sở hữu/người dùng, seed, dọn dấu cũ và xử lý host có phiên bản cũ như hệ thống Activity marks của Orca.
- Sự kiện host hiện chủ yếu đến từ `terminal.activity` và `terminal.turn_completed`, không phải một journal tổng quát cho mọi loại phiên và nguồn hoạt động như Orca. Nội dung notification và sự kiện có thể khác nhau nếu một thiết bị bỏ lỡ tín hiệu tức thời.
- Dấu đọc/xóa không xóa sự kiện trong lịch sử host; dữ liệu cũ được giới hạn theo số lượng, không có UI quản lý thời gian lưu giữ.

## Kiểm thử còn cần làm

- Thử đầu cuối với daemon thật, hai thiết bị/host được ghép nối, ngắt rồi nối lại mạng, chuyển host và các thay đổi đọc/xóa đồng thời.
- Thử Codex và Antigravity thật: chờ người dùng, hoàn tất, thất bại, đóng terminal, mở lại workspace và trường hợp có child agent đang chạy.
- Đối chiếu giao diện thực tế giữa hai ứng dụng ở desktop và mobile; các browser fixture hiện có không thay thế kiểm thử dữ liệu và tiến trình thật.
