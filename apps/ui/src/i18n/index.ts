import { useCallback, useEffect, useSyncExternalStore } from 'react';
import { loadSettings, saveSettings, TakoSettings, UILanguage } from '../utils/settings';

export type { UILanguage };

export const SUPPORTED_LANGUAGES: readonly { id: UILanguage; label: string; nativeLabel: string }[] = [
  { id: 'en', label: 'English', nativeLabel: 'English (Default)' },
  { id: 'vi', label: 'Vietnamese', nativeLabel: 'Tiếng Việt' },
] as const;

/**
 * Bilingual translation dictionary.
 * English ('en') is the default language; Vietnamese ('vi') is the secondary language.
 * All code comments and internal logs use English.
 */
const VI_DICTIONARY: Record<string, string> = {
  // Common actions & labels
  'common.cancel': 'Hủy',
  'common.confirm': 'Xác nhận',
  'common.save': 'Lưu',
  'common.close': 'Đóng',
  'common.ok': 'OK',
  'common.delete': 'Xóa',
  'common.remove': 'Gỡ bỏ',
  'common.change': 'Thay đổi',
  'common.browse': 'Chọn…',
  'common.back': 'Quay lại',
  'common.default': 'Mặc định',
  'common.active': 'Đang dùng',
  'common.optional': '[Tùy chọn]',
  'common.saved': 'Đã lưu',
  'common.reset': 'Đặt lại',
  'common.select': 'Chọn',

  // App top chrome, tabs, status bar & pairing screen
  'app.renameTabTitle': 'Đổi tên tab Terminal',
  'app.renameTabDesc': 'Nhập tên hiển thị mới cho tab này:',
  'app.renameTabPlaceholder': 'Tên tab...',
  'app.saveName': 'Lưu tên',
  'app.stopDaemonTitle': 'Dừng Go ConPTY Daemon?',
  'app.stopDaemonDesc':
    'Dừng Go Daemon sẽ kết thúc TOÀN BỘ các tiến trình terminal đang chạy nền. Bạn có chắc chắn muốn dừng?',
  'app.stopDaemonBtn': 'Dừng Daemon',
  'app.pairFailed': 'Ghép nối thất bại',
  'app.connectTitle': 'Kết nối tới Tako Daemon',
  'app.connectSubtitle':
    'Nhập mã ghép nối 6 số từ máy tính (Mobile Remote), hoặc chạy lệnh bên dưới nếu đang mở trên máy cục bộ.',
  'app.pairCodeLabel': 'Mã ghép nối 6 số',
  'app.deviceNameLabel': 'Tên thiết bị',
  'app.pairingBtn': 'Đang ghép nối...',
  'app.pairAndOpenBtn': 'Ghép nối & Mở Terminal',
  'app.onHostHint': 'Đang ở trên máy tính chạy daemon?',
  'app.mobileMenuTooltip': 'Menu (Workspaces, Lịch sử, Tài khoản, Remote)',
  'app.toggleLeftSidebar': 'Ẩn/Hiện thanh bên Workspaces (Ctrl+Shift+B)',
  'app.newWorkspaceTooltip': 'Tạo Workspace mới (Git Worktree) — Ctrl+Shift+N',
  'app.resizeHandleTooltip': 'Kéo để chỉnh độ rộng (Nhấp đúp để đặt lại)',
  'app.activeWorkspaceTooltip': 'Project: {{project}} · Nhánh: {{branch}}\nNhấp để tạo hoặc chuyển Workspace',
  'app.tabDoubleClickHint': '{{title}} ({{cwd}})\nNhấp đúp để đổi tên tab',
  'app.startCodexNewTab': 'Mở tab Codex CLI mới (Ctrl+Shift+K)',
  'app.newTabMenuTooltip': 'Chọn loại tab mới (Codex / Shell / Tài khoản cụ thể)',
  'app.startCodexCli': 'Khởi chạy Codex CLI',
  'app.blankPowershell': 'Mở PowerShell trống',
  'app.codexWithAccount': 'Codex với Tài khoản',
  'app.commandPaletteTooltip': 'Bảng lệnh & Thao tác nhanh (Ctrl+Shift+P)',
  'app.unsplit': 'Gộp khung ({{count}})',
  'app.splitVertical': 'Chia khung dọc (Ctrl+Shift+\\)',
  'app.splitHorizontal': 'Chia khung ngang (Ctrl+Shift+-)',
  'app.openExternalTerminal': 'Mở thư mục Workspace trong Windows Terminal bên ngoài',
  'app.settingsTooltip': 'Cài đặt (Settings — Ctrl+,)',
  'app.openRightInspector': 'Mở thanh kiểm tra bên phải (Lịch sử, Tài khoản, Usage, Remote)',
  'app.hideRightInspector': 'Ẩn thanh kiểm tra bên phải',
  'app.tabHistory': 'Lịch sử',
  'app.tabAccounts': 'Tài khoản',
  'app.tabUsage': 'Hạn mức',
  'app.tabRemote': 'Từ xa',
  'app.tabWorkspaces': 'Workspaces',
  'app.defaultAccountForProject': 'Tài khoản mặc định cho Project',
  'app.useGlobalDefault': '(Dùng mặc định chung)',
  'app.selectProjectFolderTitle': 'Chọn thư mục Project / Git Repository',
  'app.stopRunningCommandTitle': 'Dừng câu lệnh đang chạy?',
  'app.dontAskAgain': 'Không hỏi lại',
  'app.stopAndClose': 'Dừng và đóng',
  'app.footerUsageTooltip': 'Nhấp để mở bảng Hạn mức (Usage), Rate Limits & Thống kê Token',

  // Workspace Launchpad
  'launchpad.startCodexDesc': 'Chạy AI agent nguyên bản với thư mục CODEX_HOME độc lập.',
  'launchpad.blankShell': 'Shell trống',
  'launchpad.blankShellDesc': 'Mở PowerShell / CMD thực qua Windows ConPTY.',
  'launchpad.newWorkspace': 'Workspace mới',
  'launchpad.newWorkspaceDesc': 'Tách nhánh Git Worktree độc lập để chạy song song.',
  'launchpad.recentSessions': 'Phiên làm việc gần đây',
  'launchpad.turns': '{{count}} lượt',
  'launchpad.resume': 'Tiếp tục',

  // Command Palette
  'palette.placeholder': 'Nhập tên lệnh, project hoặc tài khoản...',
  'palette.empty': 'Không tìm thấy lệnh phù hợp.',
  'palette.groupWorkspace': 'Workspace',
  'palette.groupTerminal': 'Terminal',
  'palette.groupLayout': 'Bố cục',
  'palette.groupNavigation': 'Điều hướng',
  'palette.groupSettings': 'Cài đặt',
  'palette.groupCodexAccount': 'Chạy Codex với tài khoản cụ thể',
  'palette.groupSwitchProject': 'Chuyển Project',
  'palette.groupDaemon': 'Daemon',
  'palette.actNewWorkspace': 'Workspace mới (Tạo Git Worktree mới)',
  'palette.actNewShell': 'Mở Shell mới trong Workspace hiện tại',
  'palette.actStartCodexDefault': 'Chạy Codex CLI (Tài khoản mặc định của Workspace)',
  'palette.actSplitV': 'Chia khung dọc (Side-by-side)',
  'palette.actSplitH': 'Chia khung ngang (Trên / Dưới)',
  'palette.actOpenExternal': 'Mở thư mục hiện tại trong Windows Terminal bên ngoài',
  'palette.actNavHistory': 'Mở Lịch sử phiên Agent & Tìm kiếm FTS5',
  'palette.actNavAccounts': 'Quản lý Tài khoản (Codex / AGY)',
  'palette.actNavUsage': 'Xem Hạn mức (5h / 7d) & Thống kê Token',
  'palette.actOpenSettings': 'Mở trang Cài đặt (Chung, Ngôn ngữ, Terminal, Tài khoản, Phím tắt)',
  'palette.actStopDaemon': 'Dừng Go Daemon (Sẽ kết thúc toàn bộ các terminal đang chạy)',

  // Settings Modal
  'settings.title': 'Cài đặt',
  'settings.subtitle': 'Cấu hình ngôn ngữ, Workspace, Terminal, Tài khoản, Remote & Phím tắt',
  'settings.navGeneral': 'Chung & Workspace',
  'settings.navTerminal': 'Terminal & Giao diện',
  'settings.navAccounts': 'Tài khoản & Providers',
  'settings.navUsage': 'Hạn mức & Thống kê',
  'settings.navRemote': 'Điều khiển từ xa',
  'settings.navShortcuts': 'Phím tắt bàn phím',
  'settings.navDaemon': 'Daemon & Hệ thống',

  'settings.generalTitle': 'Chung & Workspace',
  'settings.generalSubtitle':
    'Tùy chỉnh ngôn ngữ hiển thị, hành vi mặc định khi tạo Git Worktree mới và quản lý các tab terminal.',
  'settings.languageLabel': 'Ngôn ngữ hiển thị (Interface Language)',
  'settings.languageDesc': 'Ngôn ngữ dùng cho toàn bộ giao diện, menu và hộp thoại của Tako',
  'settings.defaultAgentLabel': 'Khởi chạy mặc định khi tạo Workspace mới',
  'settings.defaultAgentDesc': 'Loại terminal được chọn sẵn trong hộp thoại Tạo Workspace mới',
  'settings.agentOptCodex': 'Codex CLI (AI Agent)',
  'settings.agentOptShell': 'Blank Shell (PowerShell)',
  'settings.agentOptNone': 'Chỉ tạo Worktree (Mở Launchpad)',
  'settings.defaultShellLabel': 'Shell mặc định trên Windows',
  'settings.defaultShellDesc': 'Shell được sử dụng khi mở Blank Terminal hoặc chạy lệnh trên ConPTY',
  'settings.projectDefaultAccLabel': 'Tài khoản Codex mặc định cho Project "{{project}}"',
  'settings.projectDefaultAccDesc':
    'Tự động gắn CODEX_HOME này cho mọi Worktree và tab Codex mở trong dự án hiện tại',
  'settings.confirmCloseLabel': 'Hỏi xác nhận trước khi đóng tab đang chạy',
  'settings.confirmCloseDesc': 'Hiển thị hộp thoại xác nhận "Dừng câu lệnh đang chạy?" trước khi đóng tab',
  'settings.autoRestoreLabel': 'Tự động khôi phục các terminal đang chạy khi mở ứng dụng',
  'settings.autoRestoreDesc':
    'Tự động gắn lại các tiến trình ConPTY đang hoạt động trên Go daemon vào đúng từng Workspace',

  'settings.terminalTitle': 'Terminal & Giao diện',
  'settings.terminalSubtitle':
    'Tùy chỉnh cỡ chữ, phông chữ, kiểu con trỏ và bộ đệm cuộn (áp dụng tức thì cho các terminal đang mở).',
  'settings.fontSizeLabel': 'Cỡ chữ Terminal (Font Size)',
  'settings.fontSizeDesc': 'Từ 8px đến 28px (hỗ trợ bước nhảy 0.5px)',
  'settings.fontFamilyLabel': 'Phông chữ (Font Family)',
  'settings.fontFamilyDesc': 'Phông chữ monospace hiển thị trên bề mặt xterm.js WebGL',
  'settings.cursorStyleLabel': 'Kiểu con trỏ (Cursor Style)',
  'settings.cursorStyleDesc': 'Hình dáng con trỏ hiển thị trong terminal',
  'settings.cursorBlinkLabel': 'Nhấp nháy con trỏ (Cursor Blink)',
  'settings.cursorBlinkDesc': 'Bật hiệu ứng nhấp nháy cho con trỏ terminal',
  'settings.scrollbackLabel': 'Bộ đệm lịch sử cuộn (Scrollback Buffer)',
  'settings.scrollbackDesc': 'Số dòng tối đa được lưu giữ trên mỗi tab terminal Desktop',
  'settings.linesCount': '{{count}} dòng',
  'settings.linesDefault': '{{count}} dòng (Mặc định)',

  'settings.accountsTitle': 'Tài khoản & AI Providers',
  'settings.accountsSubtitle':
    'Quản lý nhiều tài khoản OpenAI Codex CLI (cách ly qua CODEX_HOME riêng) và kiểm tra Google Antigravity CLI.',
  'settings.usageTitle': 'Hạn mức gói cước & Thống kê Token',
  'settings.usageSubtitle':
    'Theo dõi hạn mức 5 giờ / hàng tuần của các tài khoản Codex, các nhóm quota của Antigravity (AGY) và thống kê chi tiết Token / giá trị API quy đổi.',
  'settings.remoteTitle': 'Điều khiển trên di động & Ghép nối thiết bị',
  'settings.remoteSubtitle':
    'Tạo mã ghép nối 6 số dùng một lần để truy cập các terminal từ điện thoại qua mạng LAN hoặc Tailscale.',
  'settings.shortcutsTitle': 'Phím tắt bàn phím',
  'settings.shortcutsSubtitle':
    'Toàn bộ phím tắt sử dụng tổ hợp Ctrl+Shift hoặc Alt để không xung đột với phím tắt bên trong TUI / Shell.',
  'settings.daemonTitle': 'Go ConPTY Daemon & Thông tin hệ thống',
  'settings.daemonSubtitle':
    'Trạng thái tiến trình chạy nền quản lý Windows ConPTY, Job Objects và bộ lập chỉ mục lịch sử SQLite FTS5.',
  'settings.daemonStatus': 'Trạng thái Daemon',
  'settings.activeProcesses': 'Tiến trình ConPTY đang chạy',
  'settings.processCount': '{{count}} tiến trình',
  'settings.uptime': 'Thời gian hoạt động (Uptime)',
  'settings.detectedProviders': 'AI Providers đã phát hiện',
  'settings.notInstalled': 'Chưa cài đặt',
  'settings.shutdownDaemonTitle': 'Dừng Go Daemon (Shutdown Daemon)',
  'settings.shutdownDaemonDesc':
    'Kết thúc toàn bộ các tiến trình ConPTY / Job Object đang chạy nền và tắt máy chủ daemon.',

  // Shortcuts descriptions
  'shortcut.commandPalette': 'Mở Bảng lệnh (Command Palette) & tìm kiếm nhanh',
  'shortcut.newWorkspace': 'Tạo Workspace mới (Git Worktree Composer)',
  'shortcut.newCodexTab': 'Mở tab Codex CLI mới trong Workspace hiện tại',
  'shortcut.newShellTab': 'Mở tab Blank Shell mới trong Workspace hiện tại',
  'shortcut.closeTab': 'Đóng tab terminal đang chọn',
  'shortcut.splitVertical': 'Chia khung Split Pane dọc (Side-by-side)',
  'shortcut.splitHorizontal': 'Chia khung Split Pane ngang (Trên / Dưới)',
  'shortcut.toggleSidebar': 'Ẩn / Hiện thanh bên trái (Workspaces & Projects)',
  'shortcut.openHistory': 'Mở thanh bên phải (Lịch sử phiên Agent)',
  'shortcut.openSettings': 'Mở hộp thoại Cài đặt (Settings)',
  'shortcut.switchTabNum': 'Chuyển nhanh tới tab số 1..9 trong Workspace hiện tại',
  'shortcut.quickCreateWorktree': 'Tạo nhanh 1-click Git Worktree + chạy ngay Codex CLI',

  // Accounts Panel
  'accounts.renamePromptTitle': 'Đổi tên tài khoản Codex',
  'accounts.renamePromptDesc': 'Nhập tên hiển thị mới cho "{{name}}":',
  'accounts.removeConfirmTitle': 'Gỡ tài khoản "{{name}}"?',
  'accounts.removeConfirmDesc':
    'Tài khoản sẽ được gỡ khỏi danh sách Tako. Thư mục CODEX_HOME gốc và dữ liệu phiên trên ổ đĩa KHÔNG bị xóa.',
  'accounts.removeConfirmBtn': 'Gỡ tài khoản',
  'accounts.codexDesc':
    'Mỗi tài khoản giữ một thư mục CODEX_HOME độc lập trên máy này. Nhấp vào một tài khoản để đặt làm mặc định.',
  'accounts.accountsCount': 'Tài khoản ({{count}})',
  'accounts.importFromHome': 'Nhập từ thư mục có sẵn…',
  'accounts.addAccount': 'Thêm tài khoản',
  'accounts.activeDefaultTooltip': 'Đang là tài khoản Codex mặc định',
  'accounts.clickToSetDefaultTooltip': 'Nhấp để đặt làm tài khoản Codex mặc định',
  'accounts.sourceImported': 'Hệ thống / Đã nhập',
  'accounts.sourceManaged': 'Tako quản lý',
  'accounts.left': 'còn lại',
  'accounts.used': 'đã dùng',
  'accounts.renameTooltip': 'Đổi tên hiển thị',
  'accounts.recheckTooltip': 'Kiểm tra lại trạng thái đăng nhập',
  'accounts.removeTooltip': 'Gỡ tài khoản khỏi Tako',
  'accounts.agyDesc':
    'Dùng chung tài khoản Google đã đăng nhập trong agy CLI trên máy. Hỗ trợ tự động đồng bộ lịch sử và tiếp tục hội thoại.',
  'accounts.installed': 'Đã cài đặt',
  'accounts.notFound': 'Không tìm thấy',
  'accounts.launchAgy': 'Mở agy',
  'accounts.pickCodexHomeTitle': 'Chọn thư mục CODEX_HOME',
  'accounts.addNewAccountTab': 'Thêm tài khoản mới',
  'accounts.addAccountDesc':
    'Tạo một thư mục CODEX_HOME độc lập mới và mở phiên đăng nhập trực tiếp trong Terminal của Tako.',
  'accounts.accountLabel': 'Nhãn tài khoản',
  'accounts.signInMethod': 'Phương thức đăng nhập',
  'accounts.browserOAuth': 'Trình duyệt (Browser OAuth)',
  'accounts.deviceCode': 'Mã thiết bị (--device-auth)',
  'accounts.startingSignIn': 'Đang mở đăng nhập…',
  'accounts.signInAndAdd': 'Đăng nhập & Thêm',
  'accounts.importAccountDesc':
    'Liên kết một thư mục CODEX_HOME có sẵn trên máy. Phiên đăng nhập và lịch sử gốc được giữ nguyên.',
  'accounts.codexHomeDirLabel': 'Thư mục CODEX_HOME',
  'accounts.codexHomeDirHint':
    'Chọn thư mục chứa auth.json hoặc sessions của Codex, không phải từng file lẻ.',
  'accounts.displayNameLabel': 'Tên hiển thị',
  'accounts.displayNamePlaceholder': 'Tự động lấy theo tên thư mục hoặc email nếu bỏ trống',
  'accounts.importing': 'Đang nhập…',
  'accounts.importAccountBtn': 'Nhập tài khoản',

  // Create Worktree Modal (New Workspace)
  'worktree.modalTitle': 'Tạo Workspace mới',
  'worktree.modalSubtitle': 'Mỗi Workspace là một Git Worktree độc lập với cụm tab terminal riêng',
  'worktree.projectLabel': 'Project',
  'worktree.createFromLabel': 'Tạo từ nhánh (Base ref)',
  'worktree.branchNameLabel': 'Tên Workspace / Nhánh',
  'worktree.randomizeTooltip': 'Đổi tên gợi ý ngẫu nhiên',
  'worktree.suggestedPrefix': 'Gợi ý:',
  'worktree.existingWorktreeBadge': 'Đã có Worktree — Chuyển thẳng tới Workspace này',
  'worktree.existingBranchBadge': 'Mở nhánh có sẵn ({{branch}})',
  'worktree.newBranchBadge': 'Tạo nhánh mới -b {{branch}}',
  'worktree.agentLabel': 'Khởi chạy Agent',
  'worktree.launchCodexSub': 'Chạy AI agent ngay',
  'worktree.launchShellTitle': 'Blank Terminal',
  'worktree.launchShellSub': 'Mở PowerShell mới',
  'worktree.launchNoneTitle': 'Chỉ tạo Worktree',
  'worktree.launchNoneSub': 'Mở Launchpad trống',
  'worktree.codexAccountLabel': 'Tài khoản Codex (CODEX_HOME):',
  'worktree.projectOrGlobalDefault': '(Mặc định của Project / Chung)',
  'worktree.pressEnterHint': 'Nhấn Enter để tạo ngay',
  'worktree.creatingBtn': 'Đang tạo...',
  'worktree.openExistingBtn': 'Mở "{{branch}}"',
  'worktree.createNewBtn': 'Tạo "{{branch}}"',
  'worktree.createFailed': 'Không thể tạo Workspace (Worktree)',

  // Folder Picker Modal
  'folderPicker.defaultTitle': 'Chọn thư mục',
  'folderPicker.upTooltip': 'Lên thư mục cha',
  'folderPicker.pathPlaceholder': 'Nhập đường dẫn thư mục...',
  'folderPicker.goBtn': 'Đi tới',
  'folderPicker.filterPlaceholder': 'Lọc nhanh thư mục con...',
  'folderPicker.loading': 'Đang đọc danh sách thư mục…',
  'folderPicker.empty': 'Không có thư mục con nào',
  'folderPicker.validCodexHomeHint':
    'Đây là thư mục CODEX_HOME hợp lệ — bấm "Chọn thư mục này" ở dưới',
  'folderPicker.currentLabel': 'Đang mở:',
  'folderPicker.hasAuthSessions': 'Có auth.json / sessions',
  'folderPicker.selectThisFolder': 'Chọn thư mục này',

  // History Panel
  'history.sessionLogTitle': 'Nhật ký phiên (Session Log)',
  'history.entriesCount': '({{count}} mục)',
  'history.readingJsonl': 'Đang đọc file nhật ký JSONL gốc...',
  'history.panelTitle': 'Lịch sử phiên Agent',
  'history.panelSubtitle': 'Lịch sử đã lập chỉ mục',
  'history.refreshTooltip': 'Quét & làm mới lịch sử',
  'history.scopeWorkspace': 'Workspace',
  'history.scopeProject': 'Project',
  'history.scopeAll': 'Tất cả',
  'history.searchPlaceholder': 'Tìm kiếm phiên làm việc...',
  'history.loading': 'Đang tải lịch sử...',
  'history.empty': 'Chưa có phiên làm việc nào trong phạm vi này.',
  'history.mismatchTooltip': 'Tài khoản chạy lần cuối khác với tài khoản mặc định của Project',
  'history.logBtn': 'Nhật ký',
  'history.resumeBtn': 'Tiếp tục',
  'history.allAccounts': 'Tất cả tài khoản',
  'history.toggleAccountFilter': 'Lọc theo tài khoản',
  'history.filterProviderAll': 'Nhà cung cấp: Tất cả (nhấn để đổi)',
  'history.filterProviderCodex': 'Nhà cung cấp: Codex (nhấn để đổi)',
  'history.filterProviderAgy': 'Nhà cung cấp: Antigravity (nhấn để đổi)',
  'history.hostScopeTooltip': 'Máy chủ: Local Windows',
  'history.filterViewTooltip': 'Lọc & tùy chọn hiển thị',
  'history.providerSection': 'Agents',
  'history.hideEmptySessions': 'Ẩn phiên trống',
  'history.resetFilters': 'Đặt lại chế độ xem',
  'history.selectAll': 'Chọn tất cả',
  'history.clearAll': 'Bỏ chọn',
  'history.groupSection': 'Gom nhóm',
  'history.groupFolder': 'Thư mục',
  'history.groupAgent': 'Agent',
  'history.groupNone': 'Không gom nhóm',
  'history.limitLabel': 'Hiển thị',
  'history.sortNewest': 'Mới nhất',
  'history.sortLastUpdated': 'Cập nhật gần nhất',
  'history.sortOldest': 'Cũ nhất',
  'history.sortMessages': 'Nhiều tin nhất',
  'history.resultCountOne': '1 kết quả',
  'history.resultCount': '{{count}} kết quả',
  'history.sessionCountOne': '1 phiên',
  'history.sessionCount': '{{count}} phiên',
  'history.viewLog': 'Xem nhật ký',
  'history.showDetails': 'Hiện chi tiết',
  'history.hideDetails': 'Ẩn chi tiết',
  'history.previewAgentPrefix': 'Agent:',
  'history.previewUserPrefix': 'Bạn:',
  'history.shownOfLoaded': '{{shown}} / {{count}} phiên',
  'history.ungroupedProject': 'Workspace khác',
  'history.ungroupedFolder': 'Thư mục khác',
  'history.copySessionId': 'Sao chép Session ID',
  'history.refreshingHistory': 'Đang làm mới lịch sử...',
  'history.historyRefreshed': 'Đã làm mới lịch sử',
  'history.justNow': 'Vừa xong',
  'history.indexedSessionsSummary': 'Đã lập chỉ mục {{count}} phiên trên Local Windows',

  // Resume Account Modal
  'resume.modalTitle': 'Tiếp tục phiên — Chọn tài khoản',
  'resume.checkingCompatibility': 'Đang kiểm tra độ tương thích của tài khoản...',
  'resume.mismatchTitle': 'Lưu ý lệch tài khoản:',
  'resume.mismatchBody':
    'Phiên này lần cuối chạy trên một tài khoản khác với tài khoản mặc định của Project. Hãy chọn đúng tài khoản có nhãn "Dùng lần cuối" để Native Resume nguyên bản.',
  'resume.selectAccountLabel': 'Chọn tài khoản để tiếp tục phiên:',
  'resume.lastUsedBadge': 'Dùng lần cuối',
  'resume.projectDefaultBadge': 'Mặc định Project',
  'resume.reloginRequiredBadge': 'Cần đăng nhập lại',
  'resume.differentHomeBadge': 'Khác CODEX_HOME',
  'resume.cwdLabel': 'Thư mục làm việc (Working Directory)',
  'resume.openingTerminal': 'Đang mở terminal...',
  'resume.resumeWithBtn': 'Tiếp tục với {{name}}',
  'resume.handoffToBtn': 'Chuyển ngữ cảnh (Handoff) sang {{name}}',
  'resume.unavailableBtn': 'Không khả dụng',
  'resume.actionFailed': 'Không thể mở lại phiên làm việc',

  // Remote Panel
  'remote.revokeConfirmTitle': 'Thu hồi thiết bị "{{name}}"?',
  'remote.revokeConfirmDesc':
    'Thiết bị này sẽ bị đăng xuất và ngắt quyền điều khiển terminal ngay lập tức.',
  'remote.revokeConfirmBtn': 'Thu hồi quyền',
  'remote.title': 'Ghép nối điều khiển từ xa trên di động',
  'remote.subtitle':
    'Điện thoại đóng vai trò remote client kết nối vào Go daemon trên máy tính này. Không lưu thông tin xác thực AI provider trên điện thoại.',
  'remote.generateCodeBtn': 'Tạo mã ghép nối 6 số (Hiệu lực 2 phút)',
  'remote.enterCodeOnPhone': 'Nhập mã này trên điện thoại của bạn',
  'remote.oneTimeHint': 'Dùng 1 lần · Hết hạn sau 2 phút',
  'remote.tailscaleTitle': 'Khuyến nghị: Tailscale HTTPS',
  'remote.tailscaleDesc':
    'Sử dụng tailscale serve để có kết nối HTTPS bảo mật (hỗ trợ cài PWA & Clipboard API trên iOS/Android) mà không cần mở cổng router:',
  'remote.copyCmdTooltip': 'Sao chép lệnh',
  'remote.pairedDevicesTitle': 'Thiết bị đã ghép nối',
  'remote.noDevices': 'Chưa có thiết bị di động nào được ghép nối.',
  'remote.revokedBadge': 'Đã thu hồi',
  'remote.permissionsLabel': 'Quyền hạn:',

  // Usage Panel
  'usage.resetsIn': 'Đặt lại sau {{time}}',
  'usage.quotaUnavailable': 'Không lấy được thông tin hạn mức',
  'usage.limit5h': 'Hạn mức 5 giờ (5h)',
  'usage.limit7d': 'Hạn mức tuần (7d)',
  'usage.limit30d': 'Hạn mức tháng (30d)',
  'usage.rateLimitsTab': 'Hạn mức (Rate Limits)',
  'usage.tokensCostTab': 'Token & Chi phí',
  'usage.toggleModeTooltip': 'Chuyển đổi giữa % Còn lại (Left) và % Đã dùng (Used)',
  'usage.leftPct': '% Còn lại',
  'usage.usedPct': '% Đã dùng',
  'usage.refreshTooltip': 'Làm mới dữ liệu hạn mức ngay',
  'usage.loading': 'Đang kiểm tra hạn mức tài khoản & thống kê token…',
  'usage.codexPlanLimits': 'Hạn mức gói Codex ({{count}})',
  'usage.updatedAt': 'Cập nhật lúc {{time}}',
  'usage.noCodexAccounts': 'Chưa có tài khoản Codex nào được kết nối.',
  'usage.agyQuotaPools': 'Nhóm hạn mức Antigravity (AGY)',
  'usage.totalUsageRange': 'Tổng tiêu thụ ({{range}})',
  'usage.detailsLink': 'Chi tiết →',
  'usage.totalTokensCard': 'Tổng số Token',
  'usage.estApiValueCard': 'Giá trị API ước tính',
  'usage.estApiValueSub': 'Chi phí quy đổi tương đương theo bảng giá API',
  'usage.cacheHitRateCard': 'Tỉ lệ trúng Cache',
  'usage.activityCard': 'Hoạt động',
  'usage.dailyChartTitle': 'Biểu đồ Token theo ngày',
  'usage.activeDaysCount': '{{count}} ngày có hoạt động',
  'usage.byModelTitle': 'Theo Model',
  'usage.byProjectTitle': 'Theo Project',
  'usage.recentSessionsTitle': 'Phiên làm việc gần đây',

  // Terminal View
  'terminal.viewOnly': 'Chỉ xem ({{cols}}×{{rows}})',
  'terminal.takeControl': 'Lấy quyền điều khiển',
  'terminal.fit': 'Khớp khung',
  'terminal.reconnecting': 'Đang kết nối lại terminal...',
  'terminal.scrollToBottomTooltip': 'Cuộn xuống cuối terminal',
  'terminal.paste': 'Dán',
  'terminal.liveInput': 'Nhập trực tiếp',
  'terminal.tapToType': 'Chạm để mở bàn phím',

  // Add Project Modal & Menu
  'addProject.menuHeader': 'Thêm project',
  'addProject.projectHostHeader': 'Máy chủ Project',
  'addProject.thisComputer': 'Máy tính này',
  'addProject.addRemoteHost': 'Thêm máy chủ từ xa…',
  'addProject.addSshHost': 'Thêm máy chủ SSH',
  'addProject.addSshHostDesc': 'Kết nối tới máy tính khác qua giao thức SSH.',
  'addProject.addRemoteServer': 'Thêm máy chủ từ xa',
  'addProject.addRemoteServerDesc': 'Ghép nối với Tako đang chạy trên máy tính khác.',
  'addProject.addWslDistro': 'Thêm bản phân phối WSL',
  'addProject.addWslDistroDesc': 'Chạy các workspace bên trong WSL 2.',
  'addProject.browseFolderMenu': 'Chọn thư mục…',
  'addProject.cloneFromUrlMenu': 'Clone từ URL…',
  'addProject.createNewProjectMenu': 'Tạo project mới…',

  'addProject.startTitle': 'Thêm một project',
  'addProject.startSubtitle': 'Chọn một kho mã nguồn trên máy, clone từ URL hoặc khởi tạo project mới.',
  'addProject.browseCardTitle': 'Chọn thư mục',
  'addProject.browseCardDesc': 'Project trên máy, kho Git hoặc thư mục chứa nhiều repo con',
  'addProject.otherWays': 'Các cách thêm khác',
  'addProject.cloneCardTitle': 'Clone từ URL',
  'addProject.cloneCardDesc': 'Clone một kho Git từ xa về máy',
  'addProject.createCardTitle': 'Tạo project mới',
  'addProject.createCardDesc': 'Bắt đầu từ một thư mục trống mới',

  'addProject.cloneTitle': 'Clone từ URL',
  'addProject.cloneSubtitle': 'Nhập đường dẫn Git URL và chọn thư mục cha để lưu.',
  'addProject.gitUrlLabel': 'Git URL',
  'addProject.parentFolderLabel': 'Thư mục cha',
  'addProject.chooseFolderTooltip': 'Chọn thư mục',
  'addProject.folderNameLabel': 'Tên thư mục',
  'addProject.folderTakenByRepo':
    '"{{name}}" trong thư mục này đã là một kho Git khác, vui lòng đặt tên thư mục riêng cho bản clone này.',
  'addProject.folderNotEmpty':
    '"{{name}}" đã tồn tại trong thư mục này, vui lòng đặt tên thư mục riêng cho bản clone này.',
  'addProject.cloningBtn': 'Đang clone...',
  'addProject.cloneBtn': 'Clone',

  'addProject.createTitle': 'Tạo project mới',
  'addProject.createSubtitle': 'Đặt tên cho project và Tako sẽ khởi tạo kho Git sẵn sàng để làm việc.',
  'addProject.nameLabel': 'Tên project',
  'addProject.gitRepoIn': 'Kho Git tại {{parent}}',
  'addProject.gitRequiredError': 'Cần cài đặt Git để tạo project mới.',
  'addProject.locationLabel': 'Vị trí lưu',
  'addProject.chooseParentFolder': 'Chọn thư mục cha...',
  'addProject.creatingBtn': 'Đang tạo…',
  'addProject.createProjectBtn': 'Tạo project',

  'addProject.nestedTitle': 'Nhập các kho Git từ thư mục',
  'addProject.nestedSubtitleOne': 'Tìm thấy {{count}} kho Git trong {{path}}.',
  'addProject.nestedSubtitleMany': 'Tìm thấy {{count}} kho Git trong {{path}}.',
  'addProject.selectAll': 'Chọn tất cả',
  'addProject.deselectAll': 'Bỏ chọn tất cả',
  'addProject.selectedOfTotal': 'Đã chọn {{selected}} / {{total}}',
  'addProject.groupReposQuestion': 'Nhóm các kho Git này lại?',
  'addProject.groupReposDesc':
    'Chọn tùy chọn này nếu các project thuộc cùng một hệ thống (monorepo hoặc cụm repo liên quan). Tako sẽ gom nhóm chúng trên thanh bên.',
  'addProject.groupNameLabel': 'Tên nhóm',
  'addProject.noReposSelectedHint':
    'Chưa chọn kho Git nào. Bạn có thể mở trực tiếp thư mục cha để dùng terminal và AI agent mà không cần tính năng Git.',
  'addProject.openAsFolderBtn': 'Mở như Thư mục',
  'addProject.importSeparatelyBtn': 'Nhập riêng từng project',
  'addProject.importAsGroupBtn': 'Có, nhập thành nhóm',

  'addProject.nonGitTitle': 'Mở như Thư mục',
  'addProject.nonGitDesc':
    'Thư mục này không phải là kho Git. Bạn vẫn sử dụng được đầy đủ Terminal và các AI agent, nhưng các tính năng Git Worktree sẽ không khả dụng.',
  'addProject.checkedLocally': 'Đường dẫn đã được kiểm tra trên máy cục bộ.',

  // Workspace Tree Panel (Left Sidebar)
  'sidebar.searchPlaceholder': 'Tìm kiếm',
  'sidebar.projectsHeader': 'Projects',
  'sidebar.activityHeader': 'Hoạt động',
  'sidebar.expandProjects': 'Mở rộng danh sách Projects',
  'sidebar.collapseProjects': 'Thu gọn danh sách Projects',
  'sidebar.turnOffActivityView': 'Tắt chế độ xem hoạt động',
  'sidebar.viewActivity': 'Xem hoạt động ({{count}})',
  'sidebar.workspaceOptions': 'Tùy chọn hiển thị Workspace',
  'sidebar.workspaceOptionsActive': 'Tùy chọn hiển thị Workspace (Đang bật {{count}})',
  'sidebar.projectOrder': 'Thứ tự Project',
  'sidebar.orderDefault': 'Mặc định',
  'sidebar.agentRowsOnCards': 'Dòng Agent trên mỗi thẻ',
  'sidebar.modeCompact': 'Gọn',
  'sidebar.modeExpanded': 'Mở rộng',
  'sidebar.modeHidden': 'Ẩn',
  'sidebar.showAgentModelChip': 'Hiện nhãn model của Agent',
  'sidebar.hideSleepingWorkspaces': 'Ẩn các Workspace đang ngủ (Sleeping)',
  'sidebar.showHiddenProjects': 'Hiện các Project đã ẩn',
  'sidebar.newWorkspaceBtnTooltip': 'Tạo Workspace mới (^⇧N)',
  'sidebar.activeRecentAgents': 'Agent đang chạy & gần đây ({{count}})',
  'sidebar.markAllRead': 'Đánh dấu đã đọc tất cả',
  'sidebar.dropCheckingTitle': 'Đang kiểm tra thư mục',
  'sidebar.dropCheckingDesc': 'Đang chuẩn bị luồng thêm project',
  'sidebar.dropReadyTitle': 'Thả thư mục để thêm project',
  'sidebar.dropReadyDesc': 'Thư mục trên máy và kho Git',
  'sidebar.dropOneAtATimeTitle': 'Chỉ thả từng thư mục một',
  'sidebar.dropOneAtATimeDesc': 'Vui lòng kéo thả từng thư mục một vào thanh bên.',
  'sidebar.dropFolderOnlyTitle': 'Hãy thả một thư mục để thêm làm project',
  'sidebar.dropFolderOnlyDesc': 'Chỉ hỗ trợ kéo thả thư mục (Folder / Git repository) vào thanh bên.',
  'sidebar.hidingDiscoveredWorktreesOne': 'Đang ẩn {{count}} worktree phát hiện bên ngoài',
  'sidebar.hidingDiscoveredWorktreesMany': 'Đang ẩn {{count}} worktree phát hiện bên ngoài',
  'sidebar.showMore': 'Hiện thêm {{count}}',
  'sidebar.showFewer': 'Thu gọn bớt',
  'sidebar.changeFromProjectMenu': 'Bạn có thể thay đổi lại bất cứ lúc nào từ menu của project.',
  'sidebar.keepHidden': 'Giữ ẩn',
  'sidebar.showWorktree': 'Hiện worktree',
  'sidebar.removeProjectConfirmTitle': 'Gỡ "{{name}}" khỏi Tako?',
  'sidebar.removeProjectConfirmDesc':
    'Dự án sẽ được gỡ khỏi danh sách Tako.\nMã nguồn và các file trên ổ đĩa tại {{path}} hoàn toàn KHÔNG bị xóa.',
  'sidebar.removeProjectConfirmBtn': 'Gỡ Project',
  'sidebar.deleteWorktreeConfirmTitle': 'Xóa Worktree "{{name}}"?',
  'sidebar.deleteWorktreeRunningDesc':
    'Workspace "{{name}}" đang có {{count}} terminal đang chạy. Bạn có chắc muốn xóa worktree này và kết thúc các terminal bên trong?',
  'sidebar.deleteWorktreeDesc': 'Xóa Git Worktree nhánh "{{name}}" tại:\n{{path}}',
  'sidebar.deleteWorktreeBtn': 'Xóa Worktree',
  'sidebar.dirtyWorktreeTitle': 'Worktree có thay đổi chưa commit',
  'sidebar.dirtyWorktreeDesc':
    'Worktree này đang có file đã sửa hoặc chưa commit. Bạn có chắc chắn muốn Force Delete không?',
  'sidebar.editWorkspaceDetailsTitle': 'Sửa thông tin Workspace',
  'sidebar.displayNameLabel': 'Tên hiển thị',
  'sidebar.noteCommentLabel': 'Ghi chú / Bình luận',
  'sidebar.noteCommentPlaceholder': 'Ghi chú ngắn cho workspace này...',
  'sidebar.newWorkspaceTooltip': 'Tạo Workspace mới trong dự án này (Shift+Click để tạo nhanh 1-click kèm Codex)',
  'sidebar.projectGroupTitle': 'Nhóm dự án',
  'sidebar.projectGroupDesc': 'Nhập tên nhóm cho dự án "{{name}}" (bỏ trống để gỡ khỏi nhóm):',
  'sidebar.projectGroupDescShort': 'Đặt tên nhóm cho dự án "{{name}}":',
  'sidebar.projectGroupPlaceholder': 'Ví dụ: Core, Client, Experiments...',
  'sidebar.saveGroup': 'Lưu nhóm',
  'sidebar.newWorkspaceShort': 'Workspace mới (Ctrl+Shift+N)',
  'sidebar.hiddenProjectsSection': 'Dự án đã ẩn ({{count}})',
  'sidebar.showProjectBtn': 'Hiện lại',
  'sidebar.scrollToActive': 'Cuộn tới workspace đang mở',
  'app.renameTabTooltip': '{{title}} ({{cwd}})\nNhấn đúp để đổi tên tab',
  'app.resizeSidebarTooltip': 'Kéo để chỉnh độ rộng (Nhấn đúp để đặt lại)',
  'app.openUsageTooltip': 'Nhấn để mở bảng Usage, Rate Limits & Token Analytics',

  // Tab Launcher Menu (Tako-style "+" Popover)
  'launcher.searchPlaceholder': 'Tìm tab đang mở, lịch sử, file, URL, agent...',
  'launcher.newPowerShell': 'Terminal: PowerShell',
  'launcher.newCmd': 'Terminal: CMD Prompt',
  'launcher.newGitBash': 'Terminal: Git Bash',
  'launcher.openHistory': 'Lịch sử phiên Agent',
  'launcher.openAccounts': 'Tài khoản',
  'launcher.openRemote': 'Điều khiển từ xa',
  'launcher.openTabsSection': 'Tab đang mở',
  'launcher.recentHistorySection': 'Lịch sử gần đây',
  'launcher.configureAgentTooltip': 'Cấu hình model, mức suy luận & prompt cho {{agent}}',
  'launcher.agentSettings': 'Cài đặt Agent...',
  'launcher.searchCodexModels': 'Tìm kiếm model Codex...',
  'launcher.searchAntigravityModels': 'Tìm kiếm model Antigravity...',
  'launcher.refreshModels': 'Làm mới danh sách model',
  'launcher.noMatchingModels': 'Không tìm thấy model phù hợp.',
  'launcher.accountLabel': 'Tài khoản',
  'launcher.effortDefault': 'Mặc định',
  'launcher.effortLow': 'Thấp',
  'launcher.effortMed': 'Vừa',
  'launcher.effortHigh': 'Cao',
  'launcher.effortXHigh': 'Rất cao',
  'launcher.promptPlaceholder': 'Thêm prompt (tùy chọn): / chọn skill, @ chọn file',
  'launcher.launchSplit': 'Mở chia đôi',
  'launcher.launchTerminal': 'Mở terminal',
  'launcher.customizeMenuTooltip': 'Tùy chỉnh menu +',
  'launcher.inPlusMenu': 'Trong menu +',
  'launcher.resetPlusMenu': 'Khôi phục mặc định',
  'launcher.openAllSettings': 'Mở tất cả cài đặt...',
  'launcher.itemPowerShell': 'Terminal mới: PowerShell',
  'launcher.itemCmd': 'Terminal mới: CMD Prompt',
  'launcher.itemGitBash': 'Terminal mới: Git Bash',
  'launcher.itemHistory': 'Lịch sử phiên Agent',
  'launcher.itemAccounts': 'Tài khoản',
  'launcher.itemRemote': 'Điều khiển từ xa',
  'launcher.pinnedDefault': 'Terminal mặc định không thể ẩn',
  'launcher.hideItem': 'Ẩn khỏi menu +',
  'launcher.showItem': 'Hiện lại trong menu +',
  'launcher.hiddenSection': 'Đã ẩn',
  'launcher.hiddenHint': 'Các mục bị ẩn sẽ không xuất hiện trên thanh icon mở nhanh',
  'launcher.dragToHide': 'Kéo mục vào đây để ẩn',
  'launcher.addShortcut': 'Thêm phím tắt',
  'launcher.pressKeys': 'Nhấn tổ hợp phím...',

  // Right Inspector Sidebar (Explorer, Agents, Source Control, Checks)
  'inspector.tabExplorer': 'Tệp tin',
  'inspector.tabAgents': 'Phiên Agent',
  'inspector.tabSourceControl': 'Quản lý mã nguồn (Git)',
  'inspector.tabChecks': 'Kiểm tra & Cổng chạy',
  'inspector.explorerTitle': 'Trình duyệt tệp',
  'inspector.noWorkspace': 'Chưa chọn workspace',
  'inspector.filterFilesPlaceholder': 'Lọc tệp tin...',
  'inspector.selectWorkspaceHint': 'Chọn một dự án hoặc workspace để duyệt tệp tin.',
  'inspector.loadingFiles': 'Đang tải danh sách tệp...',
  'inspector.loadingFile': 'Đang đọc tệp...',
  'inspector.binaryFile': 'Không thể xem trước tệp nhị phân.',
  'inspector.copyPath': 'Sao chép đường dẫn',
  'inspector.truncated': 'đã cắt gọn',
  'inspector.sourceControlTitle': 'Quản lý mã nguồn',
  'inspector.notGitRepo': 'Không phải kho Git',
  'inspector.notGitRepoDesc': 'Thư mục này chưa được khởi tạo kho Git.',
  'inspector.selectWorkspaceGitHint': 'Chọn một Git workspace để xem các thay đổi.',
  'inspector.gitPull': 'Kéo thay đổi (Pull)',
  'inspector.gitPush': 'Đẩy lên remote (Push)',
  'inspector.pullSuccess': 'Đã pull thay đổi mới nhất.',
  'inspector.pushSuccess': 'Đã push lên remote thành công.',
  'inspector.commitPlaceholder': 'Nội dung commit (Ctrl+Enter để commit các tệp đã stage)',
  'inspector.committing': 'Đang commit...',
  'inspector.commitBtn': 'Commit',
  'inspector.commitSuccess': 'Đã commit thay đổi thành công.',
  'inspector.workingTreeClean': 'Không có thay đổi chưa commit.',
  'inspector.stagedChanges': 'Đã Stage',
  'inspector.changes': 'Thay đổi',
  'inspector.stageAll': 'Stage tất cả',
  'inspector.unstageAll': 'Bỏ stage tất cả',
  'inspector.stage': 'Stage',
  'inspector.unstage': 'Bỏ stage',
  'inspector.discardBtn': 'Hoàn tác',
  'inspector.discardTitle': 'Hoàn tác thay đổi?',
  'inspector.discardUntrackedDesc': 'Xóa tệp chưa theo dõi "{{path}}"? Hành động này không thể khôi phục.',
  'inspector.discardTrackedDesc': 'Bỏ các thay đổi chưa stage trong tệp "{{path}}"?',
  'inspector.stagedBadge': 'Đã Stage',
  'inspector.untrackedBadge': 'Chưa theo dõi',
  'inspector.workingTreeBadge': 'Thư mục làm việc',
  'inspector.loadingDiff': 'Đang tải diff...',
  'inspector.emptyDiff': 'Không có nội dung thay đổi.',
  'inspector.checksTitle': 'Kiểm tra & Hoạt động',
  'inspector.checksSubtitle': 'Trạng thái workspace, commit & cổng cục bộ',
  'inspector.activeTerminals': 'Terminal đang chạy',
  'inspector.noActiveTerminals': 'Không có terminal nào đang chạy trong workspace này.',
  'inspector.recentCommits': 'Commit gần đây',
  'inspector.localPorts': 'Cổng đang lắng nghe',
  'inspector.noPorts': 'Không phát hiện cổng dev cục bộ nào.',
  'inspector.collapseAll': 'Thu gọn tất cả',
  'inspector.refreshExplorer': 'Làm mới trình duyệt tệp',
  'inspector.moreExplorerActions': 'Tùy chọn khác',
  'inspector.showDotfiles': 'Hiển thị tệp ẩn (Dotfiles)',
  'inspector.openDiff': 'Mở diff',
  'inspector.viewAll': 'Xem tất cả',
  'inspector.allChanges': 'Tất cả thay đổi',
  'inspector.upToDate': 'Đã đồng bộ',
  'inspector.commitAndPush': 'Commit & Push',
  'inspector.stageAllAndCommit': 'Stage tất cả & Commit',
  'inspector.gitFetch': 'Fetch remote',
  'inspector.gitGraph': 'Lịch sử nhánh',
  'inspector.filesCount': '{{count}} tệp',
  'inspector.filesCountOne': '1 tệp',
  'inspector.generateCommitMsg': 'Tạo commit message bằng AI',
  'inspector.generatingCommitMsg': 'Đang tạo commit message…',
  'inspector.generatingCommitMsgStop': 'Đang tạo commit message. Nhấn để dừng.',
  'inspector.stopGeneratingCommitMsg': 'Dừng tạo commit message',
  'inspector.stageToGenerateHint': 'Stage ít nhất một tệp để tạo message.',
  'inspector.clearToRegenerateHint': 'Xóa nội dung message để tạo lại.',
  'settings.sourceControlAiTitle': 'Source Control AI',
  'settings.sourceControlAiEnabled': 'Tạo commit message bằng AI',
  'settings.sourceControlAiEnabledDesc': 'Hiển thị nút Sparkles trong Source Control để AI tự viết commit message từ các thay đổi đã stage.',
  'settings.sourceControlAiAgent': 'Agent tạo commit message',
  'settings.sourceControlAiAgentDesc': 'Agent CLI chạy ở chế độ chỉ đọc (read-only) để tạo commit message từ staged diff.',
  'settings.sourceControlAiAgentAuto': 'Tự động (CLI đã cài đặt)',
  'settings.sourceControlAiEffort': 'Mức độ suy luận',
  'settings.sourceControlAiEffortDesc': 'Mức thấp hơn giúp tạo commit message nhanh hơn.',
  'settings.sourceControlAiDefault': 'Mặc định CLI',
  'settings.sourceControlAiEffortLow': 'Thấp (Nhanh)',
  'settings.sourceControlAiEffortMedium': 'Trung bình',
  'settings.sourceControlAiEffortHigh': 'Cao',
  'settings.sourceControlAiModel': 'Model tùy chỉnh',
  'settings.sourceControlAiModelDesc': 'Để trống để dùng model mặc định trong cấu hình CLI.',
  'settings.sourceControlAiModelPlaceholder': 'Mặc định cấu hình',
  'settings.sourceControlAiCustomPrompt': 'Hướng dẫn tùy chỉnh',
  'settings.sourceControlAiCustomPromptDesc': 'Quy tắc bổ sung gắn vào cuối prompt tạo commit (vd: Conventional Commits, ngôn ngữ, mã ticket).',
  'settings.sourceControlAiCustomPromptPlaceholder': 'vd: Dùng chuẩn Conventional Commits (feat:, fix:, refactor:) và tiêu đề dưới 60 ký tự.',
  'sidebar.dropFailedTitle': 'Không thể thêm thư mục vừa kéo thả',
  'worktree.deleteTitle': 'Xóa Worktree?',
  'worktree.checkingChanges': 'Đang kiểm tra các thay đổi chưa commit…',
  'worktree.dirtyWarning': 'Worktree này đang có {{count}} thay đổi chưa commit',
  'worktree.dirtyWarningDesc': 'Xóa worktree sẽ xóa vĩnh viễn thư mục này và mọi thay đổi chưa commit.',
  'worktree.cleanDeleteDesc': 'Worktree này không có thay đổi chưa commit. Thư mục sẽ được gỡ khỏi ổ đĩa (lịch sử nhánh Git vẫn giữ nguyên).',
  'worktree.forceDeleteLabel': 'Xóa bắt buộc (bỏ qua thay đổi chưa commit)',
  'worktree.dontAskCleanLabel': 'Không hỏi lại với worktree sạch',
  'worktree.forceDeleteBtn': 'Xóa bắt buộc',
  'worktree.deleteBtn': 'Xóa Worktree',
  'worktree.launchAgySub': 'Mở Antigravity CLI',
  'worktree.setupScriptToggle': 'Setup script (tự chạy trong worktree mới)',
  'terminal.phoneInControlTitle': 'Điện thoại đang điều khiển',
  'terminal.phoneInControlBody': 'Tạm dừng gõ trên máy tính. Output vẫn đang stream trực tiếp.',
  'terminal.stillSizedForPhoneTitle': 'Vẫn đang giữ kích thước điện thoại',
  'terminal.stillSizedForPhoneBody': 'Phiên trên điện thoại đã kết thúc. Khôi phục để vừa cửa sổ này.',
  'terminal.phoneDrivingChip': 'Điện thoại đang điều khiển',
  'terminal.takeBack': 'Lấy lại quyền',
  'terminal.takeBackAll': 'Lấy lại tất cả',
  'terminal.restoreFit': 'Khôi phục',
  'terminal.restoreAllFit': 'Khôi phục tất cả',
  'terminal.minimizeOverlay': 'Thu gọn',
  'remote.whenLeaveMobileTitle': 'Khi bạn rời khỏi ứng dụng trên điện thoại',
  'remote.whenLeaveMobileDesc': 'Khi dùng terminal trên điện thoại, Tako thu nhỏ khung về kích thước màn hình điện thoại. Khi bạn đóng app hoặc chuyển ứng dụng, tuỳ chọn này quyết định giữ nguyên kích thước điện thoại (để CLI TUI không bị vỡ dòng) hay tự khôi phục về kích thước máy tính. Bạn luôn có thể bấm Khôi phục hoặc Khôi phục tất cả trên banner để chỉnh thủ công.',
  'remote.autoRestoreIndefinite': 'Giữ kích thước điện thoại (mặc định)',
  'remote.autoRestore1m': 'Sau 1 phút',
  'remote.autoRestore5m': 'Sau 5 phút',
  'remote.autoRestore30m': 'Sau 30 phút',
  'common.add': 'Thêm',
  'common.moveUp': 'Di chuyển lên',
  'common.moveDown': 'Di chuyển xuống',
  'mobileKeys.addShortcut': 'Thêm phím tắt',
  'mobileKeys.shortcutCombo': 'Tổ hợp phím',
  'mobileKeys.shortcutComboDesc': 'Tạo tổ hợp Ctrl, Alt và Shift',
  'mobileKeys.textMacro': 'Lệnh văn bản (Macro)',
  'mobileKeys.textMacroDesc': 'Gửi nhanh một chuỗi lệnh tùy chỉnh',
  'mobileKeys.manageShortcuts': 'Quản lý phím tắt',
  'mobileKeys.manageShortcutsDesc': 'Sắp xếp, ẩn/hiện hoặc đặt lại thanh phím',
  'mobileKeys.pickKeyPrompt': 'Chọn phím bổ trợ và một phím chính',
  'mobileKeys.keyCharacter': 'Ký tự phím',
  'mobileKeys.moreKeys': 'Thêm phím đặc biệt',
  'mobileKeys.groupEditing': 'Soạn thảo',
  'mobileKeys.groupNavigation': 'Điều hướng',
  'mobileKeys.groupFunction': 'Phím chức năng',
  'mobileKeys.macroLabel': 'Nhãn hiển thị (tùy chọn)',
  'mobileKeys.macroLabelPlaceholder': 'Tự lấy từ lệnh',
  'mobileKeys.macroCommand': 'Lệnh',
  'mobileKeys.pressEnter': 'Tự nhấn Enter',
  'mobileKeys.pressEnterDesc': 'Tự động gửi lệnh ngay sau khi chèn văn bản',
  'mobileKeys.removeTitle': 'Xóa phím tắt?',
  'mobileKeys.removeDesc': 'Xóa "{{label}}" khỏi thanh phím mobile.',
  'mobileKeys.customShortcutsHeading': 'Phím tắt tùy chỉnh trên điện thoại',
  'mobileKeys.addCustomShortcut': 'Thêm phím tùy chỉnh…',
  'mobileKeys.noCustomShortcuts': 'Chưa có phím tùy chỉnh. Thêm tổ hợp phím hoặc macro lệnh cho thanh phím mobile.',
  'mobileKeys.builtinKeysHeading': 'Thanh phím Mobile (Phím mặc định)',
  'mobileKeys.resetDefaults': 'Khôi phục mặc định',
  'mobileKeys.repeatableHint': 'Giữ để lặp',
  'mobileKeys.dismissKeyboard': 'Ẩn bàn phím',
  'mobileKeys.switchToDesktopFit': 'Chuyển sang chế độ xem máy tính',
  'mobileKeys.switchToPhoneFit': 'Khớp khung theo điện thoại',
  'mobileKeys.attachHint': 'Chạm để chọn ảnh, nhấn giữ để chọn tệp',
  'mobileKeys.voiceInput': 'Nhập bằng giọng nói',
  'mobileKeys.voiceUnsupported': 'Trình duyệt này chưa hỗ trợ nhập giọng nói',
  'mobileKeys.voiceFailed': 'Không thể bật nhập giọng nói',
};

