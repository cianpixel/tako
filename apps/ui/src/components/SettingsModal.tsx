import React, { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, Project, TerminalInfo } from '../api/client';
import { AccountsPanel } from './AccountsPanel';
import { AntigravityIcon, OpenAIIcon } from './ProviderIcons';
import { RemotePanel } from './RemotePanel';
import { TakoSelect } from './TakoSelect';
import { UsagePanel } from './UsagePanel';
import { SUPPORTED_LANGUAGES, UILanguage, useTranslation } from '../i18n';
import {
  AgentId,
  AgentLaunchConfig,
  AgentPermissionMode,
  buildEffectiveAgentCommand,
  CursorStyleType,
  DEFAULT_SETTINGS,
  DefaultLaunchAgent,
  DefaultShellType,
  loadSettings,
  NotificationSettings,
  NotificationSoundPreset,
  saveSettings,
  TakoSettings,
} from '../utils/settings';
import {
  getDesktopNotificationPermission,
  notificationStore,
  playNotificationSound,
  requestDesktopNotificationPermission,
} from '../utils/notifications';
import {
  AlertTriangle,
  BarChart3,
  Bell,
  Bot,
  Check,
  ChevronRight,
  Globe,
  Keyboard,
  Layers,
  Power,
  RefreshCw,
  RotateCcw,
  Server,
  Settings,
  Smartphone,
  Terminal as TerminalIcon,
  Users,
  Volume2,
  X,
} from 'lucide-react';

