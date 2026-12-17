# Orca: tự chuyển tài khoản khi hết quota

Ghi chú nghiên cứu từ mã nguồn Orca trên Desktop, phục vụ thiết kế tính năng tương ứng trong Tako sau này. Đây là mô tả hành vi quan sát được trong mã, không phải tính năng đã triển khai trong Tako.

## Thời điểm kích hoạt

- Tự chuyển tài khoản mặc định **tắt** và cần được bật bằng tùy chọn “Switch accounts automatically”.
- Với Codex trong terminal, Orca nhận diện lỗi `usage_limit_exceeded` khi lượt làm việc kết thúc. Cơ chế này không chủ động chuyển chỉ vì thanh quota còn 5% hay 10%.
- Antigravity có bộ nhận diện riêng cho lỗi quota và một số lỗi quyền dự đoán; không giả định mọi lỗi provider đều có cách xử lý giống Codex.

## Ví dụ một phiên Codex

1. Phiên đang dùng tài khoản A gặp lỗi hết quota; lượt hiện tại dừng lại.
2. Nếu tự chuyển được bật, Orca tìm tài khoản khác theo thứ tự đã sắp xếp, có vòng lại đầu danh sách. Tài khoản bị pause, đã đăng xuất hoặc đang chờ quota reset bị bỏ qua. Tài khoản có số liệu mới cho thấy còn quota được ưu tiên; tài khoản chưa rõ quota có thể được thử nếu không có ứng viên đã xác nhận còn quota.
3. Nếu tài khoản B được chọn và phiên đủ điều kiện di chuyển, Orca chuyển tài khoản được chọn, khởi chạy lại agent trong pane, resume phiên và gửi yêu cầu tiếp tục tự động: “Continue where you left off. Retry with the same models you were using, including for subagents.”
4. Đây là một lượt tiếp tục sau khi lượt trước đã thất bại, không phải chuyển credential giữa một request đang chạy. Agent cần đọc lại ngữ cảnh và trạng thái workspace; thao tác dở không được bảo đảm tiếp tục liền mạch tuyệt đối.

Chuyển lựa chọn tài khoản trên host cũng có thể ảnh hưởng tài khoản được dùng bởi các phiên mới. Các phiên khác đang chạy không mặc nhiên chuyển ngay: hành vi phụ thuộc provider, loại phiên, cài đặt và điều kiện an toàn.

## Điều kiện và trường hợp không chuyển

- Đối với Codex terminal, mã kiểm thử của Orca yêu cầu chia sẻ lịch sử giữa các tài khoản để có thể resume trên tài khoản mới; kiểm thử đó cũng loại trừ pane WSL khỏi nhánh host này.
- Orca kiểm tra trạng thái phiên và tài khoản lại trước khi chuyển, để không thực hiện một thao tác đã bị người dùng hoặc một thay đổi khác thay thế.
- Nếu không có tài khoản thay thế phù hợp, Orca giữ phiên và hiển thị lý do tương ứng: không có tài khoản khác, các tài khoản đang pause, đã hết quota, cần đăng nhập lại, không kiểm tra được hoặc không thể di chuyển lịch sử.
- Orca có cơ chế tự tiếp tục khi quota reset; việc tiếp tục phụ thuộc cài đặt, dữ liệu reset và điều kiện của phiên. Bật tự chuyển tài khoản cũng bật cơ chế tiếp tục khi reset trên host hỗ trợ.
- Logic recovery được triển khai riêng cho native chat và terminal. Không suy ra rằng mọi phiên, mọi remote host hoặc mọi trường hợp đều được resume tự động.

## Điểm tham chiếu trong checkout Orca

Các đường dẫn dưới đây tương đối với thư mục `Desktop/orca` và mô tả phiên bản mã đã xem:

- `src/shared/settings/host-owned-settings.ts`: mặc định tự chuyển là `false`.
- `src/main/runtime/terminal/recovery/terminal-usage-limit-detect.ts`: nhận diện lỗi hết quota theo provider.
- `src/main/runtime/terminal/recovery/terminal-usage-limit.test.ts`: kiểm thử chuyển và resume terminal Codex, cùng điều kiện chia sẻ lịch sử.
- `src/main/providers/accounts/next-account-resolution.ts` và `src/shared/agent-accounts/next-account-in-order.ts`: chọn tài khoản theo thứ tự, quota, trạng thái đăng nhập và pause.
- `src/main/providers/accounts/automatic-account-switch.ts`: điều phối chuyển tài khoản sau khi gặp giới hạn.
- `src/main/providers/accounts/automatic-switch-reason.ts`: lý do không thể chuyển.
- `src/main/native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-send.ts` và `structured-agent-session-usage-limit-continue-message.ts`: tiếp tục native chat.
- `src/shared/native-chat/transcript/continuation/native-chat-usage-limit-cut.ts`: nội dung yêu cầu tiếp tục và điều kiện liên quan đến reset.

## Phạm vi triển khai sau này trong Tako

Trước khi triển khai cần thiết kế riêng việc chia sẻ và xác minh lịch sử, phát hiện lỗi quota đáng tin cậy, lựa chọn tài khoản và thời gian chờ, phục hồi phiên, xử lý xung đột với thao tác người dùng, cùng kiểm thử cho từng provider và loại phiên. Không nên coi việc đổi tài khoản mặc định đơn thuần là đã chuyển được một phiên đang chạy.
