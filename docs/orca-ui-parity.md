# Terminal và sidebar theo Orca

Đối chiếu source Orca tại `C:/Users/TiMi/Desktop/orca`, tập trung hai vùng trong ảnh tham chiếu: tab/tiêu đề terminal và danh sách project/worktree.

| Vùng | Trước | Sau |
| --- | --- | --- |
| Tab terminal | Rộng 300px, dạng ô, gạch trắng dưới tab chọn | Pill cao 26px, rộng theo tên 88–220px, bo 6px, khoảng cách và mép 6px |
| Tab được chọn | Màu cố định khác nền terminal | Trộn foreground 20% với nền pane, theo dark token Orca |
| Tiêu đề pane | Không có hàng tên và thao tác riêng | Hàng 24px, icon shell/provider, tên workspace, nhãn shell, chia pane và đóng |
| Tên shell chung | Hiện powershell/cmd trên tab | Hiện tên thư mục; tên do người dùng đặt được giữ nguyên |
| Worktree ẩn | Chevron đứng trước câu thông báo | Thông báo, chevron, nút giữ ẩn theo thứ tự Orca |
| Project | Chiều cao theo nội dung, chevron luôn hiện | Hàng 28px, thao tác phụ hiện khi rê chuột/focus |
| Worktree | Chuyển màu chậm, branch monospace, badge thiếu viền | Paint tức thời, branch dùng font UI, badge primary có viền |
| Agent Dashboard | Chỉ có nút activity trên đầu Projects | Thêm nút ngay dưới Search, dùng trạng thái activity đã có |
| Shell trong card | Shell thường cũng được đếm thành agent | Chỉ provider agent được đưa vào các hàng agent; shell vẫn giữ trạng thái workspace đang hoạt động |
| Toolbar tab | Command trống, chia ngang/dọc, terminal ngoài và Settings nằm trên thanh tab | Bỏ cụm này; dùng nút `…`/Pane Actions. Khi chưa có command, menu chỉ có Add command; khi có split, thêm Close split pane |
| Đổi tên | Hộp thoại đổi tên tab; tên pane dùng chung với tab | Sửa trực tiếp bằng Enter/Tab/blur, Escape hủy, không gửi khi IME đang ghép chữ. Tên pane lưu độc lập |
| Sắp xếp tab | Chỉ thứ tự khôi phục terminal | Kéo sắp xếp terminal/editor và lưu theo host/workspace; pinned đứng trước |
| Tràn tab | Ẩn scrollbar, không có nút cuộn | Mũi tên trái/phải chỉ hiện khi tràn, tự đưa tab đang chọn vào vùng nhìn, cuộn bằng wheel |
| Bàn phím | Alt+số dùng thứ tự terminal trong state | Alt+số theo thứ tự đang thấy; thêm Home/End, mũi tên, Ctrl+Tab, Ctrl+Shift+Tab, Ctrl+W |
| Menu tab | Chưa có đóng các tab bên trái/phải | Thêm hai thao tác này, giữ xác nhận và không đóng pinned; split nhắm đúng tab được bấm phải |
| Lề terminal | Grid được căn theo phần chiều rộng còn thừa | Neo trái, padding 4px; title dùng opacity 58%, sublabel 28%, nút 24px theo CSS Orca |

Nguồn thông số: Orca `assets/main.css`, `assets/terminal.css`, `components/tab-bar/strip/tab-width-rules.ts`, `drop-indicator.ts`, `components/sidebar/worktree-list/rows/SectionHeader.tsx`, `listing/ImportedWorktreesVisibilityLine.tsx` và `workspace-card/surface/worktree-card-surface.tsx`.

## Kiểm tra

- TypeScript và production UI build thành công.
- Chạy browser journey `workspaceMenu.browser.js`: menu theo project/worktree/agent, pin, unread, sleep/wake, bàn phím, vị trí menu và xác nhận xóa đều pass.
- Trình duyệt Chrome headless: pill đúng 26px và giới hạn 88–220px; header đúng 24px; chọn tab bằng chuột và Enter; tên dài tự cắt; không tràn ngang ở 1440px và 375px; header desktop ẩn ở mobile.
- Ảnh kiểm tra ở `screenshots/orca-parity/`. Đây là dữ liệu fixture, không phải phiên terminal thật của người dùng.
- Browser journey bổ sung đã pass: toolbar không còn nút dư; menu Escape/return-focus; inline rename và Escape; tên pane độc lập và được khôi phục; kéo tab và khôi phục thứ tự; chia/đóng pane; mũi tên cuộn tab.

Probe phát hiện các đặc điểm nhỏ hơn mặc định skill: chữ 10–11px, nút icon nhỏ và scrollbar xterm 5px. Các thông số này giữ theo reference/code hiện có. Timestamp xám và chữ badge primary có tương phản thấp hơn 4.5:1; chưa điều chỉnh vì yêu cầu khớp Orca. Viền worktree không được chọn cố ý trong suốt.

## Expanded workspace functionality

The missing areas listed in the earlier review are now implemented:

- Orca-style 40px app rail with Workspaces, Activity, Tasks, Automations, page/settings menus, customization, auto-hide, workspace reveal and keyboard navigation.
- Tasks: list/board, search/project filter, create/edit/delete, drag status and start in chat. SQLite migration v4 persists tasks; revision checks reject conflicting updates/deletes.
- Automations use the existing backend scheduler: recurrence/timezone, account or existing bot, current workspace or new worktree, pause/resume/run now, run history/output/cancel and terminal access.
- Nested horizontal/vertical pane trees, independent group tab strips, pointer/keyboard resizing, moving tabs between groups and closing groups. Layout persists per host/window.
- Moving a tab into a new or existing window waits for destination acknowledgement before removing the source tab; the PTY stays alive. Dirty files must be saved first.
- New Chat uses persisted backend bot sessions with history, send/stop, Markdown output and terminal access. Chat/browser/editor metadata restores alongside terminal layouts.
- Browser panes provide URL navigation/back/forward/reload and sandboxed preview. Sites blocking iframe embedding require the separate browser-window button. Browser windows cannot call privileged Tako native RPC.
- Project icons support emoji and PNG/JPEG/WebP/GIF uploads up to 128 KB. Custom agents launch configured terminal commands; structured chat/account switching currently supports Codex and Antigravity.

Validation:

- TypeScript, production UI and Windows desktop builds pass. Review executable: `output/orca-expansion/tako.exe`.
- Go tests for `internal/api` and `internal/storage` pass, including task persistence/revision conflicts and existing automation scheduler tests. Desktop URL/isolation/native bridge tests pass.
- Twelve Node tests cover nested pane geometry/group transfers, selection restore/host isolation and browser URL validation.
- Headless Chrome journeys pass: Tasks CRUD/board, Automations create/pause/run, three nested panes/resizing, chat send/stop, browser preview/native fallback, acknowledged window transfers without killing PTYs, and terminal recovery after closing the destination.
- Additional checks cover project icon persistence, custom agent persistence/launch, restored browser selection and no horizontal overflow at 375px. Journeys use fixture data and do not launch real agent jobs or schedules against user projects.
- Screenshots: `screenshots/orca-expansion/`.

Parity limits: no pixel-overlay measurement against a running Orca window at identical DPI/data, and no interaction test of the newly added windows inside a real WebView2 session. This is not a claim of complete product-wide Orca parity. Cross-origin browser navigation inside an embedded page is subject to browser sandbox restrictions.