export type SettingsTabId =
  | 'general'
  | 'agents'
  | 'terminal'
  | 'notifications'
  | 'accounts'
  | 'usage'
  | 'remote'
  | 'shortcuts'
  | 'daemon';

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
    label: 'Cascadia Mono (Default)',
    value:
      '"Cascadia Mono", Consolas, "DejaVu Sans Mono", "Liberation Mono", "Tako Nerd Font Symbols", monospace',
  },
  {
    label: 'Cascadia Code',
    value: '"Cascadia Code", "Cascadia Mono", Consolas, "Tako Nerd Font Symbols", monospace',
  },
  {
    label: 'JetBrains Mono',
    value: '"JetBrains Mono", "Cascadia Mono", Consolas, "Tako Nerd Font Symbols", monospace',
  },
  {
    label: 'Fira Code',
    value: '"Fira Code", "Cascadia Mono", Consolas, "Tako Nerd Font Symbols", monospace',
  },
  {
    label: 'Consolas (Windows Classic)',
    value: 'Consolas, "Courier New", "Tako Nerd Font Symbols", monospace',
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
  const [expandedAgentId, setExpandedAgentId] = useState<AgentId | null>(null);
  const [notifPerm, setNotifPerm] = useState<NotificationPermission | 'unsupported'>(() =>
    getDesktopNotificationPermission(),
  );

  const healthQ = useQuery({ queryKey: ['health'], queryFn: api.health, enabled: open });
  const capQ = useQuery({ queryKey: ['capabilities'], queryFn: api.capabilities, enabled: open });
  const accountsQ = useQuery({ queryKey: ['accounts'], queryFn: api.listAccounts, enabled: open });

  useEffect(() => {
    if (open) {
      setTab(initialTab);
      setSettings(loadSettings());
      setNotifPerm(getDesktopNotificationPermission());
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

  const updateAgentConfig = (agentId: AgentId, patch: Partial<AgentLaunchConfig>) => {
    const nextConfigs: Record<AgentId, AgentLaunchConfig> = {
      ...settings.agentConfigs,
      [agentId]: {
        ...settings.agentConfigs[agentId],
        ...patch,
      },
    };
    updateField('agentConfigs', nextConfigs);
  };

  const updateNotifications = (patch: Partial<NotificationSettings>) => {
    updateField('notifications', {
      ...settings.notifications,
      ...patch,
    });
  };

  const navItems: { id: SettingsTabId; label: string; mobileLabel: string; icon: React.ReactNode }[] = [
    { id: 'general', label: t('settings.navGeneral', 'General & Workspace'), mobileLabel: t('settings.navGeneralShort', 'General'), icon: <Layers className="w-3.5 h-3.5" /> },
    { id: 'agents', label: t('settings.navAgents', 'Agents'), mobileLabel: t('settings.navAgents', 'Agents'), icon: <Bot className="w-3.5 h-3.5" /> },
    { id: 'terminal', label: t('settings.navTerminal', 'Terminal & Appearance'), mobileLabel: t('settings.navTerminalShort', 'Terminal'), icon: <TerminalIcon className="w-3.5 h-3.5" /> },
    { id: 'notifications', label: t('settings.navNotifications', 'Notifications'), mobileLabel: t('settings.navNotificationsShort', 'Alerts'), icon: <Bell className="w-3.5 h-3.5" /> },
    { id: 'accounts', label: t('settings.navAccounts', 'Accounts & Providers'), mobileLabel: t('settings.navAccountsShort', 'Accounts'), icon: <Users className="w-3.5 h-3.5" /> },
    { id: 'usage', label: t('settings.navUsage', 'Usage & Rate Limits'), mobileLabel: t('settings.navUsageShort', 'Usage'), icon: <BarChart3 className="w-3.5 h-3.5" /> },
    { id: 'remote', label: t('settings.navRemote', 'Mobile Remote & Pairing'), mobileLabel: t('settings.navRemoteShort', 'Remote'), icon: <Smartphone className="w-3.5 h-3.5" /> },
    { id: 'shortcuts', label: t('settings.navShortcuts', 'Keyboard Shortcuts'), mobileLabel: t('settings.navShortcutsShort', 'Shortcuts'), icon: <Keyboard className="w-3.5 h-3.5" /> },
    { id: 'daemon', label: t('settings.navDaemon', 'Daemon & System'), mobileLabel: t('settings.navDaemonShort', 'Daemon'), icon: <Server className="w-3.5 h-3.5" /> },
  ];

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center tako-backdrop p-0 md:p-6"
      onClick={onClose}
    >
      <div
        className="w-full h-dvh md:max-w-4xl md:h-[82vh] md:max-h-[680px] rounded-none md:rounded-[12px] border-0 md:border tako-dialog flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Top Modal Header */}
        <div className="min-h-12 shrink-0 flex items-center justify-between gap-2 px-3.5 md:px-5 py-2 border-b border-white/[0.07]">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="p-1.5 rounded-lg bg-white/[0.06] text-[#e5e5e5] border border-white/[0.08] shrink-0">
              <Settings className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h2 className="text-sm font-semibold text-[#f0f0f0] truncate">{t('settings.title', 'Settings')}</h2>
              <p className="hidden sm:block text-[11px] text-[#acacac] truncate">
                {t('settings.subtitle', 'Configure language, Workspace, Terminal, Accounts, Remote & Shortcuts')}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 md:gap-3 shrink-0">
            {savedToast && (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-white/[0.07] text-[#e5e5e5] border border-white/[0.1] text-[11px]">
                <Check className="w-3 h-3 text-emerald-400" /> {t('common.saved', 'Saved')}
              </span>
            )}
            <button
              onClick={onClose}
              aria-label={t('common.close', 'Close')}
              className="flex size-9 md:size-8 items-center justify-center rounded-lg text-[#acacac] hover:text-[#f0f0f0] hover:bg-white/[0.06] cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Body: Left Navigation Rail + Right Content Pane */}
        <div className="flex-1 min-h-0 flex flex-col md:flex-row">
          {/* Left Navigation (Compact scrollable pill bar on mobile, vertical rail on desktop) */}
          <nav className="md:w-56 shrink-0 border-b md:border-b-0 md:border-r border-white/[0.07] bg-[#141414] px-3 py-2 md:p-2.5 flex md:flex-col gap-1.5 md:gap-0.5 overflow-x-auto no-scrollbar">
            {navItems.map((item) => (
              <button
                key={item.id}
                onClick={() => setTab(item.id)}
                className={`flex items-center gap-1.5 md:gap-2.5 px-3 py-2 rounded-full md:rounded-lg text-xs font-medium transition-colors shrink-0 md:w-full text-left cursor-pointer ${
                  tab === item.id
                    ? 'bg-[#262626] text-[#f0f0f0] border border-white/[0.12] md:border-transparent'
                    : 'text-[#acacac] hover:text-[#e5e5e5] hover:bg-white/[0.04] border border-transparent'
                }`}
              >
                <span className={tab === item.id ? 'text-[#f0f0f0]' : 'text-[#737373]'}>{item.icon}</span>
                <span className="md:hidden whitespace-nowrap">{item.mobileLabel}</span>
                <span className="hidden md:inline truncate">{item.label}</span>
              </button>
            ))}
          </nav>

          {/* Right Content Area */}
          <div className="flex-1 min-h-0 overflow-y-auto p-4 md:p-6 pb-[max(1.5rem,env(safe-area-inset-bottom))] text-xs">
            {/* TAB 1: GENERAL & WORKSPACE */}
            {tab === 'general' && (
              <div className="space-y-6 max-w-2xl">
                <div>
                  <h3 className="text-sm font-semibold text-[#f0f0f0]">
                    {t('settings.generalTitle', 'General & Workspace')}
                  </h3>
                  <p className="text-[#acacac] text-[11px] mt-0.5">
                    {t(
                      'settings.generalSubtitle',
                      'Configure interface language, default behavior when creating new Git Worktrees, and terminal tab management.',
                    )}
                  </p>
                </div>

                <div className="space-y-4 divide-y divide-white/[0.06]">
                  {/* Interface Language */}
                  <div className="pt-3 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5 sm:gap-4">
                    <div className="min-w-0">
                      <div className="font-medium text-[#e5e5e5] flex items-center gap-1.5">
                        <Globe className="w-3.5 h-3.5 text-[#acacac] shrink-0" />
                        <span>{t('settings.languageLabel', 'Interface Language')}</span>
                      </div>
                      <div className="text-[11px] text-[#acacac] mt-0.5">
                        {t('settings.languageDesc', 'Display language used across all Tako menus, panels, and dialogs')}
                      </div>
                    </div>
                    <TakoSelect
                      value={settings.language}
                      onChange={(v) => updateField('language', v as UILanguage)}
                      align="right"
                      className="w-full sm:w-auto sm:min-w-[150px] rounded-lg bg-[#121212] border-white/[0.08]"
                      options={SUPPORTED_LANGUAGES.map((l) => ({ value: l.id, label: l.nativeLabel }))}
                    />
                  </div>

                  {/* Default Agent when creating new Workspace */}
                  <div className="pt-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5 sm:gap-4">
                    <div className="min-w-0">
                      <div className="font-medium text-[#e5e5e5]">
                        {t('settings.defaultAgentLabel', 'Default startup action for new Workspaces')}
                      </div>
                      <div className="text-[11px] text-[#acacac] mt-0.5">
                        {t('settings.defaultAgentDesc', 'Pre-selected terminal option in the New Workspace dialog')}
                      </div>
                    </div>
                    <TakoSelect
                      value={settings.defaultLaunchAgent}
                      onChange={(v) => updateField('defaultLaunchAgent', v as DefaultLaunchAgent)}
                      align="right"
                      className="w-full sm:w-auto sm:min-w-[220px] rounded-lg bg-[#121212] border-white/[0.08]"
                      options={[
                        { value: 'codex', label: t('settings.agentOptCodex', 'Codex CLI (AI Agent)') },
                        { value: 'shell', label: t('settings.agentOptShell', 'Blank Shell (PowerShell)') },
                        { value: 'none', label: t('settings.agentOptNone', 'Worktree only (Open Launchpad)') },
                      ]}
                    />
                  </div>

                  {/* Default Shell */}
                  <div className="pt-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5 sm:gap-4">
                    <div className="min-w-0">
                      <div className="font-medium text-[#e5e5e5]">
                        {t('settings.defaultShellLabel', 'Default Windows Shell')}
                      </div>
                      <div className="text-[11px] text-[#acacac] mt-0.5">
                        {t('settings.defaultShellDesc', 'Shell executable used when opening Blank Terminals on ConPTY')}
                      </div>
                    </div>
                    <TakoSelect
                      value={settings.defaultShell}
                      onChange={(v) => updateField('defaultShell', v as DefaultShellType)}
                      align="right"
                      mono
                      className="w-full sm:w-auto sm:min-w-[240px] rounded-lg bg-[#121212] border-white/[0.08]"
                      options={[
                        { value: 'powershell', label: 'Windows PowerShell (powershell.exe)' },
                        { value: 'pwsh', label: 'PowerShell 7 (pwsh.exe)' },
                        { value: 'cmd', label: 'Command Prompt (cmd.exe)' },
                      ]}
                    />
                  </div>

                  {/* Active Project Default Codex Account */}
                  {activeProject && (
                    <div className="pt-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5 sm:gap-4">
                      <div className="min-w-0">
                        <div className="font-medium text-[#e5e5e5] flex items-center gap-1.5">
                          <OpenAIIcon className="w-3.5 h-3.5 text-[#d4d4d4] shrink-0" />
                          <span className="break-words">
                            {t(
                              'settings.projectDefaultAccLabel',
                              'Default Codex Account for Project "{{project}}"',
                              { project: activeProject.name },
                            )}
                          </span>
                        </div>
                        <div className="text-[11px] text-[#acacac] mt-0.5">
                          {t(
                            'settings.projectDefaultAccDesc',
                            'Automatically binds this CODEX_HOME to all worktrees and Codex tabs in the current project',
                          )}
                        </div>
                      </div>
                      <TakoSelect
                        value={activeProject.default_codex_account_id ?? ''}
                        onChange={handleProjectDefaultAccount}
                        align="right"
                        className="w-full sm:w-auto sm:min-w-[210px] rounded-lg bg-[#121212] border-white/[0.1]"
                        options={[
                          { value: '', label: t('app.useGlobalDefault', '(Use Global Default)') },
                          ...codexAccounts.map((acc) => ({
                            value: acc.id,
                            label: `${acc.display_name} (${acc.status})`,
                          })),
                        ]}
                      />
                    </div>
                  )}

                  {/* Confirm before closing running tab */}
                  <div className="pt-4 flex items-center justify-between gap-4">
                    <div className="min-w-0">
                      <div className="font-medium text-[#e5e5e5]">
                        {t('settings.confirmCloseLabel', 'Confirm before closing a running tab')}
                      </div>
                      <div className="text-[11px] text-[#acacac] mt-0.5">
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
                      className="w-5 h-5 sm:w-4 sm:h-4 shrink-0 accent-[#f0f0f0] rounded cursor-pointer"
                    />
                  </div>

                  {/* Auto-restore running terminals on load */}
                  <div className="pt-4 flex items-center justify-between gap-4">
                    <div className="min-w-0">
                      <div className="font-medium text-[#e5e5e5]">
                        {t('settings.autoRestoreLabel', 'Automatically restore running terminals on startup')}
                      </div>
                      <div className="text-[11px] text-[#acacac] mt-0.5">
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
                      className="w-5 h-5 sm:w-4 sm:h-4 shrink-0 accent-[#f0f0f0] rounded cursor-pointer"
                    />
                  </div>

                  {/* Desktop Close Window Behavior */}
                  <div className="pt-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5 sm:gap-4">
                    <div className="min-w-0">
                      <div className="font-medium text-[#e5e5e5]">
                        {t('settings.closeBehaviorTitle', 'When closing desktop window')}
                      </div>
                      <div className="text-[11px] text-[#acacac] mt-0.5">
                        {t(
                          'settings.closeBehaviorDesc',
                          'Choose whether clicking × minimizes Tako to the System Tray (keeping agents & LAN active) or quits completely',
                        )}
                      </div>
                    </div>
                    <TakoSelect
                      value={settings.closeWindowBehavior}
                      onChange={(val) => updateField('closeWindowBehavior', val === 'quit' ? 'quit' : 'tray')}
                      options={[
                        { value: 'tray', label: t('settings.closeToTray', 'Minimize to System Tray') },
                        { value: 'quit', label: t('settings.closeAndQuit', 'Quit completely (Stop Daemon)') },
                      ]}
                      className="w-full sm:w-56"
                    />
                  </div>
                </div>
              </div>
            )}

            {/* TAB 2: AGENTS & PERMISSIONS */}
            {tab === 'agents' && (() => {
              const agentEntries: {
                id: AgentId;
                name: string;
                installed: boolean;
                version?: string;
                icon: React.ReactNode;
              }[] = [
                {
                  id: 'codex',
                  name: 'Codex',
                  installed: Boolean(capQ.data?.codex.installed),
                  version: capQ.data?.codex.version,
                  icon: <OpenAIIcon className="w-4 h-4 text-[#e5e5e5]" />,
                },
                {
                  id: 'antigravity',
                  name: 'Antigravity',
                  installed: Boolean(capQ.data?.antigravity.installed),
                  version: capQ.data?.antigravity.version,
                  icon: <AntigravityIcon className="w-4 h-4" />,
                },
              ];
              const detectedCount = agentEntries.filter((a) => a.installed).length;
              return (
                <div className="space-y-6 max-w-2xl">
                  {/* New agents: Permissions preset */}
                  <div className="space-y-3">
                    <div>
                      <h3 className="text-sm font-semibold text-[#f0f0f0]">
                        {t('settings.agentsNewTitle', 'New agents')}
                      </h3>
                      <p className="text-[#acacac] text-[11px] mt-0.5">
                        {t('settings.agentsNewSubtitle', 'Defaults for new agents launched on this machine.')}
                      </p>
                    </div>

                    <div className="rounded-xl border border-white/[0.08] bg-[#171717] p-3.5 space-y-2.5">
                      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5 sm:gap-3">
                        <div className="flex items-center gap-2.5">
                          <span className="text-xs font-medium text-[#f0f0f0]">
                            {t('settings.agentsPermissions', 'Permissions')}
                          </span>
                          {settings.agentPermissionMode === 'full-access' && (
                            <span className="inline-flex items-center gap-1 rounded-md bg-amber-500/10 border border-amber-500/25 px-1.5 py-0.5 text-[10px] font-medium text-amber-300">
                              <AlertTriangle className="size-3" />
                              <span>{t('settings.agentsFullAccessWarn', 'No prompts')}</span>
                            </span>
                          )}
                        </div>
                        <TakoSelect
                          value={settings.agentPermissionMode}
                          onChange={(v) => updateField('agentPermissionMode', v as AgentPermissionMode)}
                          className="w-full sm:w-auto sm:min-w-[230px]"
                          options={[
                            { value: 'default', label: t('settings.permDefault', 'Default (Ask before actions)') },
                            { value: 'auto-edit', label: t('settings.permAutoEdit', 'Auto-edit (Accept file edits)') },
                            { value: 'full-access', label: t('settings.permFullAccess', 'Full access (Skip approvals)') },
                          ]}
                        />
                      </div>
                      <p className="text-[11px] text-[#acacac]">
                        {t(
                          'settings.agentsPermissionsDesc',
                          'What every agent may do without asking. You can set one agent differently below.',
                        )}
                      </p>
                    </div>

                    {/* Agent Status Hooks toggle */}
                    <div className="rounded-xl border border-white/[0.08] bg-[#171717] p-3.5 flex items-center justify-between gap-4">
                      <div className="min-w-0">
                        <div className="text-xs font-medium text-[#f0f0f0]">
                          {t('settings.agentStatusHooksTitle', 'Agent status hooks')}
                        </div>
                        <p className="text-[11px] text-[#acacac] mt-0.5 leading-relaxed">
                          {t(
                            'settings.agentStatusHooksDesc',
                            'Sync instant working, permission, and done status via Codex lifecycle hooks. Turning this off removes Tako entries from hooks.json.',
                          )}
                        </p>
                      </div>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={settings.agentStatusHooksEnabled}
                        onClick={() => updateField('agentStatusHooksEnabled', !settings.agentStatusHooksEnabled)}
                        className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors cursor-pointer ${
                          settings.agentStatusHooksEnabled ? 'bg-emerald-500/80' : 'bg-white/[0.14]'
                        }`}
                      >
                        <span
                          className={`inline-block h-3.5 w-3.5 rounded-full bg-white transition-transform ${
                            settings.agentStatusHooksEnabled ? 'translate-x-4.5' : 'translate-x-0.5'
                          }`}
                        />
                      </button>
                    </div>
                  </div>

                  {/* Installed agents list */}
                  <div className="space-y-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <h3 className="text-sm font-semibold text-[#f0f0f0]">
                          {t('settings.agentsInstalled', 'Installed')}
                        </h3>
                        <span className="rounded-full bg-white/[0.07] border border-white/[0.08] px-2 py-0.5 text-[10.5px] font-medium text-[#acacac] tabular-nums">
                          {detectedCount} {t('settings.agentsDetected', 'detected')}
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => capQ.refetch()}
                        className="inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-[11px] text-[#acacac] hover:text-[#f0f0f0] hover:bg-white/[0.06] transition-colors cursor-pointer"
                      >
                        <RefreshCw className={`size-3 ${capQ.isFetching ? 'animate-spin' : ''}`} />
                        <span>{t('common.refresh', 'Refresh')}</span>
                      </button>
                    </div>

                    <div className="rounded-xl border border-white/[0.08] bg-[#171717] divide-y divide-white/[0.06] overflow-hidden">
                      {agentEntries.map((agent) => {
                        const cfg = settings.agentConfigs[agent.id];
                        const isDefault = settings.defaultAgentId === agent.id;
                        const isExpanded = expandedAgentId === agent.id;
                        const previewCmd = buildEffectiveAgentCommand(agent.id, settings);
                        return (
                          <div key={agent.id} className="transition-colors">
                            <div className="flex items-center justify-between gap-3 px-3.5 py-3 hover:bg-white/[0.02]">
                              <div className="flex items-center gap-3 min-w-0 flex-1">
                                <span className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-white/[0.05] border border-white/[0.07]">
                                  {agent.icon}
                                </span>
                                <div className="min-w-0 flex-1">
                                  <div className="flex items-center gap-2 flex-wrap">
                                    <span className="text-xs font-semibold text-[#f0f0f0]">{agent.name}</span>
                                    {isDefault && (
                                      <span className="rounded-md bg-white/[0.09] border border-white/[0.1] px-1.5 py-0 text-[10px] font-medium text-[#e5e5e5]">
                                        {t('accounts.default', 'Default')}
                                      </span>
                                    )}
                                    {agent.installed ? (
                                      agent.version && (
                                        <span className="text-[10px] font-mono text-[#737373]">{agent.version}</span>
                                      )
                                    ) : (
                                      <span className="rounded-md bg-white/[0.04] px-1.5 py-0 text-[10px] text-[#737373]">
                                        {t('accounts.notFound', 'Not found')}
                                      </span>
                                    )}
                                  </div>
                                  <div
                                    className="mt-0.5 truncate font-mono text-[11px] text-[#acacac]"
                                    title={previewCmd}
                                  >
                                    {previewCmd}
                                  </div>
                                </div>
                              </div>

                              <div className="flex items-center gap-2 shrink-0">
                                {!isDefault && (
                                  <button
                                    type="button"
                                    onClick={() => updateField('defaultAgentId', agent.id)}
                                    className="rounded-md px-2 py-1 text-[10.5px] text-[#acacac] hover:text-[#f0f0f0] hover:bg-white/[0.06] transition-colors cursor-pointer"
                                  >
                                    {t('accounts.setDefault', 'Set default')}
                                  </button>
                                )}

                                {/* Pill Enable/Disable Toggle */}
                                <button
                                  type="button"
                                  role="switch"
                                  aria-checked={cfg.enabled}
                                  title={
                                    cfg.enabled
                                      ? t('settings.agentEnabledTooltip', 'Enabled in launcher menu')
                                      : t('settings.agentDisabledTooltip', 'Hidden from launcher menu')
                                  }
                                  onClick={() => updateAgentConfig(agent.id, { enabled: !cfg.enabled })}
                                  className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors cursor-pointer ${
                                    cfg.enabled ? 'bg-[#f0f0f0]' : 'bg-white/[0.12]'
                                  }`}
                                >
                                  <span
                                    className={`inline-block size-3.5 rounded-full transition-transform ${
                                      cfg.enabled
                                        ? 'translate-x-[19px] bg-[#0a0a0a]'
                                        : 'translate-x-[3px] bg-[#acacac]'
                                    }`}
                                  />
                                </button>

                                <button
                                  type="button"
                                  onClick={() => setExpandedAgentId((prev) => (prev === agent.id ? null : agent.id))}
                                  title={t('settings.agentConfigure', 'Configure agent overrides')}
                                  className="p-1 rounded-md text-[#acacac] hover:text-[#f0f0f0] hover:bg-white/[0.08] transition-colors cursor-pointer"
                                >
                                  <ChevronRight
                                    className={`size-3.5 transition-transform ${isExpanded ? 'rotate-90' : ''}`}
                                  />
                                </button>
                              </div>
                            </div>

                            {isExpanded && (
                              <div className="border-t border-white/[0.06] bg-[#121212] px-3.5 sm:px-4 py-3 space-y-3">
                                <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5 sm:gap-4">
                                  <div className="min-w-0">
                                    <div className="text-[11.5px] font-medium text-[#e5e5e5]">
                                      {t('settings.agentPermOverride', 'Permission override')}
                                    </div>
                                    <div className="text-[10.5px] text-[#737373]">
                                      {t('settings.agentPermOverrideDesc', 'Override global permissions for this agent only')}
                                    </div>
                                  </div>
                                  <TakoSelect
                                    value={cfg.permissionOverride}
                                    onChange={(v) =>
                                      updateAgentConfig(agent.id, {
                                        permissionOverride: v as AgentPermissionMode | 'inherit',
                                      })
                                    }
                                    className="w-full sm:w-auto sm:min-w-[200px]"
                                    options={[
                                      { value: 'inherit', label: t('settings.permInherit', 'Inherit global default') },
                                      { value: 'default', label: t('settings.permDefault', 'Default (Ask before actions)') },
                                      { value: 'auto-edit', label: t('settings.permAutoEdit', 'Auto-edit (Accept file edits)') },
                                      { value: 'full-access', label: t('settings.permFullAccess', 'Full access (Skip approvals)') },
                                    ]}
                                  />
                                </div>

                                <div className="space-y-1">
                                  <label className="block text-[11.5px] font-medium text-[#e5e5e5]">
                                    {t('settings.agentExtraArgs', 'Extra CLI flags')}
                                  </label>
                                  <input
                                    value={cfg.extraArgs}
                                    onChange={(e) => updateAgentConfig(agent.id, { extraArgs: e.target.value })}
                                    placeholder={agent.id === 'codex' ? 'e.g. --search' : 'e.g. --effort high'}
                                    className="w-full h-9 sm:h-8 rounded-md bg-[#171717] border border-white/[0.09] px-2.5 font-mono text-[11.5px] text-[#f0f0f0] placeholder:text-[#525252] focus:outline-none focus:border-white/25"
                                  />
                                </div>
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                </div>
              );
            })()}

            {/* TAB 3: TERMINAL & APPEARANCE */}
            {tab === 'terminal' && (
              <div className="space-y-6 max-w-2xl">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <h3 className="text-sm font-semibold text-[#f0f0f0]">
                      {t('settings.terminalTitle', 'Terminal & Appearance')}
                    </h3>
                    <p className="text-[#acacac] text-[11px] mt-0.5">
                      {t(
                        'settings.terminalSubtitle',
                        'Customize font size, font family, cursor style, and scrollback buffer (applied immediately to open terminals).',
                      )}
                    </p>
                  </div>
                  <button
                    onClick={handleResetDefaults}
                    className="px-2.5 py-1.5 sm:py-1 rounded-lg border border-white/[0.08] hover:bg-white/[0.06] text-[#a3a3a3] hover:text-[#f0f0f0] flex items-center gap-1 shrink-0 cursor-pointer"
                  >
                    <RotateCcw className="w-3 h-3" /> {t('common.reset', 'Reset')}
                  </button>
                </div>

                <div className="space-y-4 divide-y divide-white/[0.06]">
                  {/* Font Size */}
                  <div className="pt-3 flex items-center justify-between gap-4">
                    <div className="min-w-0">
                      <div className="font-medium text-[#e5e5e5]">
                        {t('settings.fontSizeLabel', 'Terminal Font Size')}
                      </div>
                      <div className="text-[11px] text-[#acacac] mt-0.5">
                        {t('settings.fontSizeDesc', 'From 8px to 32px (supports 0.5px steps)')}
                      </div>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        onClick={() => updateField('fontSize', Math.max(8, settings.fontSize - 0.5))}
                        className="size-8 sm:size-auto sm:px-2.5 sm:py-1 flex items-center justify-center rounded-lg sm:rounded bg-white/[0.06] hover:bg-white/[0.11] text-[#e5e5e5] font-mono cursor-pointer"
                      >
                        -
                      </button>
                      <span className="w-12 sm:w-14 text-center font-mono text-[#f0f0f0] font-semibold">
                        {settings.fontSize}px
                      </span>
                      <button
                        onClick={() => updateField('fontSize', Math.min(32, settings.fontSize + 0.5))}
                        className="size-8 sm:size-auto sm:px-2.5 sm:py-1 flex items-center justify-center rounded-lg sm:rounded bg-white/[0.06] hover:bg-white/[0.11] text-[#e5e5e5] font-mono cursor-pointer"
                      >
                        +
                      </button>
                    </div>
                  </div>

                  {/* Sync Terminal Zoom to Global Settings */}
                  <div className="pt-4 flex items-center justify-between gap-4">
                    <div className="min-w-0">
                      <div className="font-medium text-[#e5e5e5]">
                        {t('settings.syncTerminalZoomLabel', 'Sync zoom to global setting')}
                      </div>
                      <div className="text-[11px] text-[#acacac] mt-0.5">
                        {t(
                          'settings.syncTerminalZoomDesc',
                          'When enabled, Ctrl+Scroll / Ctrl+± zoom updates the default font size for all tabs. Turn off to zoom only the active terminal.',
                        )}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        updateField('syncTerminalZoomToGlobal', !settings.syncTerminalZoomToGlobal)
                      }
                      className={`w-10 h-5 rounded-full transition-colors relative shrink-0 cursor-pointer ${
                        settings.syncTerminalZoomToGlobal ? 'bg-[#f0f0f0]' : 'bg-white/[0.12]'
                      }`}
                    >
                      <span
                        className={`block w-4 h-4 rounded-full transition-transform absolute top-0.5 ${
                          settings.syncTerminalZoomToGlobal
                            ? 'translate-x-5 bg-[#0a0a0a]'
                            : 'translate-x-0.5 bg-[#f0f0f0]'
                        }`}
                      />
                    </button>
                  </div>

                  {/* Font Family */}
                  <div className="pt-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5 sm:gap-4">
                    <div className="min-w-0">
                      <div className="font-medium text-[#e5e5e5]">
                        {t('settings.fontFamilyLabel', 'Font Family')}
                      </div>
                      <div className="text-[11px] text-[#acacac] mt-0.5">
                        {t('settings.fontFamilyDesc', 'Monospace typeface rendered in the xterm.js WebGL canvas')}
                      </div>
                    </div>
                    <TakoSelect
                      value={settings.fontFamily}
                      onChange={(v) => updateField('fontFamily', v)}
                      align="right"
                      className="w-full sm:w-auto sm:min-w-[220px] sm:max-w-xs rounded-lg bg-[#121212] border-white/[0.08]"
                      options={FONT_FAMILIES.map((f) => ({ value: f.value, label: f.label }))}
                    />
                  </div>

                  {/* Cursor Style */}
                  <div className="pt-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5 sm:gap-4">
                    <div className="min-w-0">
                      <div className="font-medium text-[#e5e5e5]">
                        {t('settings.cursorStyleLabel', 'Cursor Style')}
                      </div>
                      <div className="text-[11px] text-[#acacac] mt-0.5">
                        {t('settings.cursorStyleDesc', 'Cursor shape inside the terminal')}
                      </div>
                    </div>
                    <div className="grid grid-cols-3 sm:flex gap-1.5">
                      {(['block', 'bar', 'underline'] as CursorStyleType[]).map((cs) => (
                        <button
                          key={cs}
                          onClick={() => updateField('cursorStyle', cs)}
                          className={`px-3 py-2 sm:py-1 rounded-lg border capitalize cursor-pointer ${
                            settings.cursorStyle === cs
                              ? 'bg-[#262626] border-white/[0.2] text-[#f0f0f0] font-medium'
                              : 'bg-[#121212] border-white/[0.07] text-[#acacac] hover:text-[#e5e5e5]'
                          }`}
                        >
                          {cs}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Cursor Blink */}
                  <div className="pt-4 flex items-center justify-between gap-4">
                    <div className="min-w-0">
                      <div className="font-medium text-[#e5e5e5]">
                        {t('settings.cursorBlinkLabel', 'Cursor Blink')}
                      </div>
                      <div className="text-[11px] text-[#acacac] mt-0.5">
                        {t('settings.cursorBlinkDesc', 'Enable blinking animation for the terminal cursor')}
                      </div>
                    </div>
                    <input
                      type="checkbox"
                      checked={settings.cursorBlink}
                      onChange={(e) => updateField('cursorBlink', e.target.checked)}
                      className="w-5 h-5 sm:w-4 sm:h-4 shrink-0 accent-[#f0f0f0] rounded cursor-pointer"
                    />
                  </div>

                  {/* Scrollback Desktop */}
                  <div className="pt-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5 sm:gap-4">
                    <div className="min-w-0">
                      <div className="font-medium text-[#e5e5e5]">
                        {t('settings.scrollbackLabel', 'Scrollback Buffer')}
                      </div>
                      <div className="text-[11px] text-[#acacac] mt-0.5">
                        {t('settings.scrollbackDesc', 'Maximum lines retained per desktop terminal tab')}
                      </div>
                    </div>
                    <TakoSelect
                      value={String(settings.scrollbackDesktop)}
                      onChange={(v) => updateField('scrollbackDesktop', Number(v))}
                      align="right"
                      mono
                      className="w-full sm:w-auto sm:min-w-[180px] rounded-lg bg-[#121212] border-white/[0.08]"
                      options={[
                        { value: '2500', label: t('settings.linesCount', '2,500 lines', { count: '2,500' }) },
                        { value: '5000', label: t('settings.linesDefault', '5,000 lines (Default)', { count: '5,000' }) },
                        { value: '10000', label: t('settings.linesCount', '10,000 lines', { count: '10,000' }) },
                        { value: '20000', label: t('settings.linesCount', '20,000 lines', { count: '20,000' }) },
                      ]}
                    />
                  </div>
                </div>
              </div>
            )}

            {/* TAB 2.5: NOTIFICATIONS */}
            {tab === 'notifications' && (
              <div className="space-y-6 max-w-2xl">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-semibold text-[#f0f0f0]">
                      {t('settings.notificationsTitle', 'Notifications')}
                    </h3>
                    <p className="text-[#acacac] text-[11px] mt-0.5">
                      {t(
                        'settings.notificationsSubtitle',
                        'Get alerted when an agent finishes a task, needs approval, or hits an error.',
                      )}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      notificationStore.notify(
                        {
                          kind: 'done',
                          title: 'Tako — Test Notification',
                          body: 'Notifications are working! Click to dismiss or jump to a workspace.',
                          forceDeliver: true,
                        },
                        { settingsOverride: settings.notifications },
                      );
                    }}
                    className="px-2.5 py-1 rounded-md bg-white/[0.06] hover:bg-white/[0.12] border border-white/[0.1] text-[#f0f0f0] text-[11px] font-medium flex items-center gap-1.5 cursor-pointer"
                  >
                    <Bell className="w-3 h-3" />
                    <span>{t('settings.testNotification', 'Test notification')}</span>
                  </button>
                </div>

                <div className="space-y-4 divide-y divide-white/[0.06]">
                  {/* Master Toggle */}
                  <div className="pt-2 flex items-center justify-between gap-4">
                    <div className="min-w-0">
                      <div className="font-medium text-[#e5e5e5]">
                        {t('settings.notifEnabledLabel', 'Enable Notifications')}
                      </div>
                      <div className="text-[11px] text-[#acacac] mt-0.5">
                        {t('settings.notifEnabledDesc', 'Master switch for all agent alerts and sounds')}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => updateNotifications({ enabled: !settings.notifications.enabled })}
                      className={`w-10 h-5 rounded-full transition-colors relative shrink-0 cursor-pointer ${
                        settings.notifications.enabled ? 'bg-[#f0f0f0]' : 'bg-white/[0.12]'
                      }`}
                    >
                      <span
                        className={`block w-4 h-4 rounded-full transition-transform absolute top-0.5 ${
                          settings.notifications.enabled
                            ? 'translate-x-5 bg-[#0a0a0a]'
                            : 'translate-x-0.5 bg-[#f0f0f0]'
                        }`}
                      />
                    </button>
                  </div>

                  {/* Event Triggers */}
                  <div className={`pt-4 space-y-3 ${!settings.notifications.enabled ? 'opacity-45 pointer-events-none' : ''}`}>
                    <div className="text-[11px] font-semibold uppercase tracking-wider text-[#737373]">
                      {t('settings.notifTriggersHeading', 'Events')}
                    </div>

                    <label className="flex items-center justify-between gap-4 cursor-pointer">
                      <div className="min-w-0">
                        <div className="font-medium text-[#e5e5e5]">
                          {t('settings.notifDoneLabel', 'Agent task complete')}
                        </div>
                        <div className="text-[11px] text-[#acacac]">
                          {t('settings.notifDoneDesc', 'Notify when an agent finishes working and awaits your reply')}
                        </div>
                      </div>
                      <input
                        type="checkbox"
                        checked={settings.notifications.agentTaskComplete}
                        onChange={(e) => updateNotifications({ agentTaskComplete: e.target.checked })}
                        className="w-5 h-5 sm:w-4 sm:h-4 shrink-0 accent-[#f0f0f0] rounded cursor-pointer"
                      />
                    </label>

                    <label className="flex items-center justify-between gap-4 cursor-pointer">
                      <div className="min-w-0">
                        <div className="font-medium text-[#e5e5e5]">
                          {t('settings.notifNeedsInputLabel', 'Approval / input required')}
                        </div>
                        <div className="text-[11px] text-[#acacac]">
                          {t('settings.notifNeedsInputDesc', 'Notify when an agent pauses for permission or confirmation')}
                        </div>
                      </div>
                      <input
                        type="checkbox"
                        checked={settings.notifications.agentNeedsInput}
                        onChange={(e) => updateNotifications({ agentNeedsInput: e.target.checked })}
                        className="w-5 h-5 sm:w-4 sm:h-4 shrink-0 accent-[#f0f0f0] rounded cursor-pointer"
                      />
                    </label>

                    <label className="flex items-center justify-between gap-4 cursor-pointer">
                      <div className="min-w-0">
                        <div className="font-medium text-[#e5e5e5]">
                          {t('settings.notifFailedLabel', 'Agent error / failed')}
                        </div>
                        <div className="text-[11px] text-[#acacac]">
                          {t('settings.notifFailedDesc', 'Notify when an agent encounters a fatal error or exits unexpectedly')}
                        </div>
                      </div>
                      <input
                        type="checkbox"
                        checked={settings.notifications.agentFailed}
                        onChange={(e) => updateNotifications({ agentFailed: e.target.checked })}
                        className="w-5 h-5 sm:w-4 sm:h-4 shrink-0 accent-[#f0f0f0] rounded cursor-pointer"
                      />
                    </label>
                  </div>

                  {/* Delivery Channels */}
                  <div className={`pt-4 space-y-3 ${!settings.notifications.enabled ? 'opacity-45 pointer-events-none' : ''}`}>
                    <div className="text-[11px] font-semibold uppercase tracking-wider text-[#737373]">
                      {t('settings.notifDeliveryHeading', 'Delivery')}
                    </div>

                    <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="font-medium text-[#e5e5e5]">
                            {t('settings.notifDesktopLabel', 'OS desktop notifications')}
                          </span>
                          <span
                            className={`px-1.5 py-0 rounded text-[10px] border ${
                              notifPerm === 'granted'
                                ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/25'
                                : notifPerm === 'denied'
                                  ? 'bg-rose-500/15 text-rose-300 border-rose-500/25'
                                  : 'bg-white/[0.06] text-[#acacac] border-white/[0.08]'
                            }`}
                          >
                            {notifPerm}
                          </span>
                        </div>
                        <div className="text-[11px] text-[#acacac] mt-0.5">
                          {t('settings.notifDesktopDesc', 'Show native Windows / browser system notifications when Tako is in the background')}
                        </div>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        {notifPerm === 'default' && (
                          <button
                            type="button"
                            onClick={async () => {
                              const next = await requestDesktopNotificationPermission();
                              setNotifPerm(next);
                              if (next === 'granted') {
                                updateNotifications({ desktopNotifications: true });
                              }
                            }}
                            className="px-2.5 py-1 rounded-md bg-[#f0f0f0] hover:bg-white text-[#0a0a0a] text-[11px] font-medium cursor-pointer"
                          >
                            {t('settings.grantPermission', 'Allow')}
                          </button>
                        )}
                        <input
                          type="checkbox"
                          disabled={notifPerm === 'unsupported' || notifPerm === 'denied'}
                          checked={settings.notifications.desktopNotifications && notifPerm !== 'denied'}
                          onChange={async (e) => {
                            if (e.target.checked && notifPerm === 'default') {
                              const next = await requestDesktopNotificationPermission();
                              setNotifPerm(next);
                            }
                            updateNotifications({ desktopNotifications: e.target.checked });
                          }}
                          className="w-5 h-5 sm:w-4 sm:h-4 shrink-0 accent-[#f0f0f0] rounded cursor-pointer disabled:opacity-40"
                        />
                      </div>
                    </div>

                    <label className="flex items-center justify-between gap-4 cursor-pointer">
                      <div className="min-w-0">
                        <div className="font-medium text-[#e5e5e5]">
                          {t('settings.notifSuppressFocusedLabel', 'Suppress when viewing active tab')}
                        </div>
                        <div className="text-[11px] text-[#acacac]">
                          {t('settings.notifSuppressFocusedDesc', 'Skip toast, sound, and desktop alert if you are already focused on that exact terminal')}
                        </div>
                      </div>
                      <input
                        type="checkbox"
                        checked={settings.notifications.suppressWhenFocused}
                        onChange={(e) => updateNotifications({ suppressWhenFocused: e.target.checked })}
                        className="w-5 h-5 sm:w-4 sm:h-4 shrink-0 accent-[#f0f0f0] rounded cursor-pointer"
                      />
                    </label>
                  </div>

                  {/* Sound Settings */}
                  <div className={`pt-4 space-y-3 ${!settings.notifications.enabled ? 'opacity-45 pointer-events-none' : ''}`}>
                    <div className="text-[11px] font-semibold uppercase tracking-wider text-[#737373]">
                      {t('settings.notifSoundHeading', 'Sound')}
                    </div>

                    <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5 sm:gap-4">
                      <div className="min-w-0">
                        <div className="font-medium text-[#e5e5e5]">
                          {t('settings.notifSoundPresetLabel', 'Alert Sound')}
                        </div>
                        <div className="text-[11px] text-[#acacac] mt-0.5">
                          {t('settings.notifSoundPresetDesc', 'Use OS system sound by default, or choose a built-in tone')}
                        </div>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <TakoSelect
                          value={settings.notifications.sound}
                          onChange={(v) => {
                            const preset = v as NotificationSoundPreset;
                            updateNotifications({ sound: preset });
                            if (preset !== 'none' && preset !== 'system') {
                              playNotificationSound(preset, settings.notifications.soundVolume, 'done');
                            }
                          }}
                          align="right"
                          className="w-full sm:w-auto sm:min-w-[160px] rounded-lg bg-[#121212] border-white/[0.08]"
                          options={[
                            { value: 'system', label: t('settings.soundSystem', 'System (Default)') },
                            { value: 'two-tone', label: t('settings.soundTwoTone', 'Two-Tone') },
                            { value: 'bong', label: t('settings.soundBong', 'Bong') },
                            { value: 'thump', label: t('settings.soundThump', 'Thump') },
                            { value: 'blip', label: t('settings.soundBlip', 'Blip') },
                            { value: 'sonar', label: t('settings.soundSonar', 'Sonar') },
                            { value: 'blop', label: t('settings.soundBlop', 'Blop') },
                            { value: 'ding', label: t('settings.soundDing', 'Ding') },
                            { value: 'clack', label: t('settings.soundClack', 'Clack') },
                            { value: 'beep', label: t('settings.soundBeep', 'Beep') },
                            { value: 'none', label: t('settings.soundNone', 'None (Silent)') },
                          ]}
                        />
                        <button
                          type="button"
                          disabled={settings.notifications.sound === 'none' || settings.notifications.sound === 'system'}
                          onClick={() =>
                            playNotificationSound(
                              settings.notifications.sound,
                              settings.notifications.soundVolume,
                              'done',
                            )
                          }
                          title={t('settings.previewSound', 'Preview sound')}
                          className="p-2 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] disabled:opacity-40 text-[#e5e5e5] cursor-pointer"
                        >
                          <Volume2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>

                    {settings.notifications.sound !== 'none' && settings.notifications.sound !== 'system' && (
                      <div className="flex items-center justify-between gap-4">
                        <div className="text-xs text-[#acacac] shrink-0">
                          {t('settings.notifVolumeLabel', 'Volume')}
                        </div>
                        <div className="flex items-center gap-2.5 flex-1 max-w-xs">
                          <input
                            type="range"
                            min={0}
                            max={100}
                            step={5}
                            value={settings.notifications.soundVolume}
                            onChange={(e) =>
                              updateNotifications({ soundVolume: Number(e.target.value) })
                            }
                            className="flex-1 accent-[#f0f0f0] cursor-pointer"
                          />
                          <span className="w-9 text-right font-mono text-[11px] text-[#e5e5e5] tabular-nums">
                            {settings.notifications.soundVolume}%
                          </span>
                        </div>
                      </div>
                    )}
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
                  <p className="text-[#acacac] text-[11px] mt-0.5">
                    {t(
                      'settings.accountsSubtitle',
                      'Manage multiple OpenAI Codex CLI accounts (isolated via separate CODEX_HOME directories) and inspect Google Antigravity CLI.',
                    )}
                  </p>
                </div>
                <div className="rounded-xl border border-white/[0.07] bg-[#141414] overflow-hidden">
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
                  <p className="text-[#acacac] text-[11px] mt-0.5">
                    {t(
                      'settings.usageSubtitle',
                      'Monitor 5-hour and weekly rate limits across Codex accounts, Antigravity (AGY) quota pools, and detailed token/cost analytics.',
                    )}
                  </p>
                </div>
                <div className="rounded-xl border border-white/[0.07] bg-[#141414] overflow-hidden">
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
                  <p className="text-[#acacac] text-[11px] mt-0.5">
                    {t(
                      'settings.remoteSubtitle',
                      'Generate a one-time 6-digit pairing code to control terminals from your phone over LAN or Tailscale.',
                    )}
                  </p>
                </div>
                <div className="rounded-xl border border-white/[0.07] bg-[#141414] overflow-hidden">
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
                  <p className="text-[#acacac] text-[11px] mt-0.5">
                    {t(
                      'settings.shortcutsSubtitle',
                      'All shortcuts use Ctrl+Shift or Alt modifiers so they never conflict with keybindings inside TUI agents or shells.',
                    )}
                  </p>
                </div>

                <div className="divide-y divide-white/[0.06] rounded-xl border border-white/[0.07] bg-[#141414] overflow-hidden">
                  {SHORTCUT_ITEMS.map((item) => (
                    <div key={item.keys} className="flex flex-col sm:flex-row sm:items-center justify-between gap-1.5 sm:gap-4 px-3.5 sm:px-4 py-2.5">
                      <span className="text-[#c4c4c4]">{t(item.descKey, item.defaultDesc)}</span>
                      <kbd className="self-start sm:self-auto px-2 py-1 rounded-md bg-white/[0.06] border border-white/[0.08] text-[#e5e5e5] font-mono text-[11px] shrink-0">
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
                  <p className="text-[#acacac] text-[11px] mt-0.5">
                    {t(
                      'settings.daemonSubtitle',
                      'Background daemon process managing Windows ConPTY sessions, Job Objects, and the SQLite FTS5 history indexer.',
                    )}
                  </p>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div className="p-3.5 rounded-xl border border-white/[0.07] bg-[#141414] space-y-1">
                    <div className="text-[10px] uppercase text-[#737373]">
                      {t('settings.daemonStatus', 'Daemon Status')}
                    </div>
                    <div className="text-sm font-semibold text-[#f0f0f0] flex items-center gap-1.5">
                      <span className="w-2 h-2 rounded-full bg-emerald-400" />
                      {healthQ.data?.status === 'ok' ? `Online (v${healthQ.data.version})` : 'Connecting...'}
                    </div>
                  </div>
                  <div className="p-3.5 rounded-xl border border-white/[0.07] bg-[#141414] space-y-1">
                    <div className="text-[10px] uppercase text-[#737373]">
                      {t('settings.activeProcesses', 'Active ConPTY Processes')}
                    </div>
                    <div className="text-sm font-semibold text-[#f0f0f0] font-mono">
                      {t('settings.processCount', '{{count}} processes', {
                        count: healthQ.data?.active_terminals ?? 0,
                      })}
                    </div>
                  </div>
                  <div className="p-3.5 rounded-xl border border-white/[0.07] bg-[#141414] space-y-1">
                    <div className="text-[10px] uppercase text-[#737373]">
                      {t('settings.uptime', 'Uptime')}
                    </div>
                    <div className="text-sm font-semibold text-[#f0f0f0] font-mono">
                      {healthQ.data ? `${Math.floor(healthQ.data.uptime_sec / 60)}m ${healthQ.data.uptime_sec % 60}s` : '—'}
                    </div>
                  </div>
                </div>

                <div className="p-4 rounded-xl border border-white/[0.07] bg-[#141414] space-y-2">
                  <div className="font-medium text-[#e5e5e5]">
                    {t('settings.detectedProviders', 'Detected AI Providers')}
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                    <div className="p-3 rounded-lg border border-white/[0.06] bg-[#171717] space-y-1">
                      <div className="font-semibold text-[#f0f0f0] flex items-center gap-1.5">
                        <OpenAIIcon className="w-3.5 h-3.5 text-[#f0f0f0]" />
                        <span>OpenAI Codex CLI</span>
                      </div>
                      <div className="text-[11px] font-mono text-[#c4c4c4]">
                        {capQ.data?.codex.installed ? capQ.data.codex.version : t('settings.notInstalled', 'Not installed')}
                      </div>
                      <div className="text-[10px] text-[#737373]">{capQ.data?.codex.notes}</div>
                    </div>
                    <div className="p-3 rounded-lg border border-white/[0.06] bg-[#171717] space-y-1">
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

                <div className="p-3.5 sm:p-4 rounded-xl border border-red-900/40 bg-red-950/15 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 sm:gap-4">
                  <div className="min-w-0">
                    <div className="font-semibold text-red-300">
                      {t('settings.shutdownDaemonTitle', 'Shutdown Go Daemon')}
                    </div>
                    <div className="text-[11px] text-[#acacac] mt-0.5">
                      {t(
                        'settings.shutdownDaemonDesc',
                        'Terminate all running background ConPTY / Job Object processes and stop the daemon server.',
                      )}
                    </div>
                  </div>
                  <button
                    onClick={onStopDaemon}
                    className="w-full sm:w-auto justify-center px-3.5 py-2 rounded-lg bg-red-600/90 hover:bg-red-500 text-white font-semibold flex items-center gap-1.5 shrink-0 cursor-pointer"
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
