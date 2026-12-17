import { ModalSurface } from './overlays/RadixOverlays';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, Project, TerminalInfo } from '../api/client';
import { AccountsPanel } from './AccountsPanel';
import { AntigravityIcon, OpenAIIcon } from './ProviderIcons';
import { RemotePanel } from './RemotePanel';
import { MobileShortcutSettingsSection } from './MobileShortcutSettingsSection';
import { TakoSelect } from './TakoSelect';
import { UsagePanel } from './UsagePanel';
import { WorktreeSettingsSection } from './WorktreeSettingsSection';
import { loadProjectMetaMap, renderProjectIcon } from './WorkspaceTreePanel';
import { CustomAgentsSettings } from './CustomAgentsSettings';
import { formatUpdateSize, useUpdateStatus } from './UpdateCard';
import { showConfirm } from './AppDialog';
import { p2pSession } from '../p2p/p2pSession';
import { SUPPORTED_LANGUAGES, UILanguage, useTranslation } from '../i18n';
import { pullSyncedPrefs } from '../utils/syncedPrefs';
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
  usesMobileTerminalFont,
  NotificationSettings,
  NotificationSoundPreset,
  saveSettings,
  SourceControlAiAgent,
  SourceControlAiEffort,
  SourceControlAiSettings,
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
  ArrowLeft,
  BarChart3,
  Bell,
  Bot,
  Check,
  ChevronRight,
  Globe,
  House,
  FolderOpen,
  GitBranch,
  Keyboard,
  Layers,
  Power,
  RefreshCw,
  RotateCcw,
  Search,
  Server,
  Smartphone,
  Terminal as TerminalIcon,
  Users,
  UserCog,
  Volume2,
  X,
} from 'lucide-react';

export type SettingsTabId =
  | 'general'
  | 'workspace-folder'
  | 'git'
  | 'project'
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
  embedded?: boolean;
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
    defaultDesc: 'Open Settings',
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

interface SettingsSearchItem {
  projectId?: string;
  id: string;
  tab: SettingsTabId;
  title: string;
  keywords: string;
}

const SETTINGS_SEARCH_INDEX: readonly SettingsSearchItem[] = [
  { id: 'workspace-folder', tab: 'workspace-folder', title: 'Workspace folder', keywords: 'worktree directory folder path nest' },
  { id: 'git-base-refresh', tab: 'git', title: 'Keep local main up to date', keywords: 'git base branch refresh update' },
  { id: 'project-worktrees', tab: 'project', title: 'Worktree defaults', keywords: 'project repository base location directory override' },
  { id: 'lang', tab: 'general', title: 'Interface Language', keywords: 'language locale vietnamese english tiếng việt' },
  { id: 'startup', tab: 'general', title: 'Default startup action', keywords: 'workspace startup launch codex shell' },
  { id: 'shell', tab: 'general', title: 'Default Windows Shell', keywords: 'powershell pwsh cmd conpty shell' },
  { id: 'confirm-close', tab: 'general', title: 'Confirm before closing running tab', keywords: 'close tab confirm prompt' },
  { id: 'restore-tabs', tab: 'general', title: 'Restore running terminals on startup', keywords: 'restore startup terminals conpty' },
  { id: 'close-tray', tab: 'general', title: 'When closing desktop window', keywords: 'tray minimize quit close window' },
  { id: 'agent-perms', tab: 'agents', title: 'Agent Permissions', keywords: 'permissions auto-edit full-access approvals codex antigravity' },
  { id: 'agent-hooks', tab: 'agents', title: 'Agent status hooks', keywords: 'hooks status working done permission hooks.json' },
  { id: 'agent-list', tab: 'agents', title: 'Installed Agents', keywords: 'codex antigravity agy cli flags extra args' },
  { id: 'source-control-ai', tab: 'agents', title: 'Source Control AI', keywords: 'source control ai commit message sparkles codex antigravity prompt effort model' },
  { id: 'font-size', tab: 'terminal', title: 'Terminal Font Size', keywords: 'font size zoom text scale' },
  { id: 'zoom-sync', tab: 'terminal', title: 'Sync zoom to global setting', keywords: 'zoom ctrl wheel sync font size' },
  { id: 'font-family', tab: 'terminal', title: 'Font Family', keywords: 'cascadia jetbrains fira consolas monospace typeface' },
  { id: 'cursor', tab: 'terminal', title: 'Cursor Style & Blink', keywords: 'cursor block bar underline blink' },
  { id: 'scrollback', tab: 'terminal', title: 'Scrollback Buffer', keywords: 'scrollback lines history buffer' },
  { id: 'mobile-keys', tab: 'terminal', title: 'Mobile Key Bar & Custom Shortcuts', keywords: 'mobile keys accessory bar custom shortcuts combo macro reorder hide' },
  { id: 'notif-enable', tab: 'notifications', title: 'Enable Notifications', keywords: 'notifications alerts master toggle' },
  { id: 'notif-events', tab: 'notifications', title: 'Notification Events', keywords: 'task complete approval input failed error' },
  { id: 'notif-os', tab: 'notifications', title: 'OS Desktop Notifications', keywords: 'windows native toast banner desktop permission' },
  { id: 'notif-sound', tab: 'notifications', title: 'Alert Sound & Volume', keywords: 'sound audio volume system two-tone bong thump blip sonar blop ding clack beep silent' },
  { id: 'accounts', tab: 'accounts', title: 'Accounts & AI Providers', keywords: 'codex antigravity oauth login account home' },
  { id: 'usage', tab: 'usage', title: 'Usage & Rate Limits', keywords: 'usage quota tokens rate limit 5h weekly analytics' },
  { id: 'remote', tab: 'remote', title: 'Mobile Remote & Pairing', keywords: 'mobile phone pairing qr lan tailscale remote' },
  { id: 'shortcuts', tab: 'shortcuts', title: 'Keyboard Shortcuts', keywords: 'keyboard shortcuts hotkeys keybindings ctrl shift alt' },
  { id: 'daemon', tab: 'daemon', title: 'Go Daemon & System Info', keywords: 'daemon status uptime processes shutdown stop' },
];

/** Accessible flat pill switch used consistently across all boolean settings. */
const SettingSwitch: React.FC<{
  checked: boolean;
  disabled?: boolean;
  onChange: (next: boolean) => void;
  ariaLabel?: string;
}> = ({ checked, disabled = false, onChange, ariaLabel }) => (
  <button
    type="button"
    role="switch"
    aria-checked={checked}
    aria-label={ariaLabel}
    disabled={disabled}
    onClick={() => onChange(!checked)}
    className={`relative inline-flex h-[22px] w-10 shrink-0 items-center rounded-full border transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/30 ${
      checked
        ? 'bg-[#f0f0f0] border-[#f0f0f0]'
        : 'bg-white/[0.1] border-white/[0.08] hover:bg-white/[0.14]'
    }`}
  >
    <span
      className={`inline-block size-4 rounded-full shadow-xs transition-transform duration-150 ${
        checked ? 'translate-x-[21px] bg-[#141414]' : 'translate-x-[2px] bg-[#d4d4d4]'
      }`}
    />
  </button>
);

const SectionHeader: React.FC<{
  title: string;
  description: string;
  action?: React.ReactNode;
}> = ({ title, description, action }) => (
  <div className="flex flex-wrap items-start justify-between gap-4 pb-2">
    <div className="min-w-0 flex-1 space-y-1">
      <h2 className="text-xl md:text-2xl font-semibold tracking-tight leading-tight text-[#f0f0f0]">
        {title}
      </h2>
      <p className="text-[13px] leading-relaxed text-[#9a9a9a] max-w-2xl">{description}</p>
    </div>
    {action && <div className="shrink-0">{action}</div>}
  </div>
);

const SettingGroup: React.FC<{
  label?: string;
  rightAccessory?: React.ReactNode;
  disabled?: boolean;
  children: React.ReactNode;
}> = ({ label, rightAccessory, disabled = false, children }) => (
  <div className={`space-y-2 ${disabled ? 'opacity-45 pointer-events-none' : ''}`}>
    {(label || rightAccessory) && (
      <div className="flex items-center justify-between gap-2 px-1">
        {label ? (
          <div className="text-[13px] font-semibold text-[#d4d4d4]">
            {label}
          </div>
        ) : (
          <span />
        )}
        {rightAccessory}
      </div>
    )}
    <div className="divide-y divide-white/[0.06]">
      {children}
    </div>
  </div>
);

const SettingRow: React.FC<{
  title: React.ReactNode;
  description?: React.ReactNode;
  control: React.ReactNode;
  stackOnMobile?: boolean;
}> = ({ title, description, control, stackOnMobile = false }) => (
  <div
    className={`py-3 flex gap-4 ${
      stackOnMobile
        ? 'flex-col sm:flex-row sm:items-center sm:justify-between'
        : 'items-center justify-between'
    }`}
  >
    <div className="min-w-0 flex-1">
      <div data-settings-row-title className="text-[13px] font-medium text-[#f0f0f0] leading-snug">{title}</div>
      {description && (
        <div className="text-[11.5px] leading-relaxed text-[#9a9a9a] mt-0.5">{description}</div>
      )}
    </div>
    <div className={stackOnMobile ? 'w-full sm:w-auto shrink-0' : 'shrink-0'}>{control}</div>
  </div>
);

