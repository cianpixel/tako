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

## Right sidebar alignment

Compared the Orca right sidebar activity bar, panel card, resize handle, file explorer toolbar/rows, Agents header, and Checks presentation directly against `C:/Users/TiMi/Desktop/orca/src/renderer/src/components/right-sidebar`.

- Replaced the underline-style activity buttons with 28px selected pills in 36px hit areas; native desktop uses Orca's 40px panel strip. Added Top/Side positioning, context-menu moves/reset, drag reorder, arrow/Home/End navigation, keyboard reorder, measured overflow and saved preferences.
- Width defaults to 280px with a 220px minimum and a viewport-dependent maximum reserving 320px for the center. Mouse resize, 16px/64px keyboard steps, Home/End and double-click reset persist the width. Closing the inspector leaves a visible reopen button; Ctrl+Shift+H toggles it.
- Explorer uses a 28px toolbar, collapsible search, floating More menu, 26px desktop rows, Orca indentation and file-type icons. Undo/Redo moved into More. File operations, keyboard navigation and state retention use the existing implementation.
- Agents retains session filters, groups, resume and history; the account selector moved into view options to match the reference header structure.
- Checks uses flat summary/list sections, collapsible checks, correct success/failure/pending/cancelled/neutral handling and a status dot. Added Markdown PR conversation/reviews, a comment composer backed by GitHub CLI, and a failing-check action opening a chat draft with the failure context.
- PR comment requests have size/number/NUL validation, workspace path validation, command argument separation and existing CLI timeout handling. No real PR comments were posted during verification.

Validation: TypeScript and targeted Go/Node tests pass. Headless Chrome journeys pass for all four panels, search/menu, position/reorder/resize persistence, keyboard navigation, conversation read/post with fixture data, 375px drawer/overflow, Explorer row geometry, Source Control comparison recovery and retained inactive panel state. Screenshots are under `screenshots/orca-right-sidebar/`; review binary is `output/orca-right-sidebar/tako.exe`.

Limits: source-based alignment has not been measured by pixel overlay against a running Orca at identical DPI. Orca plugin panels, SSH port forwarding, folder-workspace attachment views and full inline review-thread editing/resolution are not implemented by this change. Conversation supports PR timeline comments and textual reviews; inline code threads still open through GitHub. Native desktop behavior is build-verified; browser journeys use fixtures rather than a live WebView2 session.

### Reveal behavior follow-up

Read Orca's `listing/entry-context-menu.tsx`, `lib/files/os-open/reveal-in-file-manager.ts`, `store/slices/editor/explorer/explorer-dir-state.ts`, `navigation/useFileExplorerReveal.ts`, and main `ipc/shell/shell.ts` before correcting these flows.

OS Reveal and in-app Explorer navigation are separate actions. OS Reveal now uses explicit Windows Shell folder/item selection, checks file existence, and refuses remote-owned paths in the client; deleted files show the OS action disabled. The in-app action resets search, expands ancestors, waits for delayed directory reads, selects and scrolls the target into view, flashes for two seconds and retains selection afterward. If the target has vanished, it selects the nearest visible parent. Automatic active-file reveal remains quiet, and inactive panels wait until activated.

Headless Chrome verified delayed nested directory loading, search reset, selected target visibility, flash expiry/persistent selection and disabled remote OS reveal. Existing Explorer rows, Source Control comparison and inspector retention journeys pass. Production UI and Windows build pass. Actual Windows Explorer window interaction has not been exercised on the user's desktop.

### Activity inbox

Compared Orca's `SidebarHeader`, `SidebarSectionHeader`, `sidebar-activity-body`, `ActivityInbox`, its empty/header/toolbar/row components, keyboard actions, agent entry classification and rail unread dot. Activity now replaces the workspace sidebar shell: no Search, Agent Dashboard, Bots, Projects or grouped historical session list. The header, 40px empty-state padding, CheckCheck icon, text sizes and spacing follow the source.

The inbox uses explicit agent turn state and recorded notifications. Running, monitoring, idle, interrupted and unrelated indexed sessions do not become inbox rows. Live permission requests remain to-dos after reading; closed-terminal outcomes remain readable without reopening a dead pane. Read and cleared marks, filters and bounded notification history persist. Alert preferences suppress delivery without suppressing inbox records. Unread ordering stays stable during a visit. Supports read/unread, bulk selection including ranges, clear, status/search/unreads filters, keyboard navigation and the rail's shared unread dot. Tako's bot API has no equivalent of Orca's owner-task/access-request records; those records are not fabricated from bot run history.

Verification: `node apps/ui/tests/activityInbox.browser.cjs` against Vite covers classification, empty state, navigation into a waiting terminal, read/to-do rules, filtering, bulk clear, persisted clear marks, keyboard actions, the real App sidebar replacement, rail dot/read synchronization and alerts-disabled recording. Production UI (including TypeScript) and Windows desktop build pass. Review artifact: `output/app-rail-review/tako.exe`; headless screenshots alongside it. Native desktop interaction has not been exercised.

