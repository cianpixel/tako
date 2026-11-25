import React, { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, Project, TerminalInfo } from '../api/client';
import { AccountsPanel } from './AccountsPanel';
import { RemotePanel } from './RemotePanel';
import {
  CursorStyleType,
  DEFAULT_SETTINGS,
  DefaultLaunchAgent,
  DefaultShellType,
  loadSettings,
  saveSettings,
  TakoSettings,
} from '../utils/settings';
import {
  Check,
  Keyboard,
  Layers,
  Power,
  RotateCcw,
  Server,
  Settings,
  Smartphone,
  Sparkles,
  Terminal as TerminalIcon,
  Users,
  X,
} from 'lucide-react';

export type SettingsTabId = 'general' | 'terminal' | 'accounts' | 'remote' | 'shortcuts' | 'daemon';

interface SettingsModalProps {
  open: boolean;
  initialTab?: SettingsTabId;
  activeProject?: Project;
  onClose: () => void;
  onOpenTerminal: (term: TerminalInfo) => void;
  onStopDaemon: () => void;
}

const FONT_FAMILIES = [
  {
    label: 'Cascadia Code / JetBrains Mono (Default)',
    value: '"Cascadia Code", "JetBrains Mono", Consolas, monospace',
  },
  {
    label: 'JetBrains Mono',
    value: '"JetBrains Mono", "Cascadia Code", Consolas, monospace',
  },
  {
    label: 'Fira Code',
    value: '"Fira Code", "Cascadia Code", Consolas, monospace',
  },
  {
    label: 'Consolas (Windows Classic)',
    value: 'Consolas, "Courier New", monospace',
  },
];

const SHORTCUT_ITEMS = [
  { keys: 'Ctrl + Shift + P', desc: 'Mở Command Palette & tìm kiếm nhanh' },
  { keys: 'Ctrl + Shift + N', desc: 'Tạo Workspace mới (Git Worktree Composer)' },
  { keys: 'Ctrl + Shift + K', desc: 'Mở tab Codex CLI mới trong Workspace hiện tại' },
  { keys: 'Ctrl + Shift + T', desc: 'Mở tab Blank Shell mới trong Workspace hiện tại' },
  { keys: 'Ctrl + Shift + W', desc: 'Đóng tab terminal đang chọn' },
  { keys: 'Ctrl + Shift + \\', desc: 'Chia Split Pane dọc (Side-by-side)' },
  { keys: 'Ctrl + Shift + -', desc: 'Chia Split Pane ngang (Top / Bottom)' },
  { keys: 'Ctrl + Shift + B', desc: 'Ẩn / Hiện Left Sidebar (Workspaces & Projects)' },
  { keys: 'Ctrl + Shift + H', desc: 'Mở Right Inspector (Agent Session History)' },
  { keys: 'Ctrl + ,', desc: 'Mở trang Cài đặt (Settings)' },
  { keys: 'Alt + 1..9', desc: 'Chuyển nhanh tới tab số 1..9 trong Workspace hiện tại' },
  { keys: 'Shift + Click (+ WS)', desc: 'Tạo nhanh 1-click Git Worktree + chạy ngay Codex CLI' },
];