export const SettingsModal: React.FC<SettingsModalProps> = ({
  open,
  embedded = false,
  initialTab = 'general',
  activeProject,
  onClose,
  onOpenTerminal,
  onStopDaemon,
}) => {
  const qc = useQueryClient();
  const { t } = useTranslation();
  const [tab, setTab] = useState<SettingsTabId>(initialTab);
  const [selectedProjectId, setSelectedProjectId] = useState(activeProject?.id || '');
  const terminalFontKey = usesMobileTerminalFont() ? 'fontSizeMobile' : 'fontSize';
  const [settings, setSettings] = useState<TakoSettings>(() => loadSettings());
  const [savedToast, setSavedToast] = useState(false);
  const [expandedAgentId, setExpandedAgentId] = useState<AgentId | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchIndex, setSearchIndex] = useState(0);
  const [contentScrolled, setContentScrolled] = useState(false);
  const [projectMeta, setProjectMeta] = useState(loadProjectMetaMap);
  const searchTargetRef = useRef<string | null>(null);
  const [notifPerm, setNotifPerm] = useState<NotificationPermission | 'unsupported'>(() =>
    getDesktopNotificationPermission(),
  );
  const searchInputRef = useRef<HTMLInputElement>(null);
  const contentScrollRef = useRef<HTMLDivElement>(null);
  const savedTimerRef = useRef<number | null>(null);

  useEffect(() => {
    const refresh = () => setProjectMeta(loadProjectMetaMap());
    const onStorage = (event: StorageEvent) => { if (event.key === 'tako_project_ui_meta_v1') refresh(); };
    window.addEventListener('tako:project-meta-updated', refresh);
    window.addEventListener('storage', onStorage);
    return () => { window.removeEventListener('tako:project-meta-updated', refresh); window.removeEventListener('storage', onStorage); };
  }, []);

  const projectsQ = useQuery({ queryKey: ['projects'], queryFn: api.listProjects, enabled: open });
  const projects = projectsQ.data?.items ?? (activeProject ? [activeProject] : []);
  const selectedProject = projects.find(project => project.id === selectedProjectId) ?? projects.find(project => project.id === activeProject?.id) ?? projects[0];

  const healthQ = useQuery({ queryKey: ['health'], queryFn: api.health, enabled: open });
  const { release: updateQ, native: nativeUpdate, download: updateDownload, install: installUpdate, openRelease } = useUpdateStatus();
  const remoteState = p2pSession.getState();
  const remoteUpdate = remoteState.phase !== 'idle';
  const updateHost = remoteUpdate ? (remoteState.host?.name || remoteState.host?.hostname || 'remote computer') : 'this computer';
  const updateMarker = `tako_update_pending:${remoteState.host?.id || 'local'}`;
  const [linuxUpdateBusy, setLinuxUpdateBusy] = useState(false);
  const [linuxUpdateMessage, setLinuxUpdateMessage] = useState('');
  const [linuxProgress, setLinuxProgress] = useState<{percent: number; downloaded: number; total: number} | null>(null);
  useEffect(() => {
    if (!open) return;
    try { if (sessionStorage.getItem(updateMarker) === '1') { setLinuxUpdateBusy(true); setLinuxUpdateMessage(`Checking update status on ${updateHost}…`); } } catch { /* Storage may be unavailable. */ }
  }, [open, updateMarker, updateHost]);
  useEffect(() => {
    if (!linuxUpdateBusy) return;
    const timer = window.setInterval(() => {
      void api.linuxUpdateProgress().then((progress) => {
        if (progress.total && progress.downloaded !== undefined && progress.percent !== undefined) setLinuxProgress({percent: progress.percent, downloaded: progress.downloaded, total: progress.total});
        if (progress.status === 'finished' || progress.status === 'failed') {
          setLinuxUpdateMessage(progress.status === 'finished' ? `Update complete on ${updateHost}.` : `Update failed on ${updateHost}. Check web-update.log in the Tako data directory.`);
          setLinuxUpdateBusy(false);
          try { sessionStorage.removeItem(updateMarker); } catch { /* Storage may be unavailable. */ }
        }
      }).catch(() => { setLinuxUpdateMessage(`Connection to ${updateHost} is unavailable or update status could not be read. Reconnect to check.`); });
    }, 2500);
    return () => window.clearInterval(timer);
  }, [linuxUpdateBusy, updateMarker, updateHost]);
  const startLinuxUpdate = async () => {
    if (!await showConfirm({ title: `Update Tako on ${updateHost}?`, description: 'Tako will restart after the download. Active terminals on this computer will stop and the connection will temporarily close.', confirmLabel: 'Update and restart' })) return;
    setLinuxUpdateBusy(true);
    setLinuxProgress(null);
    setLinuxUpdateMessage('Starting update…');
    try {
      const result = await api.startLinuxUpdate();
      try { sessionStorage.setItem(updateMarker, '1'); } catch { /* Storage may be unavailable. */ }
      setLinuxUpdateMessage(`Update started. The daemon will restart after installation. If it does not return, check ${result.log}.`);
    } catch (error) {
      setLinuxUpdateMessage(error instanceof Error ? error.message : 'Could not start update.');
      setLinuxUpdateBusy(false);
    }
  };
  const updateDescription = (result: {
    data?: Awaited<ReturnType<typeof api.checkUpdate>>;
    isError: boolean;
    isFetched: boolean;
  }) => {
    if (result.isError) return t('update.failed', 'Could not check GitHub. Please try again.');
    if (result.data?.available) return t('update.available', 'Tako {{version}} is available', { version: result.data.latest_version ?? '' });
    if (result.data?.latest_version) return t('update.upToDate', 'Tako is up to date.');
    if (result.isFetched) return t('update.noRelease', 'No release found, or the repository is inaccessible.');
    return t('update.description', 'Check GitHub for a new release.');
  };
  const checkForUpdates = async () => {
    await updateQ.refetch();
  };
  const capQ = useQuery({ queryKey: ['capabilities'], queryFn: api.capabilities, enabled: open });
  const accountsQ = useQuery({ queryKey: ['accounts'], queryFn: api.listAccounts, enabled: open });

  useEffect(() => {
    if (!open) return;
    setTab(initialTab);
    setSelectedProjectId(activeProject?.id || '');
    setSettings(loadSettings());
    void pullSyncedPrefs().then(() => setSettings(loadSettings()));
    setNotifPerm(getDesktopNotificationPermission());
    setSearchQuery('');
    const onSettingsUpdated = () => setSettings(loadSettings());
    window.addEventListener('tako:settings-updated', onSettingsUpdated);
    return () => window.removeEventListener('tako:settings-updated', onSettingsUpdated);
  }, [open, initialTab]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || document.querySelector('[role="listbox"]')) return;
      if (embedded && e.key === 'Escape') { e.preventDefault(); if (searchQuery) setSearchQuery(''); else onClose(); return; }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        searchInputRef.current?.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose, searchQuery, embedded]);

  useEffect(() => {
    if (contentScrollRef.current) {
      contentScrollRef.current.scrollTop = 0;
    }
  }, [tab, selectedProject?.id]);

  useEffect(() => {
    const target = searchTargetRef.current;
    if (!target || searchQuery) return;
    const frame = requestAnimationFrame(() => {
      const root = contentScrollRef.current;
      if (!root) return;
      const nodes = root.querySelectorAll<HTMLElement>('h2, h3, label, [data-settings-row-title]');
      const found = Array.from(nodes).find(node => node.textContent?.trim().toLocaleLowerCase() === target.toLocaleLowerCase());
      if (found) found.scrollIntoView({ block: 'center', behavior: 'smooth' });
      searchTargetRef.current = null;
    });
    return () => cancelAnimationFrame(frame);
  }, [tab, selectedProject?.id, searchQuery]);

  useEffect(() => {
    return () => {
      if (savedTimerRef.current) window.clearTimeout(savedTimerRef.current);
    };
  }, []);

  const navGroups = useMemo<
    {
      id: string;
      title: string;
      items: { id: SettingsTabId; projectId?: string; label: string; mobileLabel: string; icon: React.ReactNode }[];
    }[]
  >(
    () => [
      {
        id: 'workspace',
        title: t('settings.groupWorkspace', 'Workspace'),
        items: [
          {
            id: 'general',
            label: t('settings.navGeneralShort', 'General'),
            mobileLabel: t('settings.navGeneralShort', 'General'),
            icon: <House className="size-4" />,
          },
          {
            id: 'workspace-folder',
            label: t('worktree.workspaceFolder', 'Workspace folder'),
            mobileLabel: t('worktree.workspaceFolder', 'Workspace folder'),
            icon: <FolderOpen className="size-4" />,
          },
          {
            id: 'git',
            label: t('settings.navGitReview', 'Git & review'),
            mobileLabel: t('worktree.gitTitle', 'Git'),
            icon: <GitBranch className="size-4" />,
          },
          {
            id: 'agents',
            label: t('settings.navAgents', 'Agents'),
            mobileLabel: t('settings.navAgents', 'Agents'),
            icon: <Bot className="size-4" />,
          },
          {
            id: 'terminal',
            label: t('settings.navTerminalShort', 'Terminal'),
            mobileLabel: t('settings.navTerminalShort', 'Terminal'),
            icon: <TerminalIcon className="size-4" />,
          },
        ],
      },
      {
        id: 'alerts-providers',
        title: t('settings.groupProviders', 'Alerts & Providers'),
        items: [
          {
            id: 'notifications',
            label: t('settings.navNotifications', 'Notifications'),
            mobileLabel: t('settings.navNotificationsShort', 'Alerts'),
            icon: <Bell className="size-4" />,
          },
          {
            id: 'accounts',
            label: t('settings.navProviderAccounts', 'AI Provider Accounts'),
            mobileLabel: t('settings.navAccountsShort', 'Accounts'),
            icon: <UserCog className="size-4" />,
          },
          {
            id: 'usage',
            label: t('settings.navUsageShort', 'Usage'),
            mobileLabel: t('settings.navUsageShort', 'Usage'),
            icon: <BarChart3 className="size-4" />,
          },
        ],
      },
      {
        id: 'system',
        title: t('settings.groupSystem', 'System'),
        items: [
          {
            id: 'remote',
            label: t('settings.navMobile', 'Mobile'),
            mobileLabel: t('settings.navMobile', 'Mobile'),
            icon: <Smartphone className="size-4" />,
          },
          {
            id: 'shortcuts',
            label: t('settings.navKeyboardShortcuts', 'Keyboard shortcuts'),
            mobileLabel: t('settings.navShortcutsShort', 'Shortcuts'),
            icon: <Keyboard className="size-4" />,
          },
          {
            id: 'daemon',
            label: t('settings.navDaemonShort', 'Daemon'),
            mobileLabel: t('settings.navDaemonShort', 'Daemon'),
            icon: <Server className="size-4" />,
          },
        ],
      },
      {id:'projects',title:t('sidebar.projectsHeader','Projects'),items:projects.map(project=>({id:'project' as SettingsTabId,projectId:project.id,label:project.name,mobileLabel:project.name,icon:renderProjectIcon(projectMeta[project.id]?.icon, false, project.name, projectMeta[project.id]?.customIcon)}))},
    ],
    [t, projects, projectMeta],
  );

  const orderedNavGroups = useMemo(() => {
    const items = navGroups.flatMap(group => group.items);
    const select = (...ids: SettingsTabId[]) => ids.flatMap(id => items.filter(item => item.id === id));
    return [
      {id:'top', title:'', items:select('general')},
      {id:'agents', title:t('settings.navAgents', 'Agents'), items:select('agents', 'accounts')},
      {id:'connections', title:t('settings.groupConnections', 'Connections'), items:select('remote')},
      {id:'workspace', title:t('settings.groupWorkspace', 'Workspace'), items:select('workspace-folder', 'terminal', 'git')},
      {id:'app', title:t('settings.groupApp', 'App'), items:select('notifications', 'shortcuts', 'daemon', 'usage')},
      {id:'projects', title:t('sidebar.projectsHeader', 'Projects'), items:select('project')},
    ];
  }, [navGroups, t]);
  const flatNavItems = useMemo(() => orderedNavGroups.flatMap((g) => g.items), [orderedNavGroups]);
  const activeNavItem = flatNavItems.find((i) => i.id === tab && (i.id !== 'project' || i.projectId === selectedProject?.id)) ?? flatNavItems[0];

  const searchResults = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return [];
    return [...SETTINGS_SEARCH_INDEX, ...projects.map(project => ({id:`project-${project.id}`,projectId:project.id,tab:'project' as SettingsTabId,title:project.name,keywords:`project worktree ${project.display_path}`}))].filter(
      (item) => item.tab !== 'project' || projects.length > 0,
    ).filter(
      (entry) => entry.title.toLowerCase().includes(q) || entry.keywords.toLowerCase().includes(q),
    ).sort((a,b) => {
      const score = (entry: SettingsSearchItem) => entry.title.toLowerCase() === q ? 0 : entry.title.toLowerCase().startsWith(q) ? 1 : entry.title.toLowerCase().includes(q) ? 2 : 3;
      return score(a) - score(b);
    });
  }, [searchQuery, projects]);


  const triggerSaved = () => {
    setSavedToast(true);
    if (savedTimerRef.current) window.clearTimeout(savedTimerRef.current);
    savedTimerRef.current = window.setTimeout(() => setSavedToast(false), 1400);
  };

  const updateField = <K extends keyof TakoSettings>(key: K, value: TakoSettings[K]) => {
    const next = saveSettings({ [key]: value });
    setSettings(next);
    triggerSaved();
  };

  const handleResetDefaults = () => {
    const next = saveSettings({
      fontSize: DEFAULT_SETTINGS.fontSize,
      fontSizeMobile: DEFAULT_SETTINGS.fontSizeMobile,
      fontFamily: DEFAULT_SETTINGS.fontFamily,
      syncTerminalZoomToGlobal: DEFAULT_SETTINGS.syncTerminalZoomToGlobal,
      terminalLinkClickBehavior: DEFAULT_SETTINGS.terminalLinkClickBehavior,
      terminalUrlMiddleClickBehavior: DEFAULT_SETTINGS.terminalUrlMiddleClickBehavior,
      cursorStyle: DEFAULT_SETTINGS.cursorStyle,
      cursorBlink: DEFAULT_SETTINGS.cursorBlink,
      scrollbackDesktop: DEFAULT_SETTINGS.scrollbackDesktop,
    });
    setSettings(next);
    triggerSaved();
  };

  const handleProjectDefaultAccount = async (accountId: string) => {
    if (!activeProject) return;
    await api.updateProject(activeProject.id, {
      default_codex_account_id: accountId === '' ? null : accountId,
    });
    qc.invalidateQueries({ queryKey: ['projects'] });
    qc.invalidateQueries({ queryKey: ['sessions'] });
    triggerSaved();
  };

  const codexAccounts = accountsQ.data?.items.filter((a) => a.provider === 'codex') ?? [];
  const agyAccounts = accountsQ.data?.items.filter((a) => a.provider === 'antigravity') ?? [];
  const activeAgyAccount = agyAccounts.find((a) => a.is_active);

  const handleActiveAgyAccount = async (accountId: string) => {
    if (!accountId || accountId === activeAgyAccount?.id) return;
    await api.switchAntigravityAccount(accountId);
    qc.invalidateQueries({ queryKey: ['accounts'] });
    qc.invalidateQueries({ queryKey: ['usage'] });
    triggerSaved();
  };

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

  const updateSourceControlAi = (patch: Partial<SourceControlAiSettings>) => {
    updateField('sourceControlAi', {
      ...settings.sourceControlAi,
      ...patch,
    });
  };

  const content = (
    <div data-overlay-motion="fullscreen"
      className={`${embedded ? 'absolute inset-0' : 'fixed inset-0 z-50'} flex flex-col md:flex-row bg-[#2a2a2a] text-[#f0f0f0] overflow-hidden select-none`}
      role={embedded ? 'region' : 'dialog'}
      aria-modal={embedded ? undefined : 'true'}
      aria-label={t('settings.title', 'Settings')}
    >
      {/* LEFT SIDEBAR (Desktop 268px rail, Mobile compact top bar) */}
      <aside aria-label={t('settings.title', 'Settings')} className="md:w-64 shrink-0 flex flex-col border-b md:border-b-0 border-white/[0.07] bg-[#2a2a2a]">
        {/* Top 48px Back bar — aligns cleanly with right header's 48px height */}
        <div className="h-12 shrink-0 flex items-center justify-between gap-2 px-3">
          <button
            type="button"
            onClick={onClose}
            className="inline-flex h-8 items-center gap-2 px-3 rounded-md text-sm font-medium text-[#acacac] hover:text-[#f0f0f0] hover:bg-white/[0.06] transition-colors cursor-pointer outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#737373] md:w-full"
          >
            <ArrowLeft className="size-4 shrink-0" />
            <span>{t('settings.backToApp', 'Back to app')}</span>
          </button>

          {/* Mobile Close + Saved indicator */}
          <div className="flex md:hidden items-center gap-2">
            {savedToast && (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-white/[0.07] text-[11px] text-[#e5e5e5]">
                <Check className="size-3 text-emerald-400" />
                {t('common.saved', 'Saved')}
              </span>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label={t('common.close', 'Close')}
              className="flex size-8 items-center justify-center rounded-lg text-[#acacac] hover:text-[#f0f0f0] hover:bg-white/[0.06] cursor-pointer"
            >
              <X className="size-4" />
            </button>
          </div>
        </div>

        {/* Search Settings input (Desktop) */}
        <div className="px-3 pt-1 pb-3">
          <div className="flex h-8 items-center gap-2 rounded-md border border-white/[0.15] bg-white/[0.045] px-3 focus-within:border-white/25 transition-colors">
            <Search className="size-4 text-[#acacac] shrink-0" />
            <input
              ref={searchInputRef}
              value={searchQuery}
              onChange={(e) => { setSearchQuery(e.target.value); setSearchIndex(0); }}
              role="combobox"
              aria-autocomplete="list"
              aria-label={t('settings.searchOrca', 'Search settings')}
              aria-expanded={Boolean(searchQuery.trim() && searchResults.length)}
              aria-controls="settings-search-results"
              aria-activedescendant={searchQuery.trim() && searchResults.length ? `settings-result-${Math.min(searchIndex, searchResults.length - 1)}` : undefined}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing) return;
                if (event.key === 'Escape' && searchQuery) { event.preventDefault(); event.stopPropagation(); setSearchQuery(''); return; }
                if (!searchResults.length) return;
                if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                  event.preventDefault();
                  setSearchIndex(index => (index + (event.key === 'ArrowDown' ? 1 : -1) + searchResults.length) % searchResults.length);
                } else if (event.key === 'Enter') {
                  event.preventDefault();
                  const result = searchResults[Math.min(searchIndex, searchResults.length - 1)];
                  searchTargetRef.current = result.title;
                  if (result.projectId) setSelectedProjectId(result.projectId);
                  setTab(result.tab);
                  setSearchQuery('');
                }
              }}
              placeholder={t('settings.searchOrca', 'Search settings')}
              className="flex-1 min-w-0 bg-transparent text-[13px] text-[#f0f0f0] placeholder:text-[#acacac] focus:outline-none"
            />
            {searchQuery && (
              <button
                type="button"
                aria-label={t('settings.clearSearch', 'Clear search')}
                onMouseDown={event => event.preventDefault()}
                onClick={() => { setSearchQuery(''); searchInputRef.current?.focus(); }}
                className="p-0.5 text-[#737373] hover:text-[#f0f0f0] cursor-pointer"
              >
                <X className="size-3" />
              </button>
            )}
          </div>
        </div>

        {/* Desktop Grouped Navigation or Search Results */}
        <div className={`${searchQuery.trim() ? 'block max-h-[40vh]' : 'hidden md:block'} md:max-h-none md:flex-1 min-h-0 overflow-y-auto px-3 pt-3 pb-4`}>
          {searchQuery.trim() ? (
            <div id="settings-search-results" role="listbox" className="space-y-1">
              {searchResults.length === 0 ? (
                <div className="px-2.5 py-6 text-center text-xs text-[#737373]">
                  {t('settings.noSearchResults', 'No matching settings')}
                </div>
              ) : (
                searchResults.map((res, index) => {
                  const targetNav = flatNavItems.find((i) => i.id === res.tab && (!res.projectId || i.projectId === res.projectId));
                  return (
                    <button
                      key={res.id}
                      id={`settings-result-${index}`}
                      role="option"
                      aria-selected={index === Math.min(searchIndex, searchResults.length - 1)}
                      type="button"
                      onClick={() => {
                        searchTargetRef.current = res.title;
                        if (res.projectId) setSelectedProjectId(res.projectId);
                        setTab(res.tab);
                        setSearchQuery('');
                      }}
                      className={`w-full flex items-center justify-between gap-2 rounded-md px-3 py-2 text-left text-[12.5px] text-[#e5e5e5] hover:bg-white/[0.06] transition-colors cursor-pointer ${index === Math.min(searchIndex, searchResults.length - 1) ? 'bg-white/[0.08]' : ''}`}
                    >
                      <span className="truncate font-medium">{res.title}</span>
                      <span className="shrink-0 text-[10.5px] text-[#737373]">
                        {targetNav?.label}
                      </span>
                    </button>
                  );
                })
              )}
            </div>
          ) : (
            <div className="space-y-5">
              {orderedNavGroups.map((group) => (
                <div key={group.id} data-settings-nav-group={group.id} className="space-y-1">
                  {group.title && <div className="px-3 text-xs font-medium text-[#f0f0f0]/65">
                    {group.title}
                  </div>}
                  {group.id === 'projects' && projectsQ.isPending && <p role="status" className="px-2.5 text-xs text-[#acacac]">{t('common.loading', 'Loading…')}</p>}
                  {group.id === 'projects' && projectsQ.error && <div className="px-2.5 text-xs"><p role="alert" className="text-rose-400">{projectsQ.error.message}</p><button type="button" onClick={() => void projectsQ.refetch()} className="wt-outline mt-2">{t('common.retry', 'Retry')}</button></div>}
                  {group.items.map((item) => {
                    const active = tab === item.id && (item.id !== 'project' || item.projectId === selectedProject?.id);
                    return (
                      <button
                        key={item.projectId || item.id}
                        type="button"
                        data-settings-project={item.projectId}
                        title={item.projectId ? projects.find(project => project.id === item.projectId)?.display_path : undefined}
                        aria-current={active ? 'page' : undefined}
                        onClick={() => { if (item.projectId) setSelectedProjectId(item.projectId); setTab(item.id); }}
                        className={`w-full flex min-h-8 items-center gap-2 rounded-md px-3 py-1 text-left text-[13px] leading-5 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#737373] ${
                          active
                            ? 'bg-[#353535] text-[#f0f0f0] font-medium'
                            : 'text-[#f0f0f0]/80 hover:bg-[#353535]/70 hover:text-[#f0f0f0]'
                        }`}
                      >
                        <span className={active ? 'text-[#f0f0f0]' : 'text-[#f0f0f0]/65'}>
                          {item.icon}
                        </span>
                        <span className="truncate">{item.label}</span>
                      </button>
                    );
                  })}
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Mobile Horizontal Pill Navigation */}
        <nav className={`${searchQuery.trim() ? 'hidden' : 'flex'} md:hidden items-center gap-1.5 px-3 pb-2 overflow-x-auto no-scrollbar`}>
          {flatNavItems.map((item) => {
            const active = tab === item.id && (item.id !== 'project' || item.projectId === selectedProject?.id);
            return (
              <button
                key={item.projectId || item.id}
                type="button"
                data-settings-project={item.projectId}
                title={item.projectId ? projects.find(project => project.id === item.projectId)?.display_path : undefined}
                aria-current={active ? 'page' : undefined}
                onClick={() => { if (item.projectId) setSelectedProjectId(item.projectId); setTab(item.id); }}
                className={`flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                  active
                    ? 'bg-white/[0.12] text-[#f0f0f0] border border-white/[0.14]'
                    : 'text-[#acacac] hover:text-[#f0f0f0] border border-transparent'
                }`}
              >
                <span className={active ? 'text-[#f0f0f0]' : 'text-[#737373]'}>{item.icon}</span>
                <span>{item.mobileLabel}</span>
              </button>
            );
          })}
        </nav>
      </aside>

      {/* RIGHT CONTENT SHELL */}
      <div data-settings-card className="flex-1 min-w-0 min-h-0 flex flex-col overflow-hidden bg-[#0a0a0a] md:mr-[6px] md:rounded-lg md:border md:border-white/[0.07]">
        {/* Desktop 48px Breadcrumb Header */}
        <header className={`hidden md:flex h-12 shrink-0 items-center justify-between gap-3 border-b px-4 text-[13px] transition-colors ${contentScrolled ? 'border-white/[0.07]' : 'border-transparent'}`}>
          <nav aria-label="Settings breadcrumb" className="flex items-center gap-2 min-w-0">
            <span className="text-[#808080]">{t('settings.title', 'Settings')}</span>
            <ChevronRight aria-hidden="true" className="size-3.5 shrink-0 text-[#808080]" />
            <span aria-current="page" className="truncate font-medium text-[#f0f0f0]">
              {activeNavItem.label}
            </span>
          </nav>

          <div className="flex items-center gap-3 shrink-0">
            {savedToast && (
              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-white/[0.06] border border-white/[0.08] text-[11px] font-medium text-[#e5e5e5]">
                <Check className="size-3 text-emerald-400" />
                {t('common.saved', 'Saved')}
              </span>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label={t('common.close', 'Close')}
              className="flex size-8 items-center justify-center rounded-lg text-[#acacac] hover:text-[#f0f0f0] hover:bg-white/[0.06] transition-colors cursor-pointer"
            >
              <X className="size-4" />
            </button>
          </div>
        </header>

        {/* Scrollable Content Viewport */}
        <div
          ref={contentScrollRef}
          onScroll={event => setContentScrolled(event.currentTarget.scrollTop > 0)}
          className="flex-1 min-h-0 overflow-y-auto [scrollbar-gutter:stable]"
        >
          <div
            className={`mx-auto w-full px-4 sm:px-6 md:px-8 pt-6 md:pt-7 pb-[max(4rem,env(safe-area-inset-bottom))] space-y-6 select-text ${
              tab === 'usage' ? 'max-w-4xl' : 'max-w-[784px]'
            }`}
          >
            {tab === 'workspace-folder' && <WorktreeSettingsSection mode="folder" />}
            {tab === 'git' && <WorktreeSettingsSection mode="git" />}
            {tab === 'project' && selectedProject && (
              <>
                <SectionHeader
                  title={selectedProject.name}
                  description={t(
                    'worktree.projectSettingsHelp',
                    'Settings for this project on this computer.',
                  )}
                />
                <WorktreeSettingsSection key={selectedProject.id} mode="project" project={selectedProject} />
              </>
            )}
            {/* TAB: GENERAL & WORKSPACE */}
            {tab === 'general' && (
              <div className="space-y-6">
                <SectionHeader
                  title={t('settings.navGeneralShort', 'General')}
                  description={t(
                    'settings.generalSubtitle',
                    'Configure interface language, default behavior when creating new Git Worktrees, and terminal tab management.',
                  )}
                />

                <SettingGroup label={remoteUpdate ? `Updates · ${updateHost}` : t('update.title', 'Updates')}>
                  <SettingRow stackOnMobile title={t('update.currentVersion', 'Current version')}
                    description={<span role="status" aria-live="polite">{updateQ.isFetching ? t('update.checking', 'Checking…') : updateDescription(updateQ)}</span>}
                    control={<div className="flex items-center gap-3"><span className="text-xs text-[#acacac]">v{healthQ.data?.version ?? '—'}</span><button type="button" disabled={updateQ.isFetching} onClick={() => void checkForUpdates()} className="rounded-md border border-white/10 px-3 py-1.5 text-xs text-[#e5e5e5] hover:bg-white/5 disabled:opacity-50 cursor-pointer">{updateQ.isFetching ? t('update.checking', 'Checking…') : t('update.check', 'Check for updates')}</button></div>} />
                  {!remoteUpdate && <SettingRow stackOnMobile title={t('update.background', 'Check automatically')}
                    description={t('update.backgroundDescription', 'Check GitHub in the background once a day.')}
                    control={<input type="checkbox" checked={settings.checkForUpdates} onChange={(event) => updateField('checkForUpdates', event.target.checked)} aria-label={t('update.background', 'Check automatically')} />} />}
                  {!remoteUpdate && nativeUpdate.data?.state === 'downloading' && <p role="status" className="px-4 py-2 text-xs text-[#acacac]">{t('update.downloading', 'Downloading {{percent}}%', { percent: nativeUpdate.data.percent ?? 0 })}</p>}
                  {!remoteUpdate && nativeUpdate.data?.state === 'downloading' && !!nativeUpdate.data.total && <p className="px-4 pb-2 text-xs text-[#acacac]">{formatUpdateSize(nativeUpdate.data.downloaded ?? 0)} / {formatUpdateSize(nativeUpdate.data.total)}</p>}
                  {!remoteUpdate && nativeUpdate.data?.state === 'error' && <p role="alert" className="px-4 py-2 text-xs text-red-300">{nativeUpdate.data.error}</p>}
                  {!remoteUpdate && updateDownload.isError && <p role="alert" className="px-4 py-2 text-xs text-red-300">{String(updateDownload.error)}</p>}
                  {!remoteUpdate && nativeUpdate.data?.state === 'downloaded' && <button type="button" className="m-4 rounded-md bg-white px-3 py-2 text-xs text-black" onClick={() => void installUpdate()}>{t('update.install', 'Install update')}</button>}
                  {!remoteUpdate && (healthQ.data?.platform === 'windows' || healthQ.data?.platform === 'linux') && updateQ.data?.available && updateQ.data.latest_version && window.takoDesktop && (!nativeUpdate.data || nativeUpdate.data.state === 'idle' || nativeUpdate.data.state === 'error') && <button type="button" className="m-4 rounded-md bg-white px-3 py-2 text-xs text-black" disabled={updateDownload.isPending} onClick={() => updateDownload.mutate(updateQ.data!.latest_version!)}>{t('update.download', 'Download update')}</button>}
                  {(remoteUpdate || !window.takoDesktop) && updateQ.data?.available && updateQ.data.can_apply && <button type="button" className="m-4 rounded-md bg-white px-3 py-2 text-xs text-black disabled:opacity-50" disabled={linuxUpdateBusy} onClick={() => void startLinuxUpdate()}>{linuxUpdateBusy ? 'Updating…' : 'Update and restart'}</button>}
                  {(remoteUpdate || !window.takoDesktop) && updateQ.data?.available && !updateQ.data.can_apply && <p className="px-4 py-2 text-xs text-[#acacac]">{updateQ.data.apply_reason || `Run tako update on ${updateHost}; desktop installers may require confirmation on that computer.`}</p>}
                  {linuxUpdateMessage && <p role="status" className="px-4 pb-3 text-xs text-[#acacac]">{linuxUpdateMessage}</p>}
                  {linuxUpdateBusy && linuxProgress && <div className="px-4 pb-3 text-xs text-[#acacac]"><p>Downloading {linuxProgress.percent}% · {formatUpdateSize(linuxProgress.downloaded)} / {formatUpdateSize(linuxProgress.total)}</p><progress className="mt-2 w-full" max={100} value={linuxProgress.percent} /></div>}
                  {updateQ.data?.available && updateQ.data.release_url && <button type="button" className="m-4 text-xs text-emerald-300 underline cursor-pointer" onClick={openRelease}>{t('update.viewRelease', 'View release')}</button>}
                </SettingGroup>

                <SettingGroup label={t('settings.groupAppearanceLang', 'Language')}>
                  <SettingRow
                    stackOnMobile
                    title={
                      <span className="inline-flex items-center gap-2">
                        <Globe className="size-3.5 text-[#acacac]" />
                        <span>{t('settings.languageLabel', 'Interface Language')}</span>
                      </span>
                    }
                    description={t(
                      'settings.languageDesc',
                      'Display language used across all Tako menus, panels, and dialogs.',
                    )}
                    control={
                      <TakoSelect
                        value={settings.language}
                        onChange={(v) => updateField('language', v as UILanguage)}
                        align="right"
                        className="w-full sm:w-auto sm:min-w-[165px] rounded-lg bg-[#141414] border-white/[0.09]"
                        options={SUPPORTED_LANGUAGES.map((l) => ({
                          value: l.id,
                          label: l.nativeLabel,
                        }))}
                      />
                    }
                  />
                </SettingGroup>

                <SettingGroup label={t('settings.groupWorkspaceDefaults', 'Workspace Defaults')}>
                  <SettingRow
                    stackOnMobile
                    title={t(
                      'settings.defaultAgentLabel',
                      'Default startup action for new Workspaces',
                    )}
                    description={t(
                      'settings.defaultAgentDesc',
                      'Pre-selected terminal option in the New Workspace dialog.',
                    )}
                    control={
                      <TakoSelect
                        value={settings.defaultLaunchAgent}
                        onChange={(v) => updateField('defaultLaunchAgent', v as DefaultLaunchAgent)}
                        align="right"
                        className="w-full sm:w-auto sm:min-w-[230px] rounded-lg bg-[#141414] border-white/[0.09]"
                        options={[
                          {
                            value: 'codex',
                            label: t('settings.agentOptCodex', 'Codex CLI (AI Agent)'),
                          },
                          {
                            value: 'shell',
                            label: t('settings.agentOptShellPortable', 'Blank Shell'),
                          },
                          {
                            value: 'none',
                            label: t('settings.agentOptNone', 'Worktree only (Open Launchpad)'),
                          },
                        ]}
                      />
                    }
                  />

                  <SettingRow
                    stackOnMobile
                    title={t('settings.defaultShellPortableLabel', 'Default Shell')}
                    description={t(
                      'settings.defaultShellPortableDesc',
                      'Shell used when opening terminals on this machine.',
                    )}
                    control={
                      <TakoSelect
                        value={healthQ.data?.platform === 'windows' ? (['powershell', 'pwsh', 'cmd'].includes(settings.defaultShell) ? settings.defaultShell : 'powershell') : (['bash', 'zsh', 'pwsh'].includes(settings.defaultShell) ? settings.defaultShell : 'system')}
                        onChange={(v) => updateField('defaultShell', v as DefaultShellType)}
                        align="right"
                        mono
                        className="w-full sm:w-auto sm:min-w-[245px] rounded-lg bg-[#141414] border-white/[0.09]"
                        options={healthQ.data?.platform === 'windows' ? [
                          { value: 'powershell', label: 'Windows PowerShell (powershell.exe)' },
                          { value: 'pwsh', label: 'PowerShell 7 (pwsh.exe)' },
                          { value: 'cmd', label: 'Command Prompt (cmd.exe)' },
                        ] : [
                          { value: 'system', label: t('settings.systemShell', 'System default') },
                          { value: 'bash', label: 'Bash' },
                          { value: 'zsh', label: 'Zsh' },
                          { value: 'pwsh', label: 'PowerShell 7' },
                        ]}
                      />
                    }
                  />

                  {activeProject && (
                    <SettingRow
                      stackOnMobile
                      title={
                        <span className="inline-flex items-center gap-2">
                          <OpenAIIcon className="size-3.5 text-[#d4d4d4]" />
                          <span>
                            {t(
                              'settings.projectDefaultAccLabel',
                              'Default Codex Account for "{{project}}"',
                              { project: activeProject.name },
                            )}
                          </span>
                        </span>
                      }
                      description={t(
                        'settings.projectDefaultAccDesc',
                        'Automatically binds this CODEX_HOME to all worktrees and Codex tabs in the current project.',
                      )}
                      control={
                        <TakoSelect
                          value={activeProject.default_codex_account_id ?? ''}
                          onChange={handleProjectDefaultAccount}
                          align="right"
                          className="w-full sm:w-auto sm:min-w-[215px] rounded-lg bg-[#141414] border-white/[0.09]"
                          options={[
                            { value: '', label: t('app.useGlobalDefault', '(Use Global Default)') },
                            ...codexAccounts.map((acc) => ({
                              value: acc.id,
                              label: `${acc.display_name} (${acc.status})`,
                            })),
                          ]}
                        />
                      }
                    />
                  )}

                  {agyAccounts.length > 0 && (
                    <SettingRow
                      stackOnMobile
                      title={
                        <span className="inline-flex items-center gap-2">
                          <AntigravityIcon className="size-3.5" />
                          <span>
                            {t('settings.activeAgyAccLabel', 'Default Antigravity Account')}
                          </span>
                        </span>
                      }
                      description={t(
                        'settings.activeAgyAccDesc',
                        'Active Antigravity login used for new Antigravity sessions across workspaces.',
                      )}
                      control={
                        <TakoSelect
                          value={activeAgyAccount?.id ?? ''}
                          placeholder={t('settings.agyUnsavedLogin', 'Current login is not saved')}
                          onChange={handleActiveAgyAccount}
                          align="right"
                          className="w-full sm:w-auto sm:min-w-[215px] rounded-lg bg-[#141414] border-white/[0.09]"
                          options={agyAccounts.map((acc) => ({
                            value: acc.id,
                            label: `${acc.display_name} (${acc.status})`,
                          }))}
                        />
                      }
                    />
                  )}
                </SettingGroup>

                <SettingGroup label={t('settings.groupWindowTabs', 'Window & Tabs')}>
                  <SettingRow
                    title={t('settings.confirmCloseLabel', 'Confirm before closing a running tab')}
                    description={t(
                      'settings.confirmCloseDesc',
                      'Ask "Stop the running command?" before terminating an active terminal tab.',
                    )}
                    control={
                      <SettingSwitch
                        checked={settings.confirmOnCloseRunningTab}
                        onChange={(v) => updateField('confirmOnCloseRunningTab', v)}
                        ariaLabel="Confirm before closing running tab"
                      />
                    }
                  />

                  <SettingRow
                    title={t(
                      'settings.autoRestoreLabel',
                      'Automatically restore running terminals on startup',
                    )}
                    description={t(
                      'settings.autoRestorePortableDesc',
                      'Re-attach active terminal sessions to their respective workspaces.',
                    )}
                    control={
                      <SettingSwitch
                        checked={settings.restoreRunningTerminalsOnLoad}
                        onChange={(v) => updateField('restoreRunningTerminalsOnLoad', v)}
                        ariaLabel="Automatically restore running terminals on startup"
                      />
                    }
                  />

                  <SettingRow
                    stackOnMobile
                    title={t('settings.closeBehaviorTitle', 'When closing desktop window')}
                    description={t(
                      'settings.closeBehaviorDesc',
                      'Choose whether clicking × minimizes Tako to the System Tray (keeping agents & LAN active) or quits completely.',
                    )}
                    control={
                      <TakoSelect
                        value={settings.closeWindowBehavior}
                        onChange={(val) =>
                          updateField('closeWindowBehavior', val === 'quit' ? 'quit' : 'tray')
                        }
                        align="right"
                        className="w-full sm:w-auto sm:min-w-[225px] rounded-lg bg-[#141414] border-white/[0.09]"
                        options={[
                          {
                            value: 'tray',
                            label: t('settings.closeToTray', 'Minimize to System Tray'),
                          },
                          {
                            value: 'quit',
                            label: t('settings.closeAndQuit', 'Quit completely (Stop Daemon)'),
                          },
                        ]}
                      />
                    }
                  />
                </SettingGroup>
              </div>
            )}

            {/* TAB: AGENTS & PERMISSIONS */}
            {tab === 'agents' &&
              (() => {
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
                  <div className="space-y-6">
                    <SectionHeader
                      title={t('settings.navAgents', 'Agents')}
                      description={t(
                        'settings.agentsNewSubtitle',
                        'Configure default permissions, lifecycle status hooks, and CLI overrides for installed agents.',
                      )}
                      action={
                        <button
                          type="button"
                          onClick={() => capQ.refetch()}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.09] bg-white/[0.04] hover:bg-white/[0.08] px-3 py-1.5 text-xs font-medium text-[#e5e5e5] transition-colors cursor-pointer"
                        >
                          <RefreshCw
                            className={`size-3.5 ${capQ.isFetching ? 'animate-spin' : ''}`}
                          />
                          <span>{t('common.refresh', 'Refresh')}</span>
                        </button>
                      }
                    />

                    <SettingGroup label={t('settings.agentsNewTitle', 'Defaults & Lifecycle')}>
                      <SettingRow
                        stackOnMobile
                        title={
                          <span className="inline-flex items-center gap-2">
                            <span>{t('settings.agentsPermissions', 'Permissions')}</span>
                            {settings.agentPermissionMode === 'full-access' && (
                              <span className="inline-flex items-center gap-1 rounded-md bg-amber-500/12 border border-amber-500/25 px-1.5 py-0.5 text-[10px] font-medium text-amber-300">
                                <AlertTriangle className="size-3" />
                                <span>{t('settings.agentsFullAccessWarn', 'No prompts')}</span>
                              </span>
                            )}
                          </span>
                        }
                        description={t(
                          'settings.agentsPermissionsDesc',
                          'What every agent may do without asking. You can override individual agents below.',
                        )}
                        control={
                          <TakoSelect
                            value={settings.agentPermissionMode}
                            onChange={(v) =>
                              updateField('agentPermissionMode', v as AgentPermissionMode)
                            }
                            align="right"
                            className="w-full sm:w-auto sm:min-w-[235px] rounded-lg bg-[#141414] border-white/[0.09]"
                            options={[
                              {
                                value: 'default',
                                label: t('settings.permDefault', 'Default (Ask before actions)'),
                              },
                              {
                                value: 'auto-edit',
                                label: t('settings.permAutoEdit', 'Auto-edit (Accept file edits)'),
                              },
                              {
                                value: 'full-access',
                                label: t('settings.permFullAccess', 'Full access (Skip approvals)'),
                              },
                            ]}
                          />
                        }
                      />

                      <SettingRow
                        title={t('settings.agentStatusHooksTitle', 'Agent status hooks')}
                        description={t(
                          'settings.agentStatusHooksDesc',
                          'Sync instant working, permission, and done status via Codex lifecycle hooks. Turning this off removes Tako entries from hooks.json.',
                        )}
                        control={
                          <SettingSwitch
                            checked={settings.agentStatusHooksEnabled}
                            onChange={(v) => updateField('agentStatusHooksEnabled', v)}
                            ariaLabel="Agent status hooks"
                          />
                        }
                      />
                    </SettingGroup>

                    <SettingGroup
                      label={t('settings.agentsInstalled', 'Installed Agents')}
                      rightAccessory={
                        <span className="rounded-full bg-white/[0.06] border border-white/[0.08] px-2 py-0.5 text-[10.5px] font-medium text-[#acacac] tabular-nums">
                          {detectedCount} {t('settings.agentsDetected', 'detected')}
                        </span>
                      }
                    >
                      {agentEntries.map((agent) => {
                        const cfg = settings.agentConfigs[agent.id];
                        const isDefault = settings.defaultAgentId === agent.id;
                        const isExpanded = expandedAgentId === agent.id;
                        const previewCmd = buildEffectiveAgentCommand(agent.id, settings);
                        return (
                          <div key={agent.id}>
                            <div className="flex items-center justify-between gap-3 px-4 py-3.5 hover:bg-white/[0.02] transition-colors">
                              <div className="flex items-center gap-3 min-w-0 flex-1">
                                <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-white/[0.05] border border-white/[0.08]">
                                  {agent.icon}
                                </span>
                                <div className="min-w-0 flex-1">
                                  <div className="flex items-center gap-2 flex-wrap">
                                    <span className="text-[13px] font-semibold text-[#f0f0f0]">
                                      {agent.name}
                                    </span>
                                    {isDefault && (
                                      <span className="rounded-md bg-white/[0.09] border border-white/[0.1] px-1.5 py-0 text-[10px] font-medium text-[#e5e5e5]">
                                        {t('accounts.default', 'Default')}
                                      </span>
                                    )}
                                    {agent.installed ? (
                                      agent.version && (
                                        <span className="text-[10.5px] font-mono text-[#737373]">
                                          {agent.version}
                                        </span>
                                      )
                                    ) : (
                                      <span className="rounded-md bg-white/[0.04] px-1.5 py-0 text-[10px] text-[#737373]">
                                        {t('accounts.notFound', 'Not found')}
                                      </span>
                                    )}
                                  </div>
                                  <div
                                    className="mt-0.5 truncate font-mono text-[11px] text-[#8f8f8f]"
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
                                    className="rounded-md px-2 py-1 text-[11px] text-[#acacac] hover:text-[#f0f0f0] hover:bg-white/[0.06] transition-colors cursor-pointer"
                                  >
                                    {t('accounts.setDefault', 'Set default')}
                                  </button>
                                )}

                                <SettingSwitch
                                  checked={cfg.enabled}
                                  onChange={(v) => updateAgentConfig(agent.id, { enabled: v })}
                                  ariaLabel={`Toggle ${agent.name}`}
                                />

                                <button
                                  type="button"
                                  onClick={() =>
                                    setExpandedAgentId((prev) =>
                                      prev === agent.id ? null : agent.id,
                                    )
                                  }
                                  title={t('settings.agentConfigure', 'Configure agent overrides')}
                                  className="p-1.5 rounded-lg text-[#acacac] hover:text-[#f0f0f0] hover:bg-white/[0.07] transition-colors cursor-pointer"
                                >
                                  <ChevronRight
                                    className={`size-4 transition-transform duration-150 ${
                                      isExpanded ? 'rotate-90' : ''
                                    }`}
                                  />
                                </button>
                              </div>
                            </div>

                            {isExpanded && (
                              <div className="border-t border-white/[0.06] bg-[#141414] px-4 py-3.5 space-y-3.5">
                                <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5 sm:gap-4">
                                  <div className="min-w-0">
                                    <div className="text-xs font-medium text-[#e5e5e5]">
                                      {t('settings.agentPermOverride', 'Permission override')}
                                    </div>
                                    <div className="text-[11px] text-[#737373] mt-0.5">
                                      {t(
                                        'settings.agentPermOverrideDesc',
                                        'Override global permissions for this agent only.',
                                      )}
                                    </div>
                                  </div>
                                  <TakoSelect
                                    value={cfg.permissionOverride}
                                    onChange={(v) =>
                                      updateAgentConfig(agent.id, {
                                        permissionOverride: v as AgentPermissionMode | 'inherit',
                                      })
                                    }
                                    align="right"
                                    className="w-full sm:w-auto sm:min-w-[215px] rounded-lg bg-[#1c1c1c] border-white/[0.09]"
                                    options={[
                                      {
                                        value: 'inherit',
                                        label: t('settings.permInherit', 'Inherit global default'),
                                      },
                                      {
                                        value: 'default',
                                        label: t(
                                          'settings.permDefault',
                                          'Default (Ask before actions)',
                                        ),
                                      },
                                      {
                                        value: 'auto-edit',
                                        label: t(
                                          'settings.permAutoEdit',
                                          'Auto-edit (Accept file edits)',
                                        ),
                                      },
                                      {
                                        value: 'full-access',
                                        label: t(
                                          'settings.permFullAccess',
                                          'Full access (Skip approvals)',
                                        ),
                                      },
                                    ]}
                                  />
                                </div>

                                <div className="space-y-1.5">
                                  <label className="block text-xs font-medium text-[#e5e5e5]">
                                    {t('settings.agentExtraArgs', 'Extra CLI flags')}
                                  </label>
                                  <input
                                    value={cfg.extraArgs}
                                    onChange={(e) =>
                                      updateAgentConfig(agent.id, { extraArgs: e.target.value })
                                    }
                                    placeholder={
                                      agent.id === 'codex' ? 'e.g. --search' : 'e.g. --effort high'
                                    }
                                    className="w-full h-9 rounded-lg bg-[#1c1c1c] border border-white/[0.09] px-3 font-mono text-xs text-[#f0f0f0] placeholder:text-[#525252] focus:outline-none focus:border-white/25"
                                  />
                                </div>
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </SettingGroup>

                    <SettingGroup label="Custom agents"><CustomAgentsSettings value={settings.customAgents || []} onChange={(items) => updateField('customAgents',items)} /></SettingGroup>
                    <SettingGroup label={t('settings.sourceControlAiTitle', 'Source Control AI')}>
                      <SettingRow
                        title={t('settings.sourceControlAiEnabled', 'AI commit message generation')}
                        description={t(
                          'settings.sourceControlAiEnabledDesc',
                          'Show the Sparkles button in Source Control to draft commit messages from staged changes.',
                        )}
                        control={
                          <SettingSwitch
                            checked={settings.sourceControlAi.enabled}
                            onChange={(v) => updateSourceControlAi({ enabled: v })}
                            ariaLabel="Enable AI commit message generation"
                          />
                        }
                      />

                      {settings.sourceControlAi.enabled && (
                        <>
                          <SettingRow
                            stackOnMobile
                            title={t('settings.sourceControlAiAgent', 'Commit message agent')}
                            description={t(
                              'settings.sourceControlAiAgentDesc',
                              'CLI agent used in read-only mode to generate commit messages from your staged diff.',
                            )}
                            control={
                              <TakoSelect
                                value={settings.sourceControlAi.agent}
                                onChange={(v) =>
                                  updateSourceControlAi({ agent: v as SourceControlAiAgent })
                                }
                                align="right"
                                className="w-full sm:w-auto sm:min-w-[215px] rounded-lg bg-[#141414] border-white/[0.09]"
                                options={[
                                  {
                                    value: 'auto',
                                    label: t(
                                      'settings.sourceControlAiAgentAuto',
                                      'Auto (Detected CLI)',
                                    ),
                                  },
                                  { value: 'codex', label: 'Codex' },
                                  { value: 'antigravity', label: 'Antigravity (agy)' },
                                ]}
                              />
                            }
                          />

                          <SettingRow
                            stackOnMobile
                            title={t('settings.sourceControlAiEffort', 'Reasoning effort')}
                            description={t(
                              'settings.sourceControlAiEffortDesc',
                              'Lower effort generates commit messages faster.',
                            )}
                            control={
                              <TakoSelect
                                value={settings.sourceControlAi.effort}
                                onChange={(v) =>
                                  updateSourceControlAi({ effort: v as SourceControlAiEffort })
                                }
                                align="right"
                                className="w-full sm:w-auto sm:min-w-[215px] rounded-lg bg-[#141414] border-white/[0.09]"
                                options={[
                                  {
                                    value: '',
                                    label: t('settings.sourceControlAiDefault', 'CLI default'),
                                  },
                                  {
                                    value: 'low',
                                    label: t('settings.sourceControlAiEffortLow', 'Low (Fast)'),
                                  },
                                  {
                                    value: 'medium',
                                    label: t('settings.sourceControlAiEffortMedium', 'Medium'),
                                  },
                                  {
                                    value: 'high',
                                    label: t('settings.sourceControlAiEffortHigh', 'High'),
                                  },
                                ]}
                              />
                            }
                          />

                          <SettingRow
                            stackOnMobile
                            title={t('settings.sourceControlAiModel', 'Model override')}
                            description={t(
                              'settings.sourceControlAiModelDesc',
                              'Leave blank to use the CLI configured default model.',
                            )}
                            control={
                              <input
                                value={settings.sourceControlAi.model}
                                onChange={(e) => updateSourceControlAi({ model: e.target.value })}
                                placeholder={t(
                                  'settings.sourceControlAiModelPlaceholder',
                                  'Config default',
                                )}
                                className="w-full sm:w-[215px] h-9 rounded-lg bg-[#141414] border border-white/[0.09] px-3 font-mono text-xs text-[#f0f0f0] placeholder:text-[#525252] focus:outline-none focus:border-white/25"
                              />
                            }
                          />

                          <div className="px-4 py-3.5 space-y-1.5">
                            <label className="block text-[13px] font-medium text-[#f0f0f0]">
                              {t('settings.sourceControlAiCustomPrompt', 'Custom instructions')}
                            </label>
                            <div className="text-[11.5px] text-[#737373]">
                              {t(
                                'settings.sourceControlAiCustomPromptDesc',
                                'Optional rules appended to the commit message prompt (e.g. Conventional Commits, language, ticket prefixes).',
                              )}
                            </div>
                            <textarea
                              rows={3}
                              value={settings.sourceControlAi.customPrompt}
                              onChange={(e) =>
                                updateSourceControlAi({ customPrompt: e.target.value })
                              }
                              placeholder={t(
                                'settings.sourceControlAiCustomPromptPlaceholder',
                                'e.g. Use Conventional Commits (feat:, fix:, refactor:) and keep the subject under 60 chars.',
                              )}
                              className="w-full resize-none rounded-lg bg-[#141414] border border-white/[0.09] px-3 py-2 text-xs text-[#f0f0f0] placeholder:text-[#525252] focus:outline-none focus:border-white/25"
                            />
                          </div>
                        </>
                      )}
                    </SettingGroup>
                  </div>
                );
              })()}

            {/* TAB: TERMINAL & APPEARANCE */}
            {tab === 'terminal' && (
              <div className="space-y-6">
                <SectionHeader
                  title={t('settings.terminalTitle', 'Terminal & Appearance')}
                  description={t(
                    'settings.terminalSubtitle',
                    'Customize font size, font family, cursor style, and scrollback buffer. Changes apply immediately to open terminals.',
                  )}
                  action={
                    <button
                      type="button"
                      onClick={handleResetDefaults}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.09] bg-white/[0.04] hover:bg-white/[0.08] px-3 py-1.5 text-xs font-medium text-[#e5e5e5] transition-colors cursor-pointer"
                    >
                      <RotateCcw className="size-3.5" />
                      <span>{t('common.reset', 'Reset defaults')}</span>
                    </button>
                  }
                />

                <SettingGroup label={t('settings.groupTypography', 'Typography & Zoom')}>
                  <SettingRow
                    title={t('settings.fontSizeLabel', 'Terminal Font Size')}
                    description={t(
                      'settings.fontSizeDesc',
                      'From 8px to 32px (supports 0.5px steps).',
                    )}
                    control={
                      <div className="inline-flex items-center rounded-lg border border-white/[0.09] bg-[#141414] overflow-hidden">
                        <button
                          type="button"
                          onClick={() =>
                            updateField(
                              terminalFontKey,
                              Math.max(8, settings[terminalFontKey] - 0.5),
                            )
                          }
                          className="h-8 w-8 flex items-center justify-center text-[#d4d4d4] hover:bg-white/[0.07] font-mono cursor-pointer"
                        >
                          −
                        </button>
                        <span className="w-14 text-center font-mono text-xs font-semibold text-[#f0f0f0] tabular-nums border-x border-white/[0.07]">
                          {settings[terminalFontKey]}px
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            updateField(
                              terminalFontKey,
                              Math.min(32, settings[terminalFontKey] + 0.5),
                            )
                          }
                          className="h-8 w-8 flex items-center justify-center text-[#d4d4d4] hover:bg-white/[0.07] font-mono cursor-pointer"
                        >
                          +
                        </button>
                      </div>
                    }
                  />

                  <SettingRow
                    title={t('settings.syncTerminalZoomLabel', 'Sync zoom to global setting')}
                    description={t(
                      'settings.syncTerminalZoomDesc',
                      'When enabled, Ctrl+Scroll / Ctrl+± zoom applies to all tabs. Reset restores the configured font size. Turn off to zoom only the active terminal.',
                    )}
                    control={
                      <SettingSwitch
                        checked={settings.syncTerminalZoomToGlobal}
                        onChange={(v) => updateField('syncTerminalZoomToGlobal', v)}
                        ariaLabel="Sync zoom to global setting"
                      />
                    }
                  />

                  <SettingRow
                    stackOnMobile
                    title={t('settings.fontFamilyLabel', 'Font Family')}
                    description={t(
                      'settings.fontFamilyDesc',
                      'Monospace typeface rendered in the terminal canvas.',
                    )}
                    control={
                      <TakoSelect
                        value={settings.fontFamily}
                        onChange={(v) => updateField('fontFamily', v)}
                        align="right"
                        className="w-full sm:w-auto sm:min-w-[235px] rounded-lg bg-[#141414] border-white/[0.09]"
                        options={FONT_FAMILIES.map((f) => ({ value: f.value, label: f.label }))}
                      />
                    }
                  />
                </SettingGroup>

                <SettingGroup label={t('settings.groupTerminalLinks', 'Terminal Links')}>
                  <SettingRow
                    stackOnMobile
                    title={t('settings.terminalLinkClick', 'Click a link or file path')}
                    description={t(
                      'settings.terminalLinkClickDesc',
                      'Ctrl/Cmd-click always opens directly. Dragging still selects text.',
                    )}
                    control={
                      <TakoSelect
                        value={settings.terminalLinkClickBehavior}
                        onChange={(v) =>
                          updateField(
                            'terminalLinkClickBehavior',
                            v as TakoSettings['terminalLinkClickBehavior'],
                          )
                        }
                        options={[
                          { value: 'actions', label: t('settings.linkActions', 'Show actions') },
                          { value: 'open', label: t('settings.linkOpen', 'Open directly') },
                          { value: 'none', label: t('settings.linkNone', 'Leave to terminal') },
                        ]}
                      />
                    }
                  />
                  <SettingRow
                    stackOnMobile
                    title={t('settings.terminalLinkMiddleClick', 'Middle-click a link')}
                    control={
                      <TakoSelect
                        value={settings.terminalUrlMiddleClickBehavior}
                        onChange={(v) =>
                          updateField(
                            'terminalUrlMiddleClickBehavior',
                            v as TakoSettings['terminalUrlMiddleClickBehavior'],
                          )
                        }
                        options={[
                          { value: 'actions', label: t('settings.linkActions', 'Show actions') },
                          { value: 'open', label: t('settings.linkOpen', 'Open directly') },
                          { value: 'none', label: t('settings.linkNone', 'Leave to terminal') },
                        ]}
                      />
                    }
                  />
                </SettingGroup>

                <SettingGroup label={t('settings.groupCursorBuffer', 'Cursor & Buffer')}>
                  <SettingRow
                    stackOnMobile
                    title={t('settings.cursorStyleLabel', 'Cursor Style')}
                    description={t('settings.cursorStyleDesc', 'Cursor shape inside the terminal.')}
                    control={
                      <div className="inline-grid grid-cols-3 p-0.5 rounded-lg border border-white/[0.08] bg-[#141414] w-full sm:w-auto">
                        {(['block', 'bar', 'underline'] as CursorStyleType[]).map((cs) => (
                          <button
                            key={cs}
                            type="button"
                            onClick={() => updateField('cursorStyle', cs)}
                            className={`px-3 py-1.5 rounded-md text-xs capitalize transition-colors cursor-pointer ${
                              settings.cursorStyle === cs
                                ? 'bg-[#2a2a2a] text-[#f0f0f0] font-medium shadow-xs'
                                : 'text-[#9a9a9a] hover:text-[#e5e5e5]'
                            }`}
                          >
                            {cs}
                          </button>
                        ))}
                      </div>
                    }
                  />

                  <SettingRow
                    title={t('settings.cursorBlinkLabel', 'Cursor Blink')}
                    description={t(
                      'settings.cursorBlinkDesc',
                      'Enable blinking animation for the terminal cursor.',
                    )}
                    control={
                      <SettingSwitch
                        checked={settings.cursorBlink}
                        onChange={(v) => updateField('cursorBlink', v)}
                        ariaLabel="Cursor blink"
                      />
                    }
                  />

                  <SettingRow
                    stackOnMobile
                    title={t('settings.scrollbackLabel', 'Scrollback Buffer')}
                    description={t(
                      'settings.scrollbackDesc',
                      'Maximum lines retained per desktop terminal tab.',
                    )}
                    control={
                      <TakoSelect
                        value={String(settings.scrollbackDesktop)}
                        onChange={(v) => updateField('scrollbackDesktop', Number(v))}
                        align="right"
                        mono
                        className="w-full sm:w-auto sm:min-w-[190px] rounded-lg bg-[#141414] border-white/[0.09]"
                        options={[
                          {
                            value: '2500',
                            label: t('settings.linesCount', '2,500 lines', { count: '2,500' }),
                          },
                          {
                            value: '5000',
                            label: t('settings.linesDefault', '5,000 lines (Default)', {
                              count: '5,000',
                            }),
                          },
                          {
                            value: '10000',
                            label: t('settings.linesCount', '10,000 lines', { count: '10,000' }),
                          },
                          {
                            value: '20000',
                            label: t('settings.linesCount', '20,000 lines', { count: '20,000' }),
                          },
                        ]}
                      />
                    }
                  />
                </SettingGroup>

                <MobileShortcutSettingsSection />
              </div>
            )}

            {/* TAB: NOTIFICATIONS */}
            {tab === 'notifications' && (
              <div className="space-y-6">
                <SectionHeader
                  title={t('settings.notificationsTitle', 'Notifications')}
                  description={t(
                    'settings.notificationsPortableSubtitle',
                    'Get desktop notifications and sound when an agent finishes, needs approval, or hits an error.',
                  )}
                  action={
                    <button
                      type="button"
                      onClick={() => {
                        notificationStore.notify(
                          {
                            kind: 'done',
                            title: 'Tako — Test Notification',
                            body: 'Notifications are working! Click to focus Tako.',
                            forceDeliver: true,
                          },
                          { settingsOverride: settings.notifications },
                        );
                      }}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.09] bg-white/[0.05] hover:bg-white/[0.1] px-3 py-1.5 text-xs font-medium text-[#f0f0f0] transition-colors cursor-pointer"
                    >
                      <Bell className="size-3.5" />
                      <span>{t('settings.testNotification', 'Test notification')}</span>
                    </button>
                  }
                />

                <SettingGroup>
                  <SettingRow
                    title={t('settings.notifEnabledLabel', 'Enable Notifications')}
                    description={t(
                      'settings.notifEnabledDesc',
                      'Master switch for all agent alerts and sounds.',
                    )}
                    control={
                      <SettingSwitch
                        checked={settings.notifications.enabled}
                        onChange={(v) => updateNotifications({ enabled: v })}
                        ariaLabel="Enable notifications"
                      />
                    }
                  />
                </SettingGroup>

                <SettingGroup
                  label={t('settings.notifTriggersHeading', 'Events')}
                  disabled={!settings.notifications.enabled}
                >
                  <SettingRow
                    title={t('settings.notifDoneLabel', 'Agent task complete')}
                    description={t(
                      'settings.notifDoneDesc',
                      'Notify when an agent finishes working and awaits your reply.',
                    )}
                    control={
                      <SettingSwitch
                        checked={settings.notifications.agentTaskComplete}
                        onChange={(v) => updateNotifications({ agentTaskComplete: v })}
                        ariaLabel="Agent task complete"
                      />
                    }
                  />

                  <SettingRow
                    title={t('settings.notifNeedsInputLabel', 'Approval / input required')}
                    description={t(
                      'settings.notifNeedsInputDesc',
                      'Notify when an agent pauses for permission or confirmation.',
                    )}
                    control={
                      <SettingSwitch
                        checked={settings.notifications.agentNeedsInput}
                        onChange={(v) => updateNotifications({ agentNeedsInput: v })}
                        ariaLabel="Approval or input required"
                      />
                    }
                  />

                  <SettingRow
                    title={t('settings.notifFailedLabel', 'Agent error / failed')}
                    description={t(
                      'settings.notifFailedDesc',
                      'Notify when an agent encounters a fatal error or exits unexpectedly.',
                    )}
                    control={
                      <SettingSwitch
                        checked={settings.notifications.agentFailed}
                        onChange={(v) => updateNotifications({ agentFailed: v })}
                        ariaLabel="Agent error or failed"
                      />
                    }
                  />
                </SettingGroup>

                <SettingGroup
                  label={t('settings.notifDeliveryHeading', 'Delivery')}
                  disabled={!settings.notifications.enabled}
                >
                  <SettingRow
                    stackOnMobile
                    title={
                      <span className="inline-flex items-center gap-2">
                        <span>{t('settings.notifDesktopLabel', 'OS desktop notifications')}</span>
                        <span
                          className={`px-1.5 py-0 rounded text-[10px] font-medium border ${
                            notifPerm === 'granted'
                              ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/25'
                              : notifPerm === 'denied'
                                ? 'bg-rose-500/15 text-rose-300 border-rose-500/25'
                                : 'bg-white/[0.06] text-[#acacac] border-white/[0.08]'
                          }`}
                        >
                          {notifPerm}
                        </span>
                      </span>
                    }
                    description={t(
                      'settings.notifDesktopPortableDesc',
                      'Show desktop notifications when an agent completes or requests input.',
                    )}
                    control={
                      <div className="flex items-center gap-2.5">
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
                        <SettingSwitch
                          checked={
                            settings.notifications.desktopNotifications && notifPerm !== 'denied'
                          }
                          disabled={notifPerm === 'unsupported' || notifPerm === 'denied'}
                          onChange={async (v) => {
                            if (v && notifPerm === 'default') {
                              const next = await requestDesktopNotificationPermission();
                              setNotifPerm(next);
                            }
                            updateNotifications({ desktopNotifications: v });
                          }}
                          ariaLabel="OS desktop notifications"
                        />
                      </div>
                    }
                  />

                  <SettingRow
                    title={t(
                      'settings.notifSuppressFocusedLabel',
                      'Suppress when viewing active tab',
                    )}
                    description={t(
                      'settings.notifSuppressFocusedDesc',
                      'Skip sound and desktop alert if you are already focused on that exact terminal.',
                    )}
                    control={
                      <SettingSwitch
                        checked={settings.notifications.suppressWhenFocused}
                        onChange={(v) => updateNotifications({ suppressWhenFocused: v })}
                        ariaLabel="Suppress when viewing active tab"
                      />
                    }
                  />
                </SettingGroup>

                <SettingGroup
                  label={t('settings.notifSoundHeading', 'Sound')}
                  disabled={!settings.notifications.enabled}
                >
                  <SettingRow
                    stackOnMobile
                    title={t('settings.notifSoundPresetLabel', 'Alert Sound')}
                    description={t(
                      'settings.notifSoundPresetDesc',
                      'Use OS system sound by default, or choose a built-in tone.',
                    )}
                    control={
                      <div className="flex items-center gap-2">
                        <TakoSelect
                          value={settings.notifications.sound}
                          onChange={(v) => {
                            const preset = v as NotificationSoundPreset;
                            updateNotifications({ sound: preset });
                            if (preset !== 'none' && preset !== 'system') {
                              playNotificationSound(
                                preset,
                                settings.notifications.soundVolume,
                                'done',
                              );
                            }
                          }}
                          align="right"
                          className="w-full sm:w-auto sm:min-w-[175px] rounded-lg bg-[#141414] border-white/[0.09]"
                          options={[
                            {
                              value: 'system',
                              label: t('settings.soundSystem', 'System (Default)'),
                            },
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
                          disabled={
                            settings.notifications.sound === 'none' ||
                            settings.notifications.sound === 'system'
                          }
                          onClick={() =>
                            playNotificationSound(
                              settings.notifications.sound,
                              settings.notifications.soundVolume,
                              'done',
                            )
                          }
                          title={t('settings.previewSound', 'Preview sound')}
                          className="h-8 w-8 flex items-center justify-center rounded-lg border border-white/[0.09] bg-[#141414] hover:bg-white/[0.08] disabled:opacity-35 text-[#e5e5e5] cursor-pointer"
                        >
                          <Volume2 className="size-3.5" />
                        </button>
                      </div>
                    }
                  />

                  {settings.notifications.sound !== 'none' &&
                    settings.notifications.sound !== 'system' && (
                      <SettingRow
                        title={t('settings.notifVolumeLabel', 'Volume')}
                        control={
                          <div className="flex items-center gap-3 w-48 sm:w-56">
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
                            <span className="w-9 text-right font-mono text-xs text-[#e5e5e5] tabular-nums">
                              {settings.notifications.soundVolume}%
                            </span>
                          </div>
                        }
                      />
                    )}
                </SettingGroup>
              </div>
            )}

            {/* TAB: ACCOUNTS & PROVIDERS */}
            {tab === 'accounts' && (
              <div className="space-y-6">
                <SectionHeader
                  title={t('settings.navProviderAccounts', 'AI Provider Accounts')}
                  description={t(
                    'settings.accountsSubtitle',
                    'Manage multiple OpenAI Codex CLI accounts (isolated via separate CODEX_HOME directories) and inspect Google Antigravity CLI.',
                  )}
                />
                <div className="rounded-xl border border-white/[0.08] bg-[#1c1c1c] overflow-hidden">
                  <AccountsPanel
                    onOpenTerminal={(term) => {
                      onOpenTerminal(term);
                      onClose();
                    }}
                  />
                </div>
              </div>
            )}

            {/* TAB: USAGE & RATE LIMITS */}
            {tab === 'usage' && (
              <div className="space-y-6">
                <SectionHeader
                  title={t('settings.usageTitle', 'Usage & Rate Limits')}
                  description={t(
                    'settings.usageSubtitle',
                    'Monitor 5-hour and weekly rate limits across Codex accounts, Antigravity quota pools, and detailed token/cost analytics.',
                  )}
                />
                <div className="rounded-xl border border-white/[0.08] bg-[#1c1c1c] overflow-hidden">
                  <UsagePanel />
                </div>
              </div>
            )}

            {/* TAB: MOBILE REMOTE & PAIRING */}
            {tab === 'remote' && (
              <div className="space-y-6">
                <SectionHeader
                  title={t('settings.navMobile', 'Mobile')}
                  description={t(
                    'settings.remoteSubtitle',
                    'Generate a one-time 6-digit pairing code to control terminals from your phone over LAN or Tailscale.',
                  )}
                />
                <div className="rounded-xl border border-white/[0.08] bg-[#1c1c1c] overflow-hidden">
                  <RemotePanel />
                </div>
              </div>
            )}

            {/* TAB: KEYBOARD SHORTCUTS */}
            {tab === 'shortcuts' && (
              <div className="space-y-6">
                <SectionHeader
                  title={t('settings.navKeyboardShortcuts', 'Keyboard shortcuts')}
                  description={t(
                    'settings.shortcutsSubtitle',
                    'All shortcuts use Ctrl+Shift or Alt modifiers so they never conflict with keybindings inside TUI agents or shells.',
                  )}
                />

                <SettingGroup>
                  {SHORTCUT_ITEMS.map((item) => (
                    <div
                      key={item.keys}
                      className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 px-4 py-3"
                    >
                      <span className="text-[13px] text-[#d4d4d4]">
                        {t(item.descKey, item.defaultDesc)}
                      </span>
                      <kbd className="self-start sm:self-auto px-2.5 py-1 rounded-md bg-[#141414] border border-white/[0.1] text-[#f0f0f0] font-mono text-[11px] shrink-0">
                        {item.keys}
                      </kbd>
                    </div>
                  ))}
                </SettingGroup>
              </div>
            )}

            {/* TAB: DAEMON & SYSTEM */}
            {tab === 'daemon' && (
              <div className="space-y-6">
                <SectionHeader
                  title={t('settings.daemonPortableTitle', 'Daemon & System')}
                  description={t(
                    'settings.daemonPortableSubtitle',
                    'Background service managing terminal sessions and the session history index.',
                  )}
                />

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div className="p-4 rounded-xl border border-white/[0.08] bg-[#1c1c1c] space-y-1.5">
                    <div className="text-[10.5px] font-medium uppercase tracking-wider text-[#737373]">
                      {t('settings.daemonStatus', 'Daemon Status')}
                    </div>
                    <div className="text-[14px] font-semibold text-[#f0f0f0] flex items-center gap-2">
                      <span className="size-2 rounded-full bg-emerald-400" />
                      {healthQ.data?.status === 'ok'
                        ? `Online (v${healthQ.data.version})`
                        : 'Connecting...'}
                    </div>
                  </div>
                  <div className="p-4 rounded-xl border border-white/[0.08] bg-[#1c1c1c] space-y-1.5">
                    <div className="text-[10.5px] font-medium uppercase tracking-wider text-[#737373]">
                      {t('settings.activeTerminalProcesses', 'Active terminals')}
                    </div>
                    <div className="text-[14px] font-semibold text-[#f0f0f0] font-mono tabular-nums">
                      {t('settings.processCount', '{{count}} processes', {
                        count: healthQ.data?.active_terminals ?? 0,
                      })}
                    </div>
                  </div>
                  <div className="p-4 rounded-xl border border-white/[0.08] bg-[#1c1c1c] space-y-1.5">
                    <div className="text-[10.5px] font-medium uppercase tracking-wider text-[#737373]">
                      {t('settings.uptime', 'Uptime')}
                    </div>
                    <div className="text-[14px] font-semibold text-[#f0f0f0] font-mono tabular-nums">
                      {healthQ.data
                        ? `${Math.floor(healthQ.data.uptime_sec / 60)}m ${healthQ.data.uptime_sec % 60}s`
                        : '—'}
                    </div>
                  </div>
                </div>

                <SettingGroup label={t('settings.detectedProviders', 'Detected AI Providers')}>
                  <div className="p-4 grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div className="p-3.5 rounded-lg border border-white/[0.07] bg-[#141414] space-y-1.5">
                      <div className="text-[13px] font-semibold text-[#f0f0f0] flex items-center gap-2">
                        <OpenAIIcon className="size-3.5 text-[#f0f0f0]" />
                        <span>OpenAI Codex CLI</span>
                      </div>
                      <div className="text-xs font-mono text-[#c4c4c4]">
                        {capQ.data?.codex.installed
                          ? capQ.data.codex.version
                          : t('settings.notInstalled', 'Not installed')}
                      </div>
                      {capQ.data?.codex.notes && (
                        <div className="text-[11px] text-[#737373]">{capQ.data.codex.notes}</div>
                      )}
                    </div>

                    <div className="p-3.5 rounded-lg border border-white/[0.07] bg-[#141414] space-y-1.5">
                      <div className="text-[13px] font-semibold text-[#f0f0f0] flex items-center gap-2">
                        <AntigravityIcon className="size-3.5" />
                        <span>Google Antigravity (AGY)</span>
                      </div>
                      <div className="text-xs font-mono text-[#c4c4c4]">
                        {capQ.data?.antigravity.installed
                          ? capQ.data.antigravity.version
                          : t('settings.notInstalled', 'Not installed')}
                      </div>
                      {capQ.data?.antigravity.notes && (
                        <div className="text-[11px] text-[#737373]">
                          {capQ.data.antigravity.notes}
                        </div>
                      )}
                    </div>
                  </div>
                </SettingGroup>

                <div className="rounded-xl border border-red-500/25 bg-red-950/15 px-4 py-3.5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                  <div className="min-w-0">
                    <div className="text-[13px] font-semibold text-red-300">
                      {t('settings.shutdownDaemonTitle', 'Shutdown Go Daemon')}
                    </div>
                    <div className="text-[11.5px] leading-relaxed text-[#9a9a9a] mt-0.5">
                      {t(
                        'settings.shutdownDaemonPortableDesc',
                        'Stop all running terminal sessions and shut down the daemon.',
                      )}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={onStopDaemon}
                    className="w-full sm:w-auto justify-center px-3.5 py-2 rounded-lg bg-red-600/90 hover:bg-red-500 text-xs text-white font-semibold flex items-center gap-1.5 shrink-0 transition-colors cursor-pointer"
                  >
                    <Power className="size-3.5" />
                    <span>{t('app.stopDaemonBtn', 'Stop Daemon')}</span>
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
  if (embedded) return open ? content : null;
  return <ModalSurface onEscapeKeyDown={event => {if(searchQuery){event.preventDefault();setSearchQuery('');}}} open={open} onClose={onClose} title={t('settings.title','Settings')} className="fixed inset-0 z-50 flex">{content}</ModalSurface>;
};