export function getCurrentLanguage(): UILanguage {
  return loadSettings().language || 'en';
}

export function setCurrentLanguage(lang: UILanguage): TakoSettings {
  return saveSettings({ language: lang });
}

function interpolate(template: string, params?: Record<string, string | number>): string {
  if (!params) return template;
  return template.replace(/\{\{\s*(\w+)\s*\}\}/g, (_, key: string) => {
    const val = params[key];
    return val !== undefined && val !== null ? String(val) : '';
  });
}

/**
 * Translates a key using the active language.
 * When the active language is 'en' (default), returns `defaultEnglish` interpolated with `params`.
 * When the active language is 'vi', looks up `key` in `VI_DICTIONARY` (falling back to `defaultEnglish`).
 */
export function translate(
  key: string,
  defaultEnglish: string,
  params?: Record<string, string | number>,
  langOverride?: UILanguage,
): string {
  const lang = langOverride ?? getCurrentLanguage();
  const raw = lang === 'vi' ? (VI_DICTIONARY[key] ?? defaultEnglish) : defaultEnglish;
  return interpolate(raw, params);
}

let currentLangSnapshot: UILanguage = getCurrentLanguage();
const langListeners = new Set<() => void>();
let langWindowListening = false;

function ensureLangListener() {
  if (langWindowListening || typeof window === 'undefined') return;
  langWindowListening = true;
  window.addEventListener('tako:settings-updated', (ev: Event) => {
    const next = (ev as CustomEvent<TakoSettings>).detail;
    const resolved = next?.language === 'vi' || next?.language === 'en' ? next.language : getCurrentLanguage();
    if (resolved !== currentLangSnapshot) {
      currentLangSnapshot = resolved;
      for (const listener of langListeners) {
        listener();
      }
    }
  });
}

function subscribeLanguage(listener: () => void): () => void {
  ensureLangListener();
  langListeners.add(listener);
  return () => {
    langListeners.delete(listener);
  };
}

function getLanguageSnapshot(): UILanguage {
  return currentLangSnapshot;
}

/**
 * React hook that subscribes to language changes via a single shared listener and returns `{ t, lang, setLanguage }`.
 */
export function useTranslation() {
  const lang = useSyncExternalStore(subscribeLanguage, getLanguageSnapshot, getLanguageSnapshot);

  useEffect(() => {
    document.documentElement.lang = lang;
  }, [lang]);

  const t = useCallback(
    (key: string, defaultEnglish: string, params?: Record<string, string | number>) =>
      translate(key, defaultEnglish, params, lang),
    [lang],
  );

  const setLanguage = useCallback((nextLang: UILanguage) => {
    saveSettings({ language: nextLang });
  }, []);

  return { t, lang, setLanguage };
}