export const SettingsModal: React.FC<SettingsModalProps> = ({
  open,
  initialTab = 'general',
  activeProject,
  onClose,
  onOpenTerminal,
  onStopDaemon,
}) => {
  const qc = useQueryClient();
  const [tab, setTab] = useState<SettingsTabId>(initialTab);
  const [settings, setSettings] = useState<TakoSettings>(() => loadSettings());
  const [savedToast, setSavedToast] = useState(false);

  const healthQ = useQuery({ queryKey: ['health'], queryFn: api.health, enabled: open });
  const capQ = useQuery({ queryKey: ['capabilities'], queryFn: api.capabilities, enabled: open });
  const accountsQ = useQuery({ queryKey: ['accounts'], queryFn: api.listAccounts, enabled: open });

  useEffect(() => {
    if (open) {
      setTab(initialTab);
      setSettings(loadSettings());
    }
  }, [open, initialTab]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  const updateField = <K extends keyof TakoSettings>(key: K, value: TakoSettings[K]) => {
    const next = saveSettings({ [key]: value });
    setSettings(next);
    setSavedToast(true);
    setTimeout(() => setSavedToast(false), 1200);
  };

  const handleResetDefaults = () => {
    const next = saveSettings(DEFAULT_SETTINGS);
    setSettings(next);
    setSavedToast(true);
    setTimeout(() => setSavedToast(false), 1200);
  };

  const handleProjectDefaultAccount = async (accountId: string) => {
    if (!activeProject) return;
    await api.updateProject(activeProject.id, {
      default_codex_account_id: accountId === '' ? null : accountId,
    });
    qc.invalidateQueries({ queryKey: ['projects'] });
    qc.invalidateQueries({ queryKey: ['sessions'] });
  };

  const codexAccounts = accountsQ.data?.items.filter((a) => a.provider === 'codex') ?? [];

  const navItems: { id: SettingsTabId; label: string; icon: React.ReactNode }[] = [
    { id: 'general', label: 'General & Workspace', icon: <Layers className="w-4 h-4 text-emerald-400" /> },
    { id: 'terminal', label: 'Terminal & Appearance', icon: <TerminalIcon className="w-4 h-4 text-sky-400" /> },
    { id: 'accounts', label: 'Accounts & Providers', icon: <Users className="w-4 h-4 text-violet-400" /> },
    { id: 'remote', label: 'Mobile Remote & Pairing', icon: <Smartphone className="w-4 h-4 text-amber-400" /> },
    { id: 'shortcuts', label: 'Keyboard Shortcuts', icon: <Keyboard className="w-4 h-4 text-zinc-400" /> },
    { id: 'daemon', label: 'Daemon & System', icon: <Server className="w-4 h-4 text-rose-400" /> },
  ];

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-xs p-3 md:p-6"
      onClick={onClose}
    >
      <div
        className="w-full max-w-4xl h-[82vh] max-h-[680px] rounded-2xl border border-zinc-800 bg-[#111113] shadow-2xl flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Top Modal Header */}
        <div className="h-12 shrink-0 flex items-center justify-between px-5 border-b border-zinc-800/80 bg-[#0d0d0f]">
          <div className="flex items-center gap-2.5">
            <div className="p-1.5 rounded-lg bg-zinc-800/80 text-zinc-200 border border-zinc-700/60">
              <Settings className="w-4 h-4" />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-zinc-100">Settings</h2>
              <p className="text-[11px] text-zinc-400">Cấu hình Workspace, Terminal, Accounts, Remote &amp; Phím tắt</p>
            </div>
          </div>

          <div className="flex items-center gap-3">
            {savedToast && (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 text-[11px]">
                <Check className="w-3 h-3" /> Đã lưu tự động
              </span>
            )}
            <button
              onClick={onClose}
              className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Body: Left Navigation Rail + Right Content Pane */}
        <div className="flex-1 min-h-0 flex flex-col md:flex-row">
          {/* Left Navigation */}
          <nav className="md:w-56 shrink-0 border-b md:border-b-0 md:border-r border-zinc-800/80 bg-[#0d0d0f]/60 p-2.5 flex md:flex-col gap-1 overflow-x-auto no-scrollbar">
            {navItems.map((item) => (
              <button
                key={item.id}
                onClick={() => setTab(item.id)}
                className={`flex items-center gap-2.5 px-3 py-2 rounded-lg text-xs font-medium transition-colors shrink-0 md:w-full text-left cursor-pointer ${
                  tab === item.id
                    ? 'bg-zinc-800 text-zinc-100 shadow-xs'
                    : 'text-zinc-400 hover:text-zinc-200 hover:bg-zinc-900/70'
                }`}
              >
                {item.icon}
                <span className="truncate">{item.label}</span>
              </button>
            ))}
          </nav>

          {/* Right Content Area */}
          <div className="flex-1 min-h-0 overflow-y-auto p-5 text-xs">
            {/* TAB 1: GENERAL & WORKSPACE */}
            {tab === 'general' && (
              <div className="space-y-6 max-w-2xl">
                <div>
                  <h3 className="text-sm font-semibold text-zinc-100">General &amp; Workspace</h3>
                  <p className="text-zinc-400 text-[11px] mt-0.5">
                    Cài đặt hành vi mặc định khi tạo Git Worktree mới, khởi chạy Agent và quản lý tab.
                  </p>
                </div>

                <div className="space-y-4 divide-y divide-zinc-800/70">
                  {/* Default Agent when creating new Workspace */}
                  <div className="pt-3 flex items-center justify-between gap-4">
                    <div>
                      <div className="font-medium text-zinc-200">Khởi chạy mặc định khi tạo Workspace mới</div>
                      <div className="text-[11px] text-zinc-400">
                        Loại terminal được chọn sẵn trong hộp thoại New Workspace (Git Worktree)
                      </div>
                    </div>
                    <select
                      value={settings.defaultLaunchAgent}
                      onChange={(e) => updateField('defaultLaunchAgent', e.target.value as DefaultLaunchAgent)}
                      className="px-3 py-1.5 rounded-lg bg-zinc-950 border border-zinc-800 text-zinc-200"
                    >
                      <option value="codex">Codex CLI (AI Agent)</option>
                      <option value="shell">Blank Shell (PowerShell)</option>
                      <option value="none">Chỉ tạo Worktree (Mở Launchpad)</option>
                    </select>
                  </div>

                  {/* Default Shell */}
                  <div className="pt-4 flex items-center justify-between gap-4">
                    <div>
                      <div className="font-medium text-zinc-200">Shell mặc định trên Windows</div>
                      <div className="text-[11px] text-zinc-400">
                        Shell được dùng khi bấm "+ Shell" hoặc chạy lệnh trên ConPTY
                      </div>
                    </div>
                    <select
                      value={settings.defaultShell}
                      onChange={(e) => updateField('defaultShell', e.target.value as DefaultShellType)}
                      className="px-3 py-1.5 rounded-lg bg-zinc-950 border border-zinc-800 text-zinc-200 font-mono"
                    >
                      <option value="powershell">Windows PowerShell (powershell.exe)</option>
                      <option value="pwsh">PowerShell 7 (pwsh.exe)</option>
                      <option value="cmd">Command Prompt (cmd.exe)</option>
                    </select>
                  </div>

                  {/* Active Project Default Codex Account */}
                  {activeProject && (
                    <div className="pt-4 flex items-center justify-between gap-4">
                      <div>
                        <div className="font-medium text-zinc-200 flex items-center gap-1.5">
                          <Sparkles className="w-3.5 h-3.5 text-emerald-400" />
                          Account Codex mặc định cho Project "{activeProject.name}"
                        </div>
                        <div className="text-[11px] text-zinc-400">
                          Tự động gắn CODEX_HOME này cho mọi Worktree và tab Codex mở trong dự án hiện tại
                        </div>
                      </div>
                      <select
                        value={activeProject.default_codex_account_id ?? ''}
                        onChange={(e) => handleProjectDefaultAccount(e.target.value)}
                        className="px-3 py-1.5 rounded-lg bg-zinc-950 border border-emerald-500/40 text-emerald-200"
                      >
                        <option value="">(Theo Global Default)</option>
                        {codexAccounts.map((acc) => (
                          <option key={acc.id} value={acc.id}>
                            {acc.display_name} ({acc.status})
                          </option>
                        ))}
                      </select>
                    </div>
                  )}

                  {/* Confirm before closing running tab */}
                  <div className="pt-4 flex items-center justify-between gap-4">
                    <div>
                      <div className="font-medium text-zinc-200">Hỏi trước khi đóng tab đang chạy</div>
                      <div className="text-[11px] text-zinc-400">
                        Hiển thị lựa chọn "Ẩn tab (Giữ chạy nền)" hoặc "Dừng hẳn tiến trình (Kill Job Object)"
                      </div>
                    </div>
                    <input
                      type="checkbox"
                      checked={settings.confirmOnCloseRunningTab}
                      onChange={(e) => updateField('confirmOnCloseRunningTab', e.target.checked)}
                      className="w-4 h-4 accent-emerald-500 rounded cursor-pointer"
                    />
                  </div>

                  {/* Auto-restore running terminals on load */}
                  <div className="pt-4 flex items-center justify-between gap-4">
                    <div>
                      <div className="font-medium text-zinc-200">Tự động khôi phục các terminal đang chạy khi mở UI</div>
                      <div className="text-[11px] text-zinc-400">
                        Tự gắn lại các tiến trình ConPTY đang sống trên Go daemon vào đúng từng Workspace
                      </div>
                    </div>
                    <input
                      type="checkbox"
                      checked={settings.restoreRunningTerminalsOnLoad}
                      onChange={(e) => updateField('restoreRunningTerminalsOnLoad', e.target.checked)}
                      className="w-4 h-4 accent-emerald-500 rounded cursor-pointer"
                    />
                  </div>
                </div>
              </div>
            )}

            {/* TAB 2: TERMINAL & APPEARANCE */}
            {tab === 'terminal' && (
              <div className="space-y-6 max-w-2xl">
                <div className="flex items-center justify-between">
                  <div>
                    <h3 className="text-sm font-semibold text-zinc-100">Terminal &amp; Appearance</h3>
                    <p className="text-zinc-400 text-[11px] mt-0.5">
                      Tùy chỉnh cỡ chữ, phông chữ, con trỏ và bộ đệm cuộn (áp dụng tức thì cho các terminal đang mở).
                    </p>
                  </div>
                  <button
                    onClick={handleResetDefaults}
                    className="px-2.5 py-1 rounded-lg border border-zinc-800 hover:bg-zinc-800 text-zinc-400 hover:text-zinc-200 flex items-center gap-1 cursor-pointer"
                  >
                    <RotateCcw className="w-3 h-3" /> Reset mặc định
                  </button>
                </div>

                <div className="space-y-4 divide-y divide-zinc-800/70">
                  {/* Font Size */}
                  <div className="pt-3 flex items-center justify-between gap-4">
                    <div>
                      <div className="font-medium text-zinc-200">Cỡ chữ Terminal (Font Size)</div>
                      <div className="text-[11px] text-zinc-400">Từ 8px đến 28px (hỗ trợ số thập phân .5)</div>
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        onClick={() => updateField('fontSize', Math.max(8, settings.fontSize - 0.5))}
                        className="px-2.5 py-1 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-200 font-mono cursor-pointer"
                      >
                        -
                      </button>
                      <span className="w-14 text-center font-mono text-emerald-400 font-semibold">
                        {settings.fontSize}px
                      </span>
                      <button
                        onClick={() => updateField('fontSize', Math.min(28, settings.fontSize + 0.5))}
                        className="px-2.5 py-1 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-200 font-mono cursor-pointer"
                      >
                        +
                      </button>
                    </div>
                  </div>

                  {/* Font Family */}
                  <div className="pt-4 flex items-center justify-between gap-4">
                    <div>
                      <div className="font-medium text-zinc-200">Phông chữ (Font Family)</div>
                      <div className="text-[11px] text-zinc-400">Phông chữ monospace hiển thị trong xterm.js WebGL</div>
                    </div>
                    <select
                      value={settings.fontFamily}
                      onChange={(e) => updateField('fontFamily', e.target.value)}
                      className="px-3 py-1.5 rounded-lg bg-zinc-950 border border-zinc-800 text-zinc-200 max-w-xs"
                    >
                      {FONT_FAMILIES.map((f) => (
                        <option key={f.label} value={f.value}>
                          {f.label}
                        </option>
                      ))}
                    </select>
                  </div>

                  {/* Cursor Style */}
                  <div className="pt-4 flex items-center justify-between gap-4">
                    <div>
                      <div className="font-medium text-zinc-200">Kiểu con trỏ (Cursor Style)</div>
                      <div className="text-[11px] text-zinc-400">Hình dáng con trỏ trong terminal</div>
                    </div>
                    <div className="flex gap-1.5">
                      {(['block', 'bar', 'underline'] as CursorStyleType[]).map((cs) => (
                        <button
                          key={cs}
                          onClick={() => updateField('cursorStyle', cs)}
                          className={`px-3 py-1 rounded-lg border capitalize cursor-pointer ${
                            settings.cursorStyle === cs
                              ? 'bg-emerald-600/20 border-emerald-500 text-emerald-300 font-medium'
                              : 'bg-zinc-950 border-zinc-800 text-zinc-400 hover:text-zinc-200'
                          }`}
                        >
                          {cs}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Cursor Blink */}
                  <div className="pt-4 flex items-center justify-between gap-4">
                    <div>
                      <div className="font-medium text-zinc-200">Nhấp nháy con trỏ (Cursor Blink)</div>
                      <div className="text-[11px] text-zinc-400">Bật hiệu ứng nhấp nháy con trỏ terminal</div>
                    </div>
                    <input
                      type="checkbox"
                      checked={settings.cursorBlink}
                      onChange={(e) => updateField('cursorBlink', e.target.checked)}
                      className="w-4 h-4 accent-emerald-500 rounded cursor-pointer"
                    />
                  </div>

                  {/* Scrollback Desktop */}
                  <div className="pt-4 flex items-center justify-between gap-4">
                    <div>
                      <div className="font-medium text-zinc-200">Số dòng lưu lịch sử cuộn (Scrollback Buffer)</div>
                      <div className="text-[11px] text-zinc-400">Số dòng tối đa lưu trên mỗi tab terminal Desktop</div>
                    </div>
                    <select
                      value={settings.scrollbackDesktop}
                      onChange={(e) => updateField('scrollbackDesktop', Number(e.target.value))}
                      className="px-3 py-1.5 rounded-lg bg-zinc-950 border border-zinc-800 text-zinc-200 font-mono"
                    >
                      <option value={2500}>2,500 dòng</option>
                      <option value={5000}>5,000 dòng (Khuyên dùng)</option>
                      <option value={10000}>10,000 dòng</option>
                      <option value={20000}>20,000 dòng</option>
                    </select>
                  </div>
                </div>
              </div>
            )}

            {/* TAB 3: ACCOUNTS & PROVIDERS */}
            {tab === 'accounts' && (
              <div className="space-y-4 max-w-2xl">
                <div>
                  <h3 className="text-sm font-semibold text-zinc-100">Accounts &amp; AI Providers</h3>
                  <p className="text-zinc-400 text-[11px] mt-0.5">
                    Quản lý nhiều tài khoản OpenAI Codex CLI (cách ly qua CODEX_HOME riêng) và kiểm tra Google Antigravity CLI.
                  </p>
                </div>
                <div className="rounded-xl border border-zinc-800 bg-zinc-950/40 overflow-hidden">
                  <AccountsPanel
                    onOpenTerminal={(t) => {
                      onOpenTerminal(t);
                      onClose();
                    }}
                  />
                </div>
              </div>
            )}

            {/* TAB 4: MOBILE REMOTE & PAIRING */}
            {tab === 'remote' && (
              <div className="space-y-4 max-w-2xl">
                <div>
                  <h3 className="text-sm font-semibold text-zinc-100">Mobile Remote &amp; Device Pairing</h3>
                  <p className="text-zinc-400 text-[11px] mt-0.5">
                    Tạo mã Pairing 6 số dùng 1 lần để điều khiển các terminal từ điện thoại qua mạng LAN hoặc Tailscale.
                  </p>
                </div>
                <div className="rounded-xl border border-zinc-800 bg-zinc-950/40 overflow-hidden">
                  <RemotePanel />
                </div>
              </div>
            )}

            {/* TAB 5: KEYBOARD SHORTCUTS */}
            {tab === 'shortcuts' && (
              <div className="space-y-4 max-w-2xl">
                <div>
                  <h3 className="text-sm font-semibold text-zinc-100">Keyboard Shortcuts</h3>
                  <p className="text-zinc-400 text-[11px] mt-0.5">
                    Toàn bộ phím tắt sử dụng tổ hợp <code className="text-emerald-400">Ctrl+Shift</code> hoặc <code className="text-emerald-400">Alt</code> để không bao giờ xung đột với phím tắt bên trong TUI / Shell (<code className="text-zinc-300">Ctrl+C</code>, <code className="text-zinc-300">Ctrl+R</code>, <code className="text-zinc-300">Esc</code>, <code className="text-zinc-300">Tab</code>).
                  </p>
                </div>

                <div className="divide-y divide-zinc-800/80 rounded-xl border border-zinc-800 bg-zinc-950/50 overflow-hidden">
                  {SHORTCUT_ITEMS.map((item) => (
                    <div key={item.keys} className="flex items-center justify-between px-4 py-2.5">
                      <span className="text-zinc-300">{item.desc}</span>
                      <kbd className="px-2 py-1 rounded-md bg-zinc-900 border border-zinc-700/80 text-emerald-300 font-mono text-[11px] shrink-0">
                        {item.keys}
                      </kbd>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* TAB 6: DAEMON & SYSTEM */}
            {tab === 'daemon' && (
              <div className="space-y-6 max-w-2xl">
                <div>
                  <h3 className="text-sm font-semibold text-zinc-100">Go ConPTY Daemon &amp; System Info</h3>
                  <p className="text-zinc-400 text-[11px] mt-0.5">
                    Trạng thái tiến trình chạy nền quản lý Windows ConPTY, Job Objects và SQLite FTS5 History Indexer.
                  </p>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div className="p-3.5 rounded-xl border border-zinc-800 bg-zinc-950/60 space-y-1">
                    <div className="text-[10px] uppercase text-zinc-500">Trạng thái Daemon</div>
                    <div className="text-sm font-semibold text-emerald-400 flex items-center gap-1.5">
                      <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
                      {healthQ.data?.status === 'ok' ? `Online (v${healthQ.data.version})` : 'Connecting...'}
                    </div>
                  </div>
                  <div className="p-3.5 rounded-xl border border-zinc-800 bg-zinc-950/60 space-y-1">
                    <div className="text-[10px] uppercase text-zinc-500">Active ConPTY Processes</div>
                    <div className="text-sm font-semibold text-zinc-100 font-mono">
                      {healthQ.data?.active_terminals ?? 0} tiến trình
                    </div>
                  </div>
                  <div className="p-3.5 rounded-xl border border-zinc-800 bg-zinc-950/60 space-y-1">
                    <div className="text-[10px] uppercase text-zinc-500">Thời gian hoạt động (Uptime)</div>
                    <div className="text-sm font-semibold text-zinc-100 font-mono">
                      {healthQ.data ? `${Math.floor(healthQ.data.uptime_sec / 60)}m ${healthQ.data.uptime_sec % 60}s` : '—'}
                    </div>
                  </div>
                </div>

                <div className="p-4 rounded-xl border border-zinc-800 bg-zinc-950/50 space-y-2">
                  <div className="font-medium text-zinc-200">Detected AI Providers</div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                    <div className="p-3 rounded-lg border border-zinc-800/80 bg-zinc-900/50 space-y-1">
                      <div className="font-semibold text-emerald-400">OpenAI Codex CLI</div>
                      <div className="text-[11px] font-mono text-zinc-300">
                        {capQ.data?.codex.installed ? capQ.data.codex.version : 'Not installed'}
                      </div>
                      <div className="text-[10px] text-zinc-500">{capQ.data?.codex.notes}</div>
                    </div>
                    <div className="p-3 rounded-lg border border-zinc-800/80 bg-zinc-900/50 space-y-1">
                      <div className="font-semibold text-sky-400">Google Antigravity (AGY)</div>
                      <div className="text-[11px] font-mono text-zinc-300">
                        {capQ.data?.antigravity.installed ? capQ.data.antigravity.version : 'Not installed'}
                      </div>
                      <div className="text-[10px] text-zinc-500">{capQ.data?.antigravity.notes}</div>
                    </div>
                  </div>
                </div>

                <div className="p-4 rounded-xl border border-red-900/50 bg-red-950/20 flex items-center justify-between gap-4">
                  <div>
                    <div className="font-semibold text-red-300">Dừng Go Daemon (Shutdown Daemon)</div>
                    <div className="text-[11px] text-zinc-400">
                      Kết thúc toàn bộ các tiến trình ConPTY / Job Object đang chạy nền và đóng máy chủ daemon.
                    </div>
                  </div>
                  <button
                    onClick={onStopDaemon}
                    className="px-3.5 py-2 rounded-lg bg-red-600 hover:bg-red-500 text-white font-semibold flex items-center gap-1.5 shrink-0 cursor-pointer"
                  >
                    <Power className="w-3.5 h-3.5" /> Stop Daemon
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