### App rail customization and account menus

Motion implementation below supersedes the earlier Web Animations prototype. Menus now use Radix Menu/Presence and CSS animation states, matching Orca's 150ms ease fade, side-aware 8px entrance and .98/1/.95 scales.

The ellipsis opens checkbox rows for Tasks, Automations, Artifacts, Skills, Plugins and Tako Mobile, followed by Auto-hide rail. Toggling keeps the menu open and at its opening position while icons move. The extra footer Sliders button is removed. Preferences migrate from the existing storage key and synchronize across windows. Short rails put overflowing destinations in More, with customization in a submenu. Menu triggers survive switching between More and Customize so closing returns focus to a connected button.

Matched Orca's 176px customization menu, 208px account menu, 8px anchor offset, 26px rows, 13px text, 6px padding, 12px surface radius and dark border/separator/shadow values. Popups render in a portal with viewport collision handling. Keyboard support includes toolbar roving, Account ArrowDown, menu arrows/Home/End/typeahead, submenu Left/Right, Escape and Tab. Auto-hide uses 90ms hover intent, 320ms exit grace, a 420ms slide, reduced-motion support, and menu/keyboard-focus retention.

The account menu reads the current host's Hub identity, shows its initial, and links Settings, shortcuts, feedback, documentation, releases and update checking. Local Hub sign-out uses the existing confirmation and disconnect API; remote viewers cannot disconnect the host. Reload window refreshes the interface. These use Tako's existing services: no Orca profile authentication or native application restart is emulated.

New destinations have working entry points: Artifacts browses document/media files in the active workspace and opens the existing editor; Skills and Plugins browse local manifests and show details; Tako Mobile opens the existing remote/pairing panel. Skills/Plugins are local catalogs, not Orca's marketplace/install/uninstall managers. The authenticated catalog endpoint scans server-chosen user/account roots only, skips symlinks and non-regular files, bounds traversal/output, returns only public plugin metadata, and marks limited skill previews.

Verification: headless Chrome journeys under `output/app-rail-review/` exercise menu persistence/anchoring, every destination, Hub profile/sign-out cancellation and confirmation, keyboard focus, overflow submenu changes, viewport bounds and auto-hide. Real App navigation and the Activity journey pass. `go test ./internal/api -run '^TestRailCatalog' -count=1` checks manifest bounds, deduplication, symlink exclusion, metadata-only plugin output and invalid catalog selection. Production UI and isolated desktop build pass. No native application windows were launched.

### Exact Windows Shell call

Verified Orca's installed Electron version (`45.6.1`) against `https://github.com/electron/electron/blob/v45.6.1/shell/common/platform_util_win.cc` (`ShowItemInFolderOnWorkerThread`). The call initializes COM STA, gets the desktop IShellFolder, parses the parent path with a trailing separator and the full file path, then calls `SHOpenFolderAndSelectItems(parentPIDL, 1, &absoluteFilePIDL, 0)`. It does not use `explorer.exe /select` or `ILFindLastID` for its selection argument.

Tako now follows that selection argument shape and prefers the trusted native desktop bridge over the daemon HTTP handler for local Reveal. An existing healthy daemon is deliberately reused on startup, so updating the executable alone did not guarantee that previous HTTP handler changes were running. No daemon restart or terminal termination is needed for the native route.

A Windows test calls the actual COM/Shell parsers and round-trips both PIDLs via `SHGetPathFromIDListEx`, including Unicode, commas and spaces; missing files are rejected before selection. The test stops before opening Explorer, preserving the user's desktop focus. Desktop bridge tests, TypeScript and production builds pass. Actual visible Explorer selection remains unverified.

### Sidebar seam correction

Orca's main.css uses `--sidebar-border` (white 7%) for the workspace card's left border and explicitly overrides the open right sidebar with `--worktree-sidebar-section-divider` (white 14%; main.css around line 2429). The two seams are intentionally different. Both composite over the #2a2a2a shell frame: left #393939, right #484848, each 1px. Tako's right separator now uses the 14% composite instead of the earlier 7% composite; left remains unchanged. A headless CSS comparison fixture verifies these exact colors and widths against the extracted source rules. This is a CSS fixture comparison, not pixel overlay of live Orca windows.

### Change scope and section header

Aligned the scope toolbar and section header with Orca's `panel/change-scope-bar.tsx`, `panel/file-filter-controls.tsx`, `panel/header-overflow-menu.tsx`, and `listing/section-header.tsx`: 34px scope row with 12px side padding and no extra top rule; inline Search/List-Tree/More controls; section label/count followed by the chevron, 24px minimum toggle height, 8px inner inset, existing 12px/4px vertical section spacing. Filtering uses the 28px field surface and returns focus to Search on Escape/clear. View mode is an inline action rather than a duplicate overflow item.

