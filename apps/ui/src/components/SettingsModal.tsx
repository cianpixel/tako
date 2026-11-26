import React, { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, Project, TerminalInfo } from '../api/client';
import { AccountsPanel } from './AccountsPanel';
import { AntigravityIcon, OpenAIIcon } from './ProviderIcons';
import { RemotePanel } from './RemotePanel';
import { UsagePanel } from './UsagePanel';
import { SUPPORTED_LANGUAGES, UILanguage, useTranslation } from '../i18n';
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
  BarChart3,
  Check,
  Globe,
  Keyboard,
  Layers,
  Power,
  RotateCcw,
  Server,
  Settings,
  Smartphone,
  Terminal as TerminalIcon,
  Users,
  X,
} from 'lucide-react';

export type SettingsTabId = 'general' | 'terminal' | 'accounts' | 'usage' | 'remote' | 'shortcuts' | 'daemon';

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

const SHORTCUT_ITEMS: readonly { keys: string; descKey: string; defaultDesc: string }[] = [
  {
    keys: 'Ctrl + Shift + P',
    descKey: 'shortcut.commandPalette',
    defaultDesc: 'Open Command Palette & quick search',
  },
  {
    keys: 'Ctrl + Shift + N',
    descKey: 'shortcut.newWorkspace',
    defaultDesc: 'Create a new Workspace (Git Worktree Composer)',
  },
  {
    keys: 'Ctrl + Shift + K',
    descKey: 'shortcut.newCodexTab',
    defaultDesc: 'Open a new Codex CLI tab in the current Workspace',
  },
  {
    keys: 'Ctrl + Shift + T',
    descKey: 'shortcut.newShellTab',
    defaultDesc: 'Open a new Blank Shell tab in the current Workspace',
  },
  {
    keys: 'Ctrl + Shift + W',
    descKey: 'shortcut.closeTab',
    defaultDesc: 'Close the active terminal tab',
  },
  {
    keys: 'Ctrl + Shift + \\',
    descKey: 'shortcut.splitVertical',
    defaultDesc: 'Split pane vertically (Side-by-side)',
  },
  {
    keys: 'Ctrl + Shift + -',
    descKey: 'shortcut.splitHorizontal',
    defaultDesc: 'Split pane horizontally (Top / Bottom)',
  },
  {
    keys: 'Ctrl + Shift + B',
    descKey: 'shortcut.toggleSidebar',
    defaultDesc: 'Toggle Left Sidebar (Workspaces & Projects)',
  },
  {
    keys: 'Ctrl + Shift + H',
    descKey: 'shortcut.openHistory',
    defaultDesc: 'Open Right Inspector (Agent Session History)',
  },
  {
    keys: 'Ctrl + ,',
    descKey: 'shortcut.openSettings',
    defaultDesc: 'Open Settings dialog',
  },
  {
    keys: 'Alt + 1..9',
    descKey: 'shortcut.switchTabNum',
    defaultDesc: 'Jump directly to tab 1..9 in the current Workspace',
  },
  {
    keys: 'Shift + Click (+)',
    descKey: 'shortcut.quickCreateWorktree',
    defaultDesc: '1-click create Git Worktree & launch Codex CLI immediately',
  },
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
  const { t } = useTranslation();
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
    { id: 'general', label: t('settings.navGeneral', 'General & Workspace'), icon: <Layers className="w-3.5 h-3.5" /> },
    { id: 'terminal', label: t('settings.navTerminal', 'Terminal & Appearance'), icon: <TerminalIcon className="w-3.5 h-3.5" /> },
    { id: 'accounts', label: t('settings.navAccounts', 'Accounts & Providers'), icon: <Users className="w-3.5 h-3.5" /> },
    { id: 'usage', label: t('settings.navUsage', 'Usage & Rate Limits'), icon: <BarChart3 className="w-3.5 h-3.5" /> },
    { id: 'remote', label: t('settings.navRemote', 'Mobile Remote & Pairing'), icon: <Smartphone className="w-3.5 h-3.5" /> },
    { id: 'shortcuts', label: t('settings.navShortcuts', 'Keyboard Shortcuts'), icon: <Keyboard className="w-3.5 h-3.5" /> },
    { id: 'daemon', label: t('settings.navDaemon', 'Daemon & System'), icon: <Server className="w-3.5 h-3.5" /> },
  ];

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center orca-backdrop p-3 md:p-6"
      onClick={onClose}
    >
      <div
        className="w-full max-w-4xl h-[82vh] max-h-[680px] rounded-[12px] orca-dialog flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Top Modal Header */}
        <div className="h-12 shrink-0 flex items-center justify-between px-5 border-b border-white/[0.07]">
          <div className="flex items-center gap-2.5">
            <div className="p-1.5 rounded-lg bg-white/[0.06] text-[#e5e5e5] border border-white/[0.08]">
              <Settings className="w-4 h-4" />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-[#f0f0f0]">{t('settings.title', 'Settings')}</h2>
              <p className="text-[11px] text-[#8a8a90]">
                {t('settings.subtitle', 'Configure language, Workspace, Terminal, Accounts, Remote & Shortcuts')}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-3">
            {savedToast && (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-white/[0.07] text-[#e5e5e5] border border-white/[0.1] text-[11px]">
                <Check className="w-3 h-3 text-emerald-400" /> {t('common.saved', 'Saved')}
              </span>
            )}
            <button
              onClick={onClose}
              className="p-1.5 rounded-lg text-[#8a8a90] hover:text-[#f0f0f0] hover:bg-white/[0.06] cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Body: Left Navigation Rail + Right Content Pane */}
        <div className="flex-1 min-h-0 flex flex-col md:flex-row">
          {/* Left Navigation */}
          <nav className="md:w-56 shrink-0 border-b md:border-b-0 md:border-r border-white/[0.07] bg-[#101012] p-2.5 flex md:flex-col gap-0.5 overflow-x-auto no-scrollbar">
            {navItems.map((item) => (
              <button
                key={item.id}
                onClick={() => setTab(item.id)}
                className={`flex items-center gap-2.5 px-3 py-2 rounded-lg text-xs font-medium transition-colors shrink-0 md:w-full text-left cursor-pointer ${
                  tab === item.id
                    ? 'bg-[#232327] text-[#f0f0f0]'
                    : 'text-[#8a8a90] hover:text-[#e5e5e5] hover:bg-white/[0.04]'
                }`}
              >
                <span className={tab === item.id ? 'text-[#f0f0f0]' : 'text-[#737373]'}>{item.icon}</span>
                <span className="truncate">{item.label}</span>
              </button>
            ))}
          </nav>

          {/* Right Content Area */}
          <div className="flex-1 min-h-0 overflow-y-auto p-6 text-xs">
            {/* TAB 1: GENERAL & WORKSPACE */}
            {tab === 'general' && (
              <div className="space-y-6 max-w-2xl">
                <div>
                  <h3 className="text-sm font-semibold text-[#f0f0f0]">
                    {t('settings.generalTitle', 'General & Workspace')}
                  </h3>
                  <p className="text-[#8a8a90] text-[11px] mt-0.5">
                    {t(
                      'settings.generalSubtitle',
                      'Configure interface language, default behavior when creating new Git Worktrees, and terminal tab management.',
                    )}
                  </p>
                </div>

                <div className="space-y-4 divide-y divide-white/[0.06]">
                  {/* Interface Language */}
                  <div className="pt-3 flex items-center justify-between gap-4">
                    <div>
                      <div className="font-medium text-[#e5e5e5] flex items-center gap-1.5">
                        <Globe className="w-3.5 h-3.5 text-[#a1a1aa]" />
                        <span>{t('settings.languageLabel', 'Interface Language')}</span>
                      </div>
                      <div className="text-[11px] text-[#8a8a90]">
                        {t('settings.languageDesc', 'Display language used across all Tako menus, panels, and dialogs')}
                      </div>
                    </div>
                    <select
                      value={settings.language}
                      onChange={(e) => updateField('language', e.target.value as UILanguage)}
                      className="px-3 py-1.5 rounded-lg bg-[#0e0e10] border border-white/[0.08] text-[#e5e5e5]"
                    >
                      {SUPPORTED_LANGUAGES.map((l) => (
                        <option key={l.id} value={l.id}>
                          {l.nativeLabel}
                        </option>
                      ))}
                    </select>
                  </div>

                  {/* Default Agent when creating new Workspace */}
                  <div className="pt-4 flex items-center justify-between gap-4">
                    <div>
                      <div className="font-medium text-[#e5e5e5]">
                        {t('settings.defaultAgentLabel', 'Default startup action for new Workspaces')}
                      </div>
                      <div className="text-[11px] text-[#8a8a90]">
                        {t('settings.defaultAgentDesc', 'Pre-selected terminal option in the New Workspace dialog')}
                      </div>
                    </div>
                    <select
                      value={settings.defaultLaunchAgent}
                      onChange={(e) => updateField('defaultLaunchAgent', e.target.value as DefaultLaunchAgent)}
                      className="px-3 py-1.5 rounded-lg bg-[#0e0e10] border border-white/[0.08] text-[#e5e5e5]"
                    >
                      <option value="codex">{t('settings.agentOptCodex', 'Codex CLI (AI Agent)')}</option>
                      <option value="shell">{t('settings.agentOptShell', 'Blank Shell (PowerShell)')}</option>
                      <option value="none">{t('settings.agentOptNone', 'Worktree only (Open Launchpad)')}</option>
                    </select>
                  </div>

                  {/* Default Shell */}
                  <div className="pt-4 flex items-center justify-between gap-4">
                    <div>
                      <div className="font-medium text-[#e5e5e5]">
                        {t('settings.defaultShellLabel', 'Default Windows Shell')}
                      </div>
                      <div className="text-[11px] text-[#8a8a90]">
                        {t('settings.defaultShellDesc', 'Shell executable used when opening Blank Terminals on ConPTY')}
                      </div>
                    </div>
                    <select
                      value={settings.defaultShell}
                      onChange={(e) => updateField('defaultShell', e.target.value as DefaultShellType)}
                      className="px-3 py-1.5 rounded-lg bg-[#0e0e10] border border-white/[0.08] text-[#e5e5e5] font-mono"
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
                        <div className="font-medium text-[#e5e5e5] flex items-center gap-1.5">
                          <OpenAIIcon className="w-3.5 h-3.5 text-[#d4d4d8]" />
                          {t(
                            'settings.projectDefaultAccLabel',
                            'Default Codex Account for Project "{{project}}"',
                            { project: activeProject.name },
                          )}
                        </div>
                        <div className="text-[11px] text-[#8a8a90]">
                          {t(
                            'settings.projectDefaultAccDesc',
                            'Automatically binds this CODEX_HOME to all worktrees and Codex tabs in the current project',
                          )}
                        </div>
                      </div>
                      <select
                        value={activeProject.default_codex_account_id ?? ''}
                        onChange={(e) => handleProjectDefaultAccount(e.target.value)}
                        className="px-3 py-1.5 rounded-lg bg-[#0e0e10] border border-white/[0.1] text-[#f0f0f0]"
                      >
                        <option value="">{t('app.useGlobalDefault', '(Use Global Default)')}</option>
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
                      <div className="font-medium text-[#e5e5e5]">
                        {t('settings.confirmCloseLabel', 'Confirm before closing a running tab')}
                      </div>
                      <div className="text-[11px] text-[#8a8a90]">
                        {t(
                          'settings.confirmCloseDesc',
                          'Ask "Stop the running command?" before terminating an active terminal tab',
                        )}
                      </div>
                    </div>
                    <input
                      type="checkbox"
                      checked={settings.confirmOnCloseRunningTab}
                      onChange={(e) => updateField('confirmOnCloseRunningTab', e.target.checked)}
                      className="w-4 h-4 accent-[#f0f0f0] rounded cursor-pointer"
                    />
                  </div>

                  {/* Auto-restore running terminals on load */}
                  <div className="pt-4 flex items-center justify-between gap-4">
                    <div>
                      <div className="font-medium text-[#e5e5e5]">
                        {t('settings.autoRestoreLabel', 'Automatically restore running terminals on startup')}
                      </div>
                      <div className="text-[11px] text-[#8a8a90]">
                        {t(
                          'settings.autoRestoreDesc',
                          'Re-attach active ConPTY processes running on the Go daemon to their respective Workspaces',
                        )}
                      </div>
                    </div>
                    <input
                      type="checkbox"
                      checked={settings.restoreRunningTerminalsOnLoad}
                      onChange={(e) => updateField('restoreRunningTerminalsOnLoad', e.target.checked)}
                      className="w-4 h-4 accent-[#f0f0f0] rounded cursor-pointer"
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
                    <h3 className="text-sm font-semibold text-[#f0f0f0]">
                      {t('settings.terminalTitle', 'Terminal & Appearance')}
                    </h3>
                    <p className="text-[#8a8a90] text-[11px] mt-0.5">
                      {t(
                        'settings.terminalSubtitle',
                        'Customize font size, font family, cursor style, and scrollback buffer (applied immediately to open terminals).',
                      )}
                    </p>
                  </div>
                  <button
                    onClick={handleResetDefaults}
                    className="px-2.5 py-1 rounded-lg border border-white/[0.08] hover:bg-white/[0.06] text-[#a3a3a3] hover:text-[#f0f0f0] flex items-center gap-1 cursor-pointer"
                  >
                    <RotateCcw className="w-3 h-3" /> {t('common.reset', 'Reset')}
                  </button>
                </div>

                <div className="space-y-4 divide-y divide-white/[0.06]">
                  {/* Font Size */}
                  <div className="pt-3 flex items-center justify-between gap-4">
                    <div>
                      <div className="font-medium text-[#e5e5e5]">
                        {t('settings.fontSizeLabel', 'Terminal Font Size')}
                      </div>
                      <div className="text-[11px] text-[#8a8a90]">
                        {t('settings.fontSizeDesc', 'From 8px to 28px (supports 0.5px steps)')}
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        onClick={() => updateField('fontSize', Math.max(8, settings.fontSize - 0.5))}
                        className="px-2.5 py-1 rounded bg-white/[0.06] hover:bg-white/[0.11] text-[#e5e5e5] font-mono cursor-pointer"
                      >
                        -
                      </button>
                      <span className="w-14 text-center font-mono text-[#f0f0f0] font-semibold">
                        {settings.fontSize}px
                      </span>
                      <button
                        onClick={() => updateField('fontSize', Math.min(28, settings.fontSize + 0.5))}
                        className="px-2.5 py-1 rounded bg-white/[0.06] hover:bg-white/[0.11] text-[#e5e5e5] font-mono cursor-pointer"
                      >
                        +
                      </button>
                    </div>
                  </div>

                  {/* Font Family */}
                  <div className="pt-4 flex items-center justify-between gap-4">
                    <div>
                      <div className="font-medium text-[#e5e5e5]">
                        {t('settings.fontFamilyLabel', 'Font Family')}
                      </div>
                      <div className="text-[11px] text-[#8a8a90]">
                        {t('settings.fontFamilyDesc', 'Monospace typeface rendered in the xterm.js WebGL canvas')}
                      </div>
                    </div>
                    <select
                      value={settings.fontFamily}
                      onChange={(e) => updateField('fontFamily', e.target.value)}
                      className="px-3 py-1.5 rounded-lg bg-[#0e0e10] border border-white/[0.08] text-[#e5e5e5] max-w-xs"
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
                      <div className="font-medium text-[#e5e5e5]">
                        {t('settings.cursorStyleLabel', 'Cursor Style')}
                      </div>
                      <div className="text-[11px] text-[#8a8a90]">
                        {t('settings.cursorStyleDesc', 'Cursor shape inside the terminal')}
                      </div>
                    </div>
                    <div className="flex gap-1.5">
                      {(['block', 'bar', 'underline'] as CursorStyleType[]).map((cs) => (
                        <button
                          key={cs}
                          onClick={() => updateField('cursorStyle', cs)}
                          className={`px-3 py-1 rounded-lg border capitalize cursor-pointer ${
                            settings.cursorStyle === cs
                              ? 'bg-[#252529] border-white/[0.2] text-[#f0f0f0] font-medium'
                              : 'bg-[#0e0e10] border-white/[0.07] text-[#8a8a90] hover:text-[#e5e5e5]'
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
                      <div className="font-medium text-[#e5e5e5]">
                        {t('settings.cursorBlinkLabel', 'Cursor Blink')}
                      </div>
                      <div className="text-[11px] text-[#8a8a90]">
                        {t('settings.cursorBlinkDesc', 'Enable blinking animation for the terminal cursor')}
                      </div>
                    </div>
                    <input
                      type="checkbox"
                      checked={settings.cursorBlink}
                      onChange={(e) => updateField('cursorBlink', e.target.checked)}
                      className="w-4 h-4 accent-[#f0f0f0] rounded cursor-pointer"
                    />
                  </div>

                  {/* Scrollback Desktop */}
                  <div className="pt-4 flex items-center justify-between gap-4">
                    <div>
                      <div className="font-medium text-[#e5e5e5]">
                        {t('settings.scrollbackLabel', 'Scrollback Buffer')}
                      </div>
                      <div className="text-[11px] text-[#8a8a90]">
                        {t('settings.scrollbackDesc', 'Maximum lines retained per desktop terminal tab')}
                      </div>
                    </div>
                    <select
                      value={settings.scrollbackDesktop}
                      onChange={(e) => updateField('scrollbackDesktop', Number(e.target.value))}
                      className="px-3 py-1.5 rounded-lg bg-[#0e0e10] border border-white/[0.08] text-[#e5e5e5] font-mono"
                    >
                      <option value={2500}>{t('settings.linesCount', '2,500 lines', { count: '2,500' })}</option>
                      <option value={5000}>{t('settings.linesDefault', '5,000 lines (Default)', { count: '5,000' })}</option>
                      <option value={10000}>{t('settings.linesCount', '10,000 lines', { count: '10,000' })}</option>
                      <option value={20000}>{t('settings.linesCount', '20,000 lines', { count: '20,000' })}</option>
                    </select>
                  </div>
                </div>
              </div>
            )}

            {/* TAB 3: ACCOUNTS & PROVIDERS */}
            {tab === 'accounts' && (
              <div className="space-y-4 max-w-2xl">
                <div>
                  <h3 className="text-sm font-semibold text-[#f0f0f0]">
                    {t('settings.accountsTitle', 'Accounts & AI Providers')}
                  </h3>
                  <p className="text-[#8a8a90] text-[11px] mt-0.5">
                    {t(
                      'settings.accountsSubtitle',
                      'Manage multiple OpenAI Codex CLI accounts (isolated via separate CODEX_HOME directories) and inspect Google Antigravity CLI.',
                    )}
                  </p>
                </div>
                <div className="rounded-xl border border-white/[0.07] bg-[#101012] overflow-hidden">
                  <AccountsPanel
                    onOpenTerminal={(t) => {
                      onOpenTerminal(t);
                      onClose();
                    }}
                  />
                </div>
              </div>
            )}

            {/* TAB 4: USAGE & RATE LIMITS */}
            {tab === 'usage' && (
              <div className="space-y-4 max-w-3xl">
                <div>
                  <h3 className="text-sm font-semibold text-[#f0f0f0]">
                    {t('settings.usageTitle', 'Usage, Plan Rate Limits & Token Analytics')}
                  </h3>
                  <p className="text-[#8a8a90] text-[11px] mt-0.5">
                    {t(
                      'settings.usageSubtitle',
                      'Monitor 5-hour and weekly rate limits across Codex accounts, Antigravity (AGY) quota pools, and detailed token/cost analytics.',
                    )}
                  </p>
                </div>
                <div className="rounded-xl border border-white/[0.07] bg-[#101012] overflow-hidden">
                  <UsagePanel />
                </div>
              </div>
            )}

            {/* TAB 5: MOBILE REMOTE & PAIRING */}
            {tab === 'remote' && (
              <div className="space-y-4 max-w-2xl">
                <div>
                  <h3 className="text-sm font-semibold text-[#f0f0f0]">
                    {t('settings.remoteTitle', 'Mobile Remote & Device Pairing')}
                  </h3>
                  <p className="text-[#8a8a90] text-[11px] mt-0.5">
                    {t(
                      'settings.remoteSubtitle',
                      'Generate a one-time 6-digit pairing code to control terminals from your phone over LAN or Tailscale.',
                    )}
                  </p>
                </div>
                <div className="rounded-xl border border-white/[0.07] bg-[#101012] overflow-hidden">
                  <RemotePanel />
                </div>
              </div>
            )}

            {/* TAB 6: KEYBOARD SHORTCUTS */}
            {tab === 'shortcuts' && (
              <div className="space-y-4 max-w-2xl">
                <div>
                  <h3 className="text-sm font-semibold text-[#f0f0f0]">
                    {t('settings.shortcutsTitle', 'Keyboard Shortcuts')}
                  </h3>
                  <p className="text-[#8a8a90] text-[11px] mt-0.5">
                    {t(
                      'settings.shortcutsSubtitle',
                      'All shortcuts use Ctrl+Shift or Alt modifiers so they never conflict with keybindings inside TUI agents or shells.',
                    )}
                  </p>
                </div>

                <div className="divide-y divide-white/[0.06] rounded-xl border border-white/[0.07] bg-[#101012] overflow-hidden">
                  {SHORTCUT_ITEMS.map((item) => (
                    <div key={item.keys} className="flex items-center justify-between px-4 py-2.5">
                      <span className="text-[#c4c4c4]">{t(item.descKey, item.defaultDesc)}</span>
                      <kbd className="px-2 py-1 rounded-md bg-white/[0.06] border border-white/[0.08] text-[#e5e5e5] font-mono text-[11px] shrink-0">
                        {item.keys}
                      </kbd>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* TAB 7: DAEMON & SYSTEM */}
            {tab === 'daemon' && (
              <div className="space-y-6 max-w-2xl">
                <div>
                  <h3 className="text-sm font-semibold text-[#f0f0f0]">
                    {t('settings.daemonTitle', 'Go ConPTY Daemon & System Info')}
                  </h3>
                  <p className="text-[#8a8a90] text-[11px] mt-0.5">
                    {t(
                      'settings.daemonSubtitle',
                      'Background daemon process managing Windows ConPTY sessions, Job Objects, and the SQLite FTS5 history indexer.',
                    )}
                  </p>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div className="p-3.5 rounded-xl border border-white/[0.07] bg-[#101012] space-y-1">
                    <div className="text-[10px] uppercase text-[#737373]">
                      {t('settings.daemonStatus', 'Daemon Status')}
                    </div>
                    <div className="text-sm font-semibold text-[#f0f0f0] flex items-center gap-1.5">
                      <span className="w-2 h-2 rounded-full bg-emerald-400" />
                      {healthQ.data?.status === 'ok' ? `Online (v${healthQ.data.version})` : 'Connecting...'}
                    </div>
                  </div>
                  <div className="p-3.5 rounded-xl border border-white/[0.07] bg-[#101012] space-y-1">
                    <div className="text-[10px] uppercase text-[#737373]">
                      {t('settings.activeProcesses', 'Active ConPTY Processes')}
                    </div>
                    <div className="text-sm font-semibold text-[#f0f0f0] font-mono">
                      {t('settings.processCount', '{{count}} processes', {
                        count: healthQ.data?.active_terminals ?? 0,
                      })}
                    </div>
                  </div>
                  <div className="p-3.5 rounded-xl border border-white/[0.07] bg-[#101012] space-y-1">
                    <div className="text-[10px] uppercase text-[#737373]">
                      {t('settings.uptime', 'Uptime')}
                    </div>
                    <div className="text-sm font-semibold text-[#f0f0f0] font-mono">
                      {healthQ.data ? `${Math.floor(healthQ.data.uptime_sec / 60)}m ${healthQ.data.uptime_sec % 60}s` : '—'}
                    </div>
                  </div>
                </div>

                <div className="p-4 rounded-xl border border-white/[0.07] bg-[#101012] space-y-2">
                  <div className="font-medium text-[#e5e5e5]">
                    {t('settings.detectedProviders', 'Detected AI Providers')}
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                    <div className="p-3 rounded-lg border border-white/[0.06] bg-[#161619] space-y-1">
                      <div className="font-semibold text-[#f0f0f0] flex items-center gap-1.5">
                        <OpenAIIcon className="w-3.5 h-3.5 text-[#f0f0f0]" />
                        <span>OpenAI Codex CLI</span>
                      </div>
                      <div className="text-[11px] font-mono text-[#c4c4c4]">
                        {capQ.data?.codex.installed ? capQ.data.codex.version : t('settings.notInstalled', 'Not installed')}
                      </div>
                      <div className="text-[10px] text-[#737373]">{capQ.data?.codex.notes}</div>
                    </div>
                    <div className="p-3 rounded-lg border border-white/[0.06] bg-[#161619] space-y-1">
                      <div className="font-semibold text-[#f0f0f0] flex items-center gap-1.5">
                        <AntigravityIcon className="w-3.5 h-3.5" />
                        <span>Google Antigravity (AGY)</span>
                      </div>
                      <div className="text-[11px] font-mono text-[#c4c4c4]">
                        {capQ.data?.antigravity.installed
                          ? capQ.data.antigravity.version
                          : t('settings.notInstalled', 'Not installed')}
                      </div>
                      <div className="text-[10px] text-[#737373]">{capQ.data?.antigravity.notes}</div>
                    </div>
                  </div>
                </div>

                <div className="p-4 rounded-xl border border-red-900/40 bg-red-950/15 flex items-center justify-between gap-4">
                  <div>
                    <div className="font-semibold text-red-300">
                      {t('settings.shutdownDaemonTitle', 'Shutdown Go Daemon')}
                    </div>
                    <div className="text-[11px] text-[#8a8a90]">
                      {t(
                        'settings.shutdownDaemonDesc',
                        'Terminate all running background ConPTY / Job Object processes and stop the daemon server.',
                      )}
                    </div>
                  </div>
                  <button
                    onClick={onStopDaemon}
                    className="px-3.5 py-2 rounded-lg bg-red-600/90 hover:bg-red-500 text-white font-semibold flex items-center gap-1.5 shrink-0 cursor-pointer"
                  >
                    <Power className="w-3.5 h-3.5" /> {t('app.stopDaemonBtn', 'Stop Daemon')}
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