Headless journey verified measured scope height, trailing-chevron DOM order, collapse/expand, both view modes, file filter and bulk-action hiding, Escape focus restoration, scope selection, overflow contents, Discard cancellation without mutation, View all opening the unstaged combined diff, and Stage all passing the two exact section paths. These use fixture data only. Existing Explorer/compare/inspector regression journeys and production builds pass.

## Terminal inline images and appearance

Reproduced Kitty image loss with the real xterm addon: transmit image, place it, delete placements using lowercase `d=a`, redraw a multiline prompt, then place the same image ID. Before the change the addon returned `ENOENT:image not found` and storage fell to zero. Orca's pinned addon patch preserves transmitted image data during placement-only deletion; the same sequence now returns `OK` and image pixels remain visible.

Imported Orca's MIT-licensed patch for `@xterm/addon-image@0.10.0-beta.335` through pnpm patchedDependencies, including shipped bundles/types and reviewable source. License and provenance live in `patches/`. Added full-viewport repaint on image registration, disabled missing-image checkerboard placeholders, and matched Orca's bounded image decoder/storage options. Removed obsolete polling for a persistent SIXEL decoder: the patched addon acquires decoders synchronously per image.

Appearance comparison used Orca's Ghostty Default Style Dark and platform settings. Background/palette/selection, Cascadia Mono 14px and Windows weights 400/700 were already aligned. Corrected foreground/cursor to #ffffff and desktop scrollbar width to 7px; retained configured user font/zoom preferences.

Verification: WebGL and DOM journeys cover two image IDs, one-to-three-line redraws, placement-only deletion, resize, virtual placements, explicit image deletion and actual visible image pixels. Mobile attachment, terminal control and replay/startup journeys pass; nine input/attachment/replay Node tests and TypeScript pass. Production UI and Windows desktop build pass (`output/terminal-image-review/tako.exe`). Screenshots under `screenshots/terminal-image-review/`. Tests use terminal protocol fixtures; no claim that every CSS difference or a live Codex/WebView2 session has been verified.


## Radix overlay migration

Pinned `radix-ui` 1.6.7, `@radix-ui/react-menu` 2.1.24 and `tw-animate-css` 1.4.0 to match the inspected Orca installation. Shared adapters live in `apps/ui/src/components/overlays/RadixOverlays.tsx`. They use actual Radix menu items, checkbox items, submenu triggers/content, Dialog and Popover, with Floating UI positioning and Radix focus/dismissal/presence. Select and Tooltip use the corresponding Radix primitives directly. The old manual rail animation hook and portal/focus-trap implementations were removed.

Migrated the app rail, workspace/project/agent menus, tab/editor/terminal context menus, terminal link actions, History, Explorer, inspector tab options, Source Control, Activity filters, quick commands, launcher and editor actions. Regular menu triggers open on pointer-down. Existing handlers retain ownership of action success/error and intentional stay-open behavior, including abort arming and failed asynchronous actions. Nested submenus use Radix pointer grace and keyboard navigation; cramped mobile submenus are shifted into the viewport and retain focus when overlapping the parent.

Migrated confirmations/prompts/alerts, Settings, workspace create/edit/delete forms, folder/project/account/resume pickers, command palette, file/log/diff/image previews, task/bot/automation editors, mobile sheets/drawers, and the phone-driver status dialog. Retained content data lasts only through Radix's exit lifecycle. Busy forms still block dismissal, nested pickers/selects close independently, cancellation retains drafts, and closing restores an existing opener without stealing focus from a newly opened surface. The resume picker still mounts closed after startup and fetches only on an explicit request.

Hub form/action/confirmation dialogs and QR scanner also use Radix Dialog, preserving camera lifecycle, viewport adaptation, swipe dismissal and background inert locks. Modal content uses the existing Tako/Hub surfaces; moving to Radix changes interaction infrastructure, not all layout designs into exact copies of Orca. Browser-native file pickers and host authentication windows remain host-owned.

Validation: UI/Hub TypeScript; headless real-App navigation and rail checkbox/Hub account/overflow/auto-hide flows; modal focus trap/restore, nested dialog/select, busy guards, draft retention, prompt/confirm queue, menu-to-dialog and mobile sheet/drawer cleanup; Activity, resume activation, Source Control compare, Explorer rows, terminal control, terminal links and inspector retention. Existing workspace/terminal/Hub browser journeys now wait for exit animations and use the new menuitem semantics; synchronous DOM-removal assertions are intentionally not performance contracts. The Hub sheet journey covers rename/remove failure recovery, bottom/desktop placement, background locks, swipe and short viewports. Production UI/Hub builds pass; the isolated Windows desktop artifact is `output/radix-overlays-review/tako.exe`. Native WebView2 interaction and a quantified performance comparison with Orca have not been measured.
