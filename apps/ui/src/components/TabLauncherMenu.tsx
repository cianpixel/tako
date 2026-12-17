import {menuTrigger} from './overlays/RadixOverlays';
import {MenuSurface,PopoverSurface,RetainedOverlay} from './overlays/RadixOverlays';
import {useSessionListOptions} from '../hooks/useSessionListOptions';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Account, api, SessionSummary, TerminalInfo } from '../api/client';
import { AntigravityIcon, CmdIcon, GitBashIcon, OpenAIIcon, PowerShellIcon } from './ProviderIcons';
import { TakoSelect } from './TakoSelect';
import { TakoTooltip } from './TakoTooltip';
import { useTranslation } from '../i18n';
import { buildAgentLaunchCommand, loadSettings } from '../utils/settings';
import { pushSyncedPref } from '../utils/syncedPrefs';
import { showAlert } from './AppDialog';
import {
  ArrowLeft,
  Check,
  ChevronRight,
  Columns2,
  Eye,
  EyeOff,
  GripVertical,
  Globe,
  MessageSquare,
  FilePlus,
  History,
  Info,
  Lock,
  MoreVertical,
  RefreshCw,
  Search,
  Settings,
  Smartphone,
  SquareTerminal,
  Terminal as TerminalIcon,
  Users,
  Zap,
} from 'lucide-react';

export type LauncherAgentId = 'codex' | 'antigravity';
export type ReasoningEffort = 'default' | 'low' | 'medium' | 'high' | 'xhigh' | 'max' | 'ultra';
type QuickActionId = 'terminal' | 'powershell' | 'cmd' | 'gitbash' | 'history' | 'accounts' | 'remote' | 'chat' | 'browser' | 'markdown';
type SubmenuView = { kind: 'agent'; agent: LauncherAgentId } | { kind: 'customize' } | null;

interface AgentModelOption {
  id: string;
  label: string;
  legacy?: boolean;
}

const AGENT_MODELS: Record<LauncherAgentId, AgentModelOption[]> = {
  codex: [
    { id: 'gpt-6.2-sol', label: 'GPT-6.2-Sol' },
    { id: 'gpt-6.2-astra', label: 'GPT-6.2-Astra' },
    { id: 'gpt-6.1-terra', label: 'GPT-6.1 Terra' },
    { id: 'gpt-6-luna', label: 'GPT-6-Luna' },
    { id: 'gpt-6.1-sol', label: 'GPT-6.1-Sol', legacy: true },
    { id: 'gpt-6-astra', label: 'GPT-6-Astra', legacy: true },
    { id: 'gpt-6-sol', label: 'GPT-6-Sol', legacy: true },
    { id: 'gpt-5.6-sol', label: 'GPT-5.6-Sol', legacy: true },
    { id: 'gpt-5.6-terra', label: 'GPT-5.6-Terra', legacy: true },
    { id: 'gpt-5.6-luna', label: 'GPT-5.6-Luna', legacy: true },
    { id: 'gpt-5.4', label: 'GPT-5.4', legacy: true },
  ],
  antigravity: [
    { id: 'gemini-4-neon', label: 'Gemini 4 Neon' },
    { id: 'gemini-4-carbon', label: 'Gemini 4 Carbon' },
    { id: 'gemini-4-argon', label: 'Gemini 4 Argon' },
    { id: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen' },
    { id: 'orchestrator-neon', label: 'Orchestrator (Neon)', legacy: true },
    { id: 'orchestrator-carbon', label: 'Orchestrator (Carbon)', legacy: true },
  ],
};

const EFFORT_OPTIONS: { id: ReasoningEffort; labelKey: string; defaultLabel: string }[] = [
  { id: 'default', labelKey: 'launcher.effortDefault', defaultLabel: 'Default' },
  { id: 'low', labelKey: 'launcher.effortLow', defaultLabel: 'Low' },
  { id: 'medium', labelKey: 'launcher.effortMed', defaultLabel: 'Med' },
  { id: 'high', labelKey: 'launcher.effortHigh', defaultLabel: 'High' },
  { id: 'xhigh', labelKey: 'launcher.effortXHigh', defaultLabel: 'XHigh' },
  { id: 'max', labelKey: 'launcher.effortMax', defaultLabel: 'Max' },
  { id: 'ultra', labelKey: 'launcher.effortUltra', defaultLabel: 'Ultra' },
];

interface QuickActionDef {
  id: QuickActionId;
  locked?: boolean;
  labelKey: string;
  defaultLabel: string;
  tooltipKey: string;
  defaultTooltip: string;
  shortcut?: string[];
  shortcutBadge?: string;
}

const QUICK_ACTION_DEFS: QuickActionDef[] = [
  {
    id: 'terminal',
    locked: true,
    labelKey: 'launcher.itemTerminal',
    defaultLabel: 'New Terminal',
    tooltipKey: 'launcher.newTerminal',
    defaultTooltip: 'New Terminal',
    shortcut: ['Ctrl', '⇧', 'T'],
    shortcutBadge: 'Ctrl+⇧+T',
  },
  {
    id: 'powershell',
    locked: true,
    labelKey: 'launcher.itemPowerShell',
    defaultLabel: 'New Terminal: PowerShell',
    tooltipKey: 'launcher.newPowerShell',
    defaultTooltip: 'Terminal: PowerShell',
    shortcut: ['Ctrl', '⇧', 'T'],
    shortcutBadge: 'Ctrl+⇧+T',
  },
  {
    id: 'cmd',
    labelKey: 'launcher.itemCmd',
    defaultLabel: 'New Terminal: CMD Prompt',
    tooltipKey: 'launcher.newCmd',
    defaultTooltip: 'Terminal: CMD Prompt',
  },
  {
    id: 'gitbash',
    labelKey: 'launcher.itemGitBash',
    defaultLabel: 'New Terminal: Git Bash',
    tooltipKey: 'launcher.newGitBash',
    defaultTooltip: 'Terminal: Git Bash',
  },
  { id: 'chat', labelKey: 'launcher.newChat', defaultLabel: 'New Chat', tooltipKey: 'launcher.newChat', defaultTooltip: 'New Chat' },
  { id: 'browser', labelKey: 'launcher.newBrowser', defaultLabel: 'New Browser Tab', tooltipKey: 'launcher.newBrowser', defaultTooltip: 'New Browser Tab' },
  { id: 'markdown', labelKey: 'launcher.newMarkdown', defaultLabel: 'New Markdown', tooltipKey: 'launcher.newMarkdown', defaultTooltip: 'New Markdown' },
  {
    id: 'history',
    labelKey: 'launcher.itemHistory',
    defaultLabel: 'Session History',
    tooltipKey: 'launcher.openHistory',
    defaultTooltip: 'Session History',
    shortcut: ['Ctrl', '⇧', 'H'],
    shortcutBadge: 'Ctrl+⇧+H',
  },
  {
    id: 'accounts',
    labelKey: 'launcher.itemAccounts',
    defaultLabel: 'Accounts',
    tooltipKey: 'launcher.openAccounts',
    defaultTooltip: 'Accounts',
  },
  {
    id: 'remote',
    labelKey: 'launcher.itemRemote',
    defaultLabel: 'Mobile Remote',
    tooltipKey: 'launcher.openRemote',
    defaultTooltip: 'Mobile Remote',
  },
];

const QUICK_ACTION_MAP: Record<QuickActionId, QuickActionDef> = Object.fromEntries(
  QUICK_ACTION_DEFS.map((d) => [d.id, d]),
) as Record<QuickActionId, QuickActionDef>;

interface QuickActionsConfig {
  order: QuickActionId[];
  hidden: QuickActionId[];
  shortcuts?: Partial<Record<QuickActionId, string>>;
}

const DEFAULT_QUICK_CONFIG: QuickActionsConfig = {
  order: ['terminal', 'powershell', 'cmd', 'gitbash', 'browser', 'markdown', 'chat', 'remote', 'history', 'accounts'],
  hidden: [],
  shortcuts: {},
};

const QUICK_CONFIG_KEY = 'tako_plus_menu_actions_v1';

function loadQuickConfig(): QuickActionsConfig {
  try {
    const raw = localStorage.getItem(QUICK_CONFIG_KEY);
    if (!raw) return DEFAULT_QUICK_CONFIG;
    const parsed = JSON.parse(raw);
    const validIds = new Set<QuickActionId>(QUICK_ACTION_DEFS.map((d) => d.id));
    const order: QuickActionId[] = Array.isArray(parsed?.order)
      ? parsed.order.filter((id: QuickActionId) => validIds.has(id))
      : [];
    if (!order.includes('terminal')) {
      const index = order.indexOf('powershell');
      order.splice(index < 0 ? 0 : index, 0, 'terminal');
    }
    for (const def of QUICK_ACTION_DEFS) {
      if (!order.includes(def.id)) order.push(def.id);
    }
    const hidden: QuickActionId[] = Array.isArray(parsed?.hidden)
      ? parsed.hidden.filter((id: QuickActionId) => validIds.has(id) && !QUICK_ACTION_MAP[id].locked)
      : [];
    const shortcuts =
      parsed?.shortcuts && typeof parsed.shortcuts === 'object' ? parsed.shortcuts : {};
    return { order, hidden, shortcuts };
  } catch {
    return DEFAULT_QUICK_CONFIG;
  }
}

function saveQuickConfig(cfg: QuickActionsConfig) {
  try {
    localStorage.setItem(QUICK_CONFIG_KEY, JSON.stringify(cfg));
    pushSyncedPref('plus_menu_actions', cfg);
  } catch {
    // ignore storage errors
  }
}

interface AgentLauncherPref {
  model: string;
  effort: ReasoningEffort;
  fastMode?: boolean;
}

const PREFS_KEY = 'tako_agent_launcher_prefs_v1';

function loadLauncherPrefs(): Record<LauncherAgentId, AgentLauncherPref> {
  const fallback: Record<LauncherAgentId, AgentLauncherPref> = {
    codex: { model: 'gpt-6.1-terra', effort: 'medium', fastMode: false },
    antigravity: { model: 'gemini-4-neon', effort: 'high' },
  };
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    const parsed = raw ? JSON.parse(raw) : {};
    const codexMerged = { ...fallback.codex, ...(parsed?.codex ?? {}) };
    delete codexMerged.accountId;
    const agyMerged = { ...fallback.antigravity, ...(parsed?.antigravity ?? {}) };
    if (!codexMerged.model) codexMerged.model = fallback.codex.model;
    if (!agyMerged.model) agyMerged.model = fallback.antigravity.model;
    return {
      codex: codexMerged,
      antigravity: agyMerged,
    };
  } catch {
    return fallback;
  }
}

function saveLauncherPrefs(prefs: Record<LauncherAgentId, AgentLauncherPref>) {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
    pushSyncedPref('launcher_prefs', prefs);
  } catch {
    // ignore storage errors
  }
}

function buildAgentCommand(agent: LauncherAgentId, pref: AgentLauncherPref, prompt: string, platform?: string): string {
  return buildAgentLaunchCommand(agent, {
    model: pref.model || undefined,
    effort: pref.effort,
    fastMode: agent === 'codex' ? Boolean(pref.fastMode) : undefined,
    prompt,
    platform,
  });
}

function renderQuickActionIcon(id: QuickActionId, sizeClass = 'w-[15px] h-[15px]') {
  switch (id) {
    case 'chat': return <MessageSquare className={sizeClass} />;
    case 'browser': return <Globe className={sizeClass} />;
    case 'markdown': return <FilePlus className={sizeClass} />;
    case 'terminal':
      return <SquareTerminal className={`${sizeClass} text-[#acacac]`} />;
    case 'powershell':
      return <PowerShellIcon className={sizeClass} />;
    case 'cmd':
      return <CmdIcon className={sizeClass} />;
    case 'gitbash':
      return <GitBashIcon className={sizeClass} />;
    case 'history':
      return <History className={`${sizeClass} text-[#acacac]`} />;
    case 'accounts':
      return <Users className={`${sizeClass} text-[#acacac]`} />;
    case 'remote':
      return <Smartphone className={`${sizeClass} text-[#acacac]`} />;
  }
}

function TooltipWithShortcut({ label, shortcut }: { label: string; shortcut?: string[] }) {
  if (!shortcut || shortcut.length === 0) return <>{label}</>;
  return (
    <span className="inline-flex items-center gap-1.5">
      <span>{label}</span>
      <span className="inline-flex items-center gap-0.5">
        {shortcut.map((k, idx) => (
          <React.Fragment key={k}>
            {idx > 0 && <span className="text-[10px] text-[#71717a] px-0.5">+</span>}
            <kbd className="px-1.5 py-0.5 rounded bg-[#71717a]/85 text-[#f0f0f0] text-[10.5px] font-medium leading-none">
              {k}
            </kbd>
          </React.Fragment>
        ))}
      </span>
    </span>
  );
}

interface Props {
  onNewChat?: () => void;
  onNewBrowser?: () => void;
  onNewMarkdown?: () => void;
  anchorPos: { top: number; left: number };
  hostPlatform?: string;
  workspaceTabs: TerminalInfo[];
  codexAccounts: Account[];
  defaultCodexAccountId?: string | null;
  activeProjectId?: string;
  onClose: () => void;
  onSelectTab: (tabId: string) => void;
  onResumeSession: (sessionId: string) => void;
  onLaunchTerminal: (opts: {
    command?: string;
    accountId?: string;
    inNewSplit?: boolean;
    shellOverride?: string;
    titleOverride?: string;
  }) => void;
  onOpenRightPanel: (tab: 'history' | 'accounts' | 'remote') => void;
  onOpenSettings: (tab?: 'general' | 'accounts' | 'agents') => void;
}

export const TabLauncherMenu: React.FC<Props> = ({
  onNewChat,
  onNewBrowser,
  onNewMarkdown,
  anchorPos,
  hostPlatform,
  workspaceTabs,
  codexAccounts,
  defaultCodexAccountId,
  activeProjectId,
  onClose,
  onSelectTab,
  onResumeSession,
  onLaunchTerminal,
  onOpenRightPanel,
  onOpenSettings,
}) => {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const accountQuery = useQuery({
    queryKey: ['launcher-account'],
    queryFn: async () => {
      const { items } = await api.listSettings();
      const value = items.launcher_account as { accountId?: unknown } | undefined;
      return typeof value?.accountId === 'string' ? value.accountId : '';
    },
    refetchOnMount: 'always',
  });
  const accountMutation = useMutation({
    mutationFn: (accountId: string) => api.putSetting('launcher_account', { accountId: accountId || null }),
    onSuccess: (_result, accountId) => qc.setQueryData(['launcher-account'], accountId),
    onError: () => { void showAlert({ title: 'Failed to save account selection', description: 'Please try again.' }); },
  });
  const customizeOverflowRef = useRef<HTMLButtonElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const modelSearchRef = useRef<HTMLInputElement>(null);

  const [query, setQuery] = useState('');
  const [submenu, setSubmenu] = useState<SubmenuView>(null);
  const [modelQuery, setModelQuery] = useState('');
  const [showMoreModels, setShowMoreModels] = useState(false);
  const [promptText, setPromptText] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const [prefs, setPrefs] = useState<Record<LauncherAgentId, AgentLauncherPref>>(() => loadLauncherPrefs());
  const [settingsVersion, setSettingsVersion] = useState(0);
  useEffect(() => {
    const onLauncherUpdated = () => setPrefs(loadLauncherPrefs());
    const onQuickUpdated = () => setQuickConfig(loadQuickConfig());
    const onSettingsUpdated = () => setSettingsVersion((v) => v + 1);
    window.addEventListener('tako:launcher-prefs-updated', onLauncherUpdated);
    window.addEventListener('tako:plus-menu-actions-updated', onQuickUpdated);
    window.addEventListener('tako:settings-updated', onSettingsUpdated);
    return () => {
      window.removeEventListener('tako:launcher-prefs-updated', onLauncherUpdated);
      window.removeEventListener('tako:plus-menu-actions-updated', onQuickUpdated);
      window.removeEventListener('tako:settings-updated', onSettingsUpdated);
    };
  }, []);
  const [quickConfig, setQuickConfig] = useState<QuickActionsConfig>(() => loadQuickConfig());
  const [customizeOverflowOpen, setCustomizeOverflowOpen] = useState(false);
  const [draggingActionId, setDraggingActionId] = useState<QuickActionId | null>(null);
  const [dragOverHidden, setDragOverHidden] = useState(false);
  const [recordingShortcutId, setRecordingShortcutId] = useState<QuickActionId | null>(null);

  useEffect(() => {
    if (!recordingShortcutId) return;
    const onKeyDown = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === 'Escape') {
        setRecordingShortcutId(null);
        return;
      }
      if (e.key === 'Backspace' || e.key === 'Delete') {
        updateQuickConfig((prev) => {
          const nextShortcuts = { ...(prev.shortcuts ?? {}) };
          delete nextShortcuts[recordingShortcutId];
          return { ...prev, shortcuts: nextShortcuts };
        });
        setRecordingShortcutId(null);
        return;
      }
      if (['Control', 'Shift', 'Alt', 'Meta'].includes(e.key)) return;
      const parts: string[] = [];
      if (e.ctrlKey || e.metaKey) parts.push('Ctrl');
      if (e.shiftKey) parts.push('⇧');
      if (e.altKey) parts.push('Alt');
      const keyLabel = e.key.length === 1 ? e.key.toUpperCase() : e.key;
      parts.push(keyLabel);
      const combo = parts.join('+');
      updateQuickConfig((prev) => ({
        ...prev,
        shortcuts: { ...(prev.shortcuts ?? {}), [recordingShortcutId]: combo },
      }));
      setRecordingShortcutId(null);
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [recordingShortcutId]);

  const sessionsQ = useQuery(useSessionListOptions({project_id:activeProjectId}, Boolean(query.trim())));

  useEffect(() => {
    searchInputRef.current?.focus();
  }, []);



  const updatePref = (agent: LauncherAgentId, patch: Partial<AgentLauncherPref>) => {
    setPrefs((prev) => {
      const next = { ...prev, [agent]: { ...prev[agent], ...patch } };
      saveLauncherPrefs(next);
      return next;
    });
  };

  const updateQuickConfig = (updater: (prev: QuickActionsConfig) => QuickActionsConfig) => {
    setQuickConfig((prev) => {
      const next = updater(prev);
      saveQuickConfig(next);
      return next;
    });
  };

  const toggleActionHidden = (id: QuickActionId) => {
    if (QUICK_ACTION_MAP[id].locked) return;
    updateQuickConfig((prev) => {
      const isHidden = prev.hidden.includes(id);
      return {
        ...prev,
        hidden: isHidden ? prev.hidden.filter((h) => h !== id) : [...prev.hidden, id],
      };
    });
  };

  const reorderAction = (sourceId: QuickActionId, targetId: QuickActionId) => {
    if (sourceId === targetId) return;
    updateQuickConfig((prev) => {
      const order = prev.order.filter((id) => id !== sourceId);
      const targetIdx = order.indexOf(targetId);
      order.splice(targetIdx >= 0 ? targetIdx : order.length, 0, sourceId);
      return {
        order,
        hidden: prev.hidden.filter((h) => h !== sourceId),
      };
    });
  };

  const hideActionByDrop = (sourceId: QuickActionId) => {
    if (QUICK_ACTION_MAP[sourceId].locked) return;
    updateQuickConfig((prev) => ({
      ...prev,
      hidden: prev.hidden.includes(sourceId) ? prev.hidden : [...prev.hidden, sourceId],
    }));
  };

  const runQuickAction = (id: QuickActionId) => {
    onClose();
    switch (id) {
      case 'chat': onNewChat?.(); break;
      case 'browser': onNewBrowser?.(); break;
      case 'markdown': onNewMarkdown?.(); break;
      case 'terminal':
        onLaunchTerminal({});
        break;
      case 'powershell':
        onLaunchTerminal({ shellOverride: 'powershell', titleOverride: 'PowerShell' });
        break;
      case 'cmd':
        onLaunchTerminal({ shellOverride: 'cmd', titleOverride: 'cmd' });
        break;
      case 'gitbash':
        onLaunchTerminal({ shellOverride: 'bash', titleOverride: 'Git Bash' });
        break;
      case 'history':
        onOpenRightPanel('history');
        break;
      case 'accounts':
        onOpenRightPanel('accounts');
        break;
      case 'remote':
        onOpenRightPanel('remote');
        break;
    }
  };

  const launchAgent = (agent: LauncherAgentId, inNewSplit = false, useCustomPrompt = false) => {
    if (useCustomPrompt && promptText.trim() && !hostPlatform) {
      void showAlert({ title: t('launcher.hostPlatformUnavailable', 'Host platform unavailable'), description: t('launcher.hostPlatformReconnect', 'Reconnect to the host before launching an agent with a prompt.') });
      return;
    }
    if (agent === 'codex' && (accountQuery.isFetching || accountQuery.isError || accountMutation.isPending)) {
      void showAlert({ title: 'Account selection unavailable', description: 'Wait for the account selection to load or save, then try again.' });
      return;
    }
    const pref = prefs[agent];
    const cmd = buildAgentCommand(agent, pref, useCustomPrompt ? promptText : '', hostPlatform);
    // Only send an explicit launcher account override from SQLite; otherwise let Backend
    // resolve worktree -> project -> global default authoritatively from SQLite.
    const accountId = agent === 'codex' ? (accountQuery.data || undefined) : undefined;
    onClose();
    onLaunchTerminal({
      command: cmd,
      accountId,
      inNewSplit,
      titleOverride: agent === 'codex' ? 'codex' : 'agy',
    });
  };

  const supportsQuickAction = (id: QuickActionId) =>
    id === 'chat' ? Boolean(onNewChat) : id === 'browser' ? Boolean(onNewBrowser) : id === 'markdown' ? Boolean(onNewMarkdown) :
    id === 'terminal' ? hostPlatform !== 'windows' :
      id === 'powershell' || id === 'cmd' || id === 'gitbash' ? hostPlatform === 'windows' : true;

  const visibleQuickActions = quickConfig.order.filter((id) => supportsQuickAction(id) && !quickConfig.hidden.includes(id));

  const hiddenQuickActions = quickConfig.order.filter((id) => supportsQuickAction(id) && quickConfig.hidden.includes(id));

  const trimmedQuery = query.trim().toLowerCase();
  const matchingQuickActions = trimmedQuery ? quickConfig.order.filter(id => supportsQuickAction(id) && (t(QUICK_ACTION_MAP[id].labelKey, QUICK_ACTION_MAP[id].defaultLabel).toLowerCase().includes(trimmedQuery) || QUICK_ACTION_MAP[id].defaultLabel.toLowerCase().includes(trimmedQuery))) : [];

  const matchedTabs = useMemo(() => {
    if (!trimmedQuery) return [];
    return workspaceTabs
      .filter(
        (tab) =>
          tab.title.toLowerCase().includes(trimmedQuery) ||
          (tab.command ?? '').toLowerCase().includes(trimmedQuery) ||
          tab.cwd.toLowerCase().includes(trimmedQuery),
      )
      .slice(0, 5);
  }, [workspaceTabs, trimmedQuery]);

  const matchedSessions = useMemo(() => {
    if (!trimmedQuery) return [];
    const items: SessionSummary[] = sessionsQ.data?.items ?? [];
    return items
      .filter(
        (s) =>
          (s.title ?? '').toLowerCase().includes(trimmedQuery) ||
          (s.first_prompt ?? '').toLowerCase().includes(trimmedQuery) ||
          (s.provider ?? '').toLowerCase().includes(trimmedQuery),
      )
      .slice(0, 4);
  }, [sessionsQ.data, trimmedQuery]);

  const visibleAgents: { id: LauncherAgentId; name: string }[] = useMemo(() => {
    void settingsVersion;
    const cfg = loadSettings();
    const base: { id: LauncherAgentId; name: string }[] = [
      { id: 'codex', name: 'Codex' },
      { id: 'antigravity', name: 'Antigravity' },
    ];
    const all = base.filter((a) => cfg.agentConfigs?.[a.id]?.enabled !== false);
    if (!trimmedQuery) return all;
    return all.filter((a) => a.name.toLowerCase().includes(trimmedQuery));
  }, [trimmedQuery, settingsVersion]);

  const activeAgent = submenu?.kind === 'agent' ? submenu.agent : null;
  const activePref = activeAgent ? prefs[activeAgent] : null;

  useEffect(() => {
    if (!activeAgent || !activePref) return;
    const isLegacySelected = AGENT_MODELS[activeAgent].some(
      (m) => m.id === activePref.model && m.legacy,
    );
    setShowMoreModels(isLegacySelected);
  }, [activeAgent]);

  const filteredModels = useMemo(() => {
    if (!activeAgent) return [];
    const list = AGENT_MODELS[activeAgent];
    const q = modelQuery.trim().toLowerCase();
    if (!q) return list;
    return list.filter((m) => m.label.toLowerCase().includes(q) || m.id.toLowerCase().includes(q));
  }, [activeAgent, modelQuery]);

  const isNarrowViewport = window.innerWidth < 640;
  const mainWidth = isNarrowViewport ? Math.min(340, window.innerWidth - 16) : 288;
  const subWidth = isNarrowViewport
    ? Math.min(360, window.innerWidth - 16)
    : submenu?.kind === 'customize'
      ? 264
      : 416;
  const activePanelWidth = isNarrowViewport && submenu ? subWidth : mainWidth;
  const clampedLeft = isNarrowViewport
    ? Math.max(8, Math.round((window.innerWidth - activePanelWidth) / 2))
    : Math.max(8, Math.min(anchorPos.left, window.innerWidth - mainWidth - 8));
  const openSubOnLeft = !isNarrowViewport && clampedLeft + mainWidth + subWidth + 12 > window.innerWidth;
  const mobileMaxH = Math.max(260, window.innerHeight - anchorPos.top - 16);

  return (
    <PopoverSurface ref={containerRef} style={{ top: anchorPos.top, left: clampedLeft }} className="fixed z-50 flex items-start" onClose={()=>{if(submenu)setSubmenu(null);else onClose();}} point={{x:clampedLeft,y:anchorPos.top}} sideOffset={0}>
      {/* Main "+" Launcher Panel (hidden on narrow mobile when drilled into a submenu) */}
      {(!isNarrowViewport || !submenu) && (
      <div
        style={{ width: mainWidth }}
        className="rounded-[11px] p-[5px] tako-menu tako-menu-enter text-[12px] text-[#e5e5e5]"
      >
        {/* Top Omnibox Search Input */}
        <div className="relative -mx-0.5 -mt-0.5 flex items-center px-2.5 text-[11.5px]">
          <input
            ref={searchInputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && trimmedQuery) {
                e.preventDefault();
                if (matchedTabs.length > 0) {
                  onClose();
                  onSelectTab(matchedTabs[0].id);
                } else if (visibleAgents.length > 0) {
                  launchAgent(visibleAgents[0].id, false, false);
                } else if (matchedSessions.length > 0) {
                  onClose();
                  onResumeSession(matchedSessions[0].id);
                } else if (matchingQuickActions.length > 0) {
                  runQuickAction(matchingQuickActions[0]);
                }
              }
            }}
            placeholder={t('launcher.searchPlaceholder', 'Search open tabs, history, files, URLs, agents...')}
            className="w-full h-7 bg-transparent text-[11px] font-normal text-[#f0f0f0] placeholder:text-[#acacac] focus:outline-none"
          />
        </div>

        <div className="-mx-[5px] my-[5px] h-px bg-white/10" />

        {matchingQuickActions.length > 0 && <div className="space-y-0.5 pb-1">{matchingQuickActions.map(id => <button key={id} type="button" onClick={() => runQuickAction(id)} className="flex min-h-7 w-full items-center gap-2 rounded-md px-2 text-left text-xs text-[#e5e5e5] hover:bg-white/14">{renderQuickActionIcon(id, 'size-4')}<span>{t(QUICK_ACTION_MAP[id].labelKey, QUICK_ACTION_MAP[id].defaultLabel)}</span></button>)}</div>}

        {/* Quick Action Icon Row */}
        <div className="flex items-center gap-0.5">
          <div className="flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto no-scrollbar" role="toolbar" aria-label="Create tab" onKeyDown={(event) => {
            if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
            const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'));
            const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
            if (index < 0 || buttons.length === 0) return;
            event.preventDefault();
            buttons[(index + (event.key === 'ArrowRight' ? 1 : -1) + buttons.length) % buttons.length].focus();
          }}>
            {visibleQuickActions.map((id) => {
              const def = QUICK_ACTION_MAP[id];
              return (
                <TakoTooltip
                  key={id}
                  content={
                    <TooltipWithShortcut
                      label={t(def.tooltipKey, def.defaultTooltip)}
                      shortcut={def.shortcut}
                    />
                  }
                >
                  <button
                    type="button"
                    aria-label={t(def.defaultLabel === 'New Chat' ? 'launcher.newChat' : def.labelKey, def.defaultLabel)}
                    onClick={() => runQuickAction(id)}
                    className="flex h-7 w-9 shrink-0 items-center justify-center rounded-[7px] text-[#acacac] hover:bg-white/14 focus-visible:bg-white/14 focus-visible:outline-none transition-colors cursor-pointer"
                  >
                    {renderQuickActionIcon(id, 'size-4')}
                  </button>
                </TakoTooltip>
              );
            })}
          </div>

          <span className="flex h-[26px] shrink-0 items-center gap-1 pl-0.5">
            <span className="h-3.5 w-px bg-white/10" />
            <button
              type="button"
              onMouseEnter={() => {
                setCustomizeOverflowOpen(false);
                setSubmenu({ kind: 'customize' });
              }}
              onClick={() => {
                setCustomizeOverflowOpen(false);
                setSubmenu((prev) => (prev?.kind === 'customize' ? null : { kind: 'customize' }));
              }}
              aria-label={t('launcher.customizeMenuTooltip', 'Customize + menu')}
              className={`flex size-[26px] items-center justify-center rounded-[6px] transition-colors cursor-pointer ${
                submenu?.kind === 'customize'
                  ? 'bg-white/14 text-[#f0f0f0]'
                  : 'text-[#acacac]/80 hover:text-[#f0f0f0] hover:bg-white/14'
              }`}
            >
              <Settings className="size-3.5" />
            </button>
          </span>
        </div>

        <div className="-mx-[5px] my-[5px] h-px bg-white/10" />

        {/* Search Results (when user types a query) */}
        {trimmedQuery && (matchedTabs.length > 0 || matchedSessions.length > 0) && (
          <div className="p-1 border-b border-white/[0.08] space-y-1 max-h-44 overflow-y-auto">
            {matchedTabs.length > 0 && (
              <div>
                <div className="px-2 py-0.5 text-[10px] uppercase tracking-wider text-[#737373]">
                  {t('launcher.openTabsSection', 'Open Tabs')}
                </div>
                {matchedTabs.map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => {
                      onClose();
                      onSelectTab(tab.id);
                    }}
                    className="w-full flex items-center gap-2 px-2 py-1 rounded-md hover:bg-white/[0.07] text-left cursor-pointer"
                  >
                    <TerminalIcon className="w-3.5 h-3.5 text-[#acacac] shrink-0" />
                    <span className="truncate text-[#e5e5e5]">{tab.title}</span>
                  </button>
                ))}
              </div>
            )}
            {matchedSessions.length > 0 && (
              <div>
                <div className="px-2 py-0.5 text-[10px] uppercase tracking-wider text-[#737373]">
                  {t('launcher.recentHistorySection', 'History')}
                </div>
                {matchedSessions.map((s) => (
                  <button
                    key={s.id}
                    type="button"
                    onClick={() => {
                      onClose();
                      onResumeSession(s.id);
                    }}
                    className="w-full flex items-center gap-2 px-2 py-1 rounded-md hover:bg-white/[0.07] text-left cursor-pointer"
                  >
                    {s.provider === 'codex' ? (
                      <OpenAIIcon className="w-3.5 h-3.5 text-[#acacac] shrink-0" />
                    ) : (
                      <AntigravityIcon className="w-3.5 h-3.5 shrink-0" />
                    )}
                    <span className="truncate text-[#d4d4d4]">
                      {s.title || s.first_prompt || s.native_session_id}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Agent Split Rows + Agent Settings */}
        <div className="space-y-0.5">
          {(loadSettings().customAgents || []).filter((agent) => agent.enabled !== false && (!trimmedQuery || agent.name.toLowerCase().includes(trimmedQuery))).map((agent) => <button key={agent.id} type="button" className="flex min-h-[30px] w-full items-center gap-2 rounded-md px-2 py-1 text-left text-xs hover:bg-white/14 cursor-pointer" title={agent.command} onClick={() => { onClose(); onLaunchTerminal({command:agent.command,titleOverride:agent.name}); }}><TerminalIcon className="size-3.5 shrink-0 text-[#acacac]"/><span className="truncate">{agent.name}</span></button>)}
          {visibleAgents.map((agent) => {
            const isSubOpen = activeAgent === agent.id;
            return (
              <div
                key={agent.id}
                className={`flex items-center min-h-[30px] rounded-[6px] overflow-hidden transition-colors ${
                  isSubOpen ? 'bg-white/14 text-white' : 'hover:bg-white/14 text-[#e5e5e5]'
                }`}
              >
                <button
                  type="button"
                  onClick={() => launchAgent(agent.id, false, false)}
                  onMouseEnter={() => {
                    if (submenu?.kind === 'agent' && submenu.agent !== agent.id) {
                      setSubmenu({ kind: 'agent', agent: agent.id });
                      setModelQuery('');
                    }
                  }}
                  className="flex-1 min-h-[30px] flex items-center gap-2 px-2 py-1 text-left cursor-pointer min-w-0"
                >
                  {agent.id === 'codex' ? (
                    <OpenAIIcon className="size-[14px] text-[#e5e5e5] shrink-0" />
                  ) : (
                    <AntigravityIcon className="size-[14px] shrink-0" />
                  )}
                  <span className="font-medium text-[12px] leading-4 truncate">{agent.name}</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setSubmenu((prev) =>
                      prev?.kind === 'agent' && prev.agent === agent.id
                        ? null
                        : { kind: 'agent', agent: agent.id },
                    );
                    setModelQuery('');
                    setTimeout(() => modelSearchRef.current?.focus(), 0);
                  }}
                  onMouseEnter={() => {
                    setSubmenu({ kind: 'agent', agent: agent.id });
                    setModelQuery('');
                  }}
                  className={`self-stretch px-2 border-l border-white/10 flex items-center transition-colors cursor-pointer ${
                    isSubOpen ? 'text-white bg-white/[0.06]' : 'text-[#acacac] hover:text-white'
                  }`}
                >
                  <ChevronRight className="size-3 opacity-70" />
                </button>
              </div>
            );
          })}

          <button
            type="button"
            onClick={() => {
              onClose();
              onOpenSettings('agents');
            }}
            className="w-full flex items-center gap-2 px-2 py-[5px] rounded-[6px] text-[12px] leading-4 font-normal text-[#e5e5e5] hover:bg-white/14 transition-colors text-left cursor-pointer"
          >
            <Settings className="size-[14px] text-[#acacac]" />
            <span>{t('launcher.agentSettings', 'Agent settings...')}</span>
          </button>
        </div>
      </div>
      )}

      {/* Customize "+" Menu Submenu (in-place drill-in on mobile, side-by-side on desktop) */}
      {submenu?.kind === 'customize' && (
        <div
          key="customize"
          style={
            isNarrowViewport
              ? { width: subWidth, maxHeight: mobileMaxH }
              : {
                  position: 'absolute',
                  top: 38,
                  ...(openSubOnLeft ? { right: mainWidth - 6 } : { left: mainWidth - 6 }),
                }
          }
          className={`${isNarrowViewport ? 'overflow-y-auto' : 'w-[264px]'} rounded-[11px] p-[5px] tako-menu text-[12px] text-[#e5e5e5] ${
            isNarrowViewport
              ? 'tako-menu-enter'
              : openSubOnLeft
                ? 'tako-submenu-enter-left'
                : 'tako-submenu-enter-right'
          }`}
        >
          {isNarrowViewport && (
            <div className="flex items-center gap-2 px-1.5 pb-1.5 mb-1 border-b border-white/10">
              <button
                type="button"
                onClick={() => setSubmenu(null)}
                className="flex items-center gap-1 px-1.5 py-1 rounded-md text-[#acacac] hover:text-[#f0f0f0] hover:bg-white/[0.08] cursor-pointer"
              >
                <ArrowLeft className="size-3.5" />
                <span className="text-[11.5px] font-medium">{t('common.back', 'Back')}</span>
              </button>
            </div>
          )}
          {/* Header: In the + menu + overflow menu */}
          <div className="flex items-center justify-between pr-0.5 relative">
            <div className="px-2 pt-[4px] pb-[2px] text-[10.5px] font-semibold text-[#acacac]">
              {t('launcher.inPlusMenu', 'In the + menu')}
            </div>
            <div className="relative">
              <button
                type="button"
                ref={customizeOverflowRef} {...menuTrigger(() => setCustomizeOverflowOpen((v) => !v))}
                className="flex h-5 items-center justify-center rounded-md px-1 text-[#acacac] hover:bg-white/14 hover:text-[#f0f0f0] cursor-pointer"
              >
                <MoreVertical className="size-3" />
              </button>
              <RetainedOverlay>{customizeOverflowOpen && (
                <MenuSurface className="absolute right-0 top-5 z-20 w-40 rounded-[10px] p-[5px] tako-menu text-[11.5px]" onClose={()=>setCustomizeOverflowOpen(false)} anchor={customizeOverflowRef.current} align="end">
                  <button
                    type="button"
                    onClick={() => {
                      updateQuickConfig(() => DEFAULT_QUICK_CONFIG);
                      setCustomizeOverflowOpen(false);
                    }}
                    className="w-full text-left px-2 py-1 rounded-md hover:bg-white/14 text-[#e5e5e5] leading-4 cursor-pointer"
                  >
                    {t('launcher.resetPlusMenu', 'Reset Order')}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setCustomizeOverflowOpen(false);
                      onClose();
                      onOpenSettings('general');
                    }}
                    className="w-full text-left px-2 py-1 rounded-md hover:bg-white/14 text-[#d4d4d4] leading-4 cursor-pointer"
                  >
                    {t('launcher.openAllSettings', 'All Keyboard Shortcuts…')}
                  </button>
                </MenuSurface>
              )}</RetainedOverlay>
            </div>
          </div>

          {/* Visible Quick Actions List */}
          <div>
            {visibleQuickActions.map((id) => {
              const def = QUICK_ACTION_MAP[id];
              const effectiveShortcut = quickConfig.shortcuts?.[id] ?? def.shortcutBadge;
              const isRecording = recordingShortcutId === id;
              return (
                <div
                  key={id}
                  draggable
                  onDragStart={() => setDraggingActionId(id)}
                  onDragEnd={() => {
                    setDraggingActionId(null);
                    setDragOverHidden(false);
                  }}
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={(e) => {
                    e.preventDefault();
                    if (draggingActionId && draggingActionId !== id) {
                      reorderAction(draggingActionId, id);
                    }
                    setDraggingActionId(null);
                  }}
                  className={`group/row flex items-center gap-1.5 py-[2.5px] pr-1 pl-0.5 rounded-md text-[12px] leading-4 font-normal hover:bg-white/14 transition-colors ${
                    draggingActionId === id ? 'opacity-45' : ''
                  }`}
                >
                  <span className="flex h-4 w-3.5 cursor-grab items-center justify-center text-[#acacac]/60 hover:text-[#f0f0f0] active:cursor-grabbing shrink-0">
                    <GripVertical className="size-3" />
                  </span>
                  <span className="flex shrink-0 text-[#acacac]">
                    {renderQuickActionIcon(id, 'size-[14px]')}
                  </span>
                  <span className="min-w-0 flex-1 truncate text-[#f0f0f0]">
                    {t(def.labelKey, def.defaultLabel)}
                  </span>
                  <div className="flex items-center gap-1 shrink-0">
                    {effectiveShortcut || isRecording ? (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setRecordingShortcutId((prev) => (prev === id ? null : id));
                        }}
                        className={`flex h-[19px] shrink-0 items-center justify-center rounded-[5px] border px-1.5 text-[10px] font-medium transition-colors cursor-pointer ${
                          isRecording
                            ? 'border-white/40 bg-white/14 text-white'
                            : 'border-white/15 text-[#acacac] hover:border-white/30 hover:text-[#f0f0f0]'
                        }`}
                      >
                        {isRecording ? t('launcher.pressKeys', 'Press keys…') : effectiveShortcut}
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setRecordingShortcutId(id);
                        }}
                        className="hidden group-hover/row:flex h-[19px] shrink-0 items-center justify-center rounded-[5px] border border-dashed border-white/15 px-1.5 text-[10px] text-[#acacac] hover:border-white/30 hover:text-[#f0f0f0] cursor-pointer"
                      >
                        {t('launcher.addShortcut', 'Add shortcut')}
                      </button>
                    )}
                    {def.locked ? (
                      <TakoTooltip content={t('launcher.pinnedDefault', 'Always shown')} side="top">
                        <span className="flex h-[19px] min-w-[19px] items-center justify-center text-[#acacac]">
                          <Lock className="size-3" />
                        </span>
                      </TakoTooltip>
                    ) : (
                      <TakoTooltip content={t('launcher.hideItem', 'Hide')} side="top">
                        <button
                          type="button"
                          onClick={() => toggleActionHidden(id)}
                          className="flex h-[19px] min-w-[19px] items-center justify-center rounded text-[#acacac] hover:text-[#f0f0f0] cursor-pointer"
                        >
                          <Eye className="size-3" />
                        </button>
                      </TakoTooltip>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          {/* Hidden Section Separator + Label + Dashed Empty Box */}
          <div className="-mx-[5px] my-[5px] h-px bg-white/10" />
          <div className="px-2 pt-[3px] pb-[3px] text-[10.5px] font-semibold text-[#acacac]">
            <span className="flex items-center gap-1">
              <span>{t('launcher.hiddenSection', 'Hidden')}</span>
              <TakoTooltip
                content={t('launcher.hiddenHint', 'Hidden items still open from search and their shortcuts.')}
                side="top"
              >
                <span className="inline-flex size-3.5 items-center justify-center rounded-sm text-[#acacac]/70 hover:text-[#f0f0f0] cursor-help">
                  <Info className="size-3" />
                </span>
              </TakoTooltip>
            </span>
          </div>

          {hiddenQuickActions.length > 0 ? (
            <div>
              {hiddenQuickActions.map((id) => {
                const def = QUICK_ACTION_MAP[id];
                return (
                  <div
                    key={id}
                    className="flex items-center gap-1.5 py-[2.5px] pr-1 pl-0.5 rounded-md text-[12px] leading-4 hover:bg-white/14 text-[#acacac]"
                  >
                    <span className="flex h-4 w-3.5 items-center justify-center text-[#acacac]/40 shrink-0">
                      <GripVertical className="size-3" />
                    </span>
                    <span className="flex shrink-0 opacity-60">
                      {renderQuickActionIcon(id, 'size-[14px]')}
                    </span>
                    <span className="min-w-0 flex-1 truncate">{t(def.labelKey, def.defaultLabel)}</span>
                    <TakoTooltip content={t('launcher.showItem', 'Show')} side="top">
                      <button
                        type="button"
                        onClick={() => toggleActionHidden(id)}
                        className="flex h-[19px] min-w-[19px] items-center justify-center rounded text-[#acacac] hover:text-[#f0f0f0] cursor-pointer"
                      >
                        <EyeOff className="size-3" />
                      </button>
                    </TakoTooltip>
                  </div>
                );
              })}
            </div>
          ) : (
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setDragOverHidden(true);
              }}
              onDragLeave={() => setDragOverHidden(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDragOverHidden(false);
                if (draggingActionId) {
                  hideActionByDrop(draggingActionId);
                  setDraggingActionId(null);
                }
              }}
              className={`mx-0.5 mb-0.5 flex h-6 items-center justify-center rounded-md border border-dashed text-[10.5px] transition-colors ${
                dragOverHidden
                  ? 'border-white/30 bg-white/10 text-[#f0f0f0]'
                  : 'border-white/15 text-[#acacac]'
              }`}
            >
              {t('launcher.dragToHide', 'Drag items here to hide them')}
            </div>
          )}
        </div>
      )}

      {/* Agent Configuration Submenu (in-place drill-in on mobile, side-by-side on desktop) */}
      {activeAgent && activePref && (
        <div
          key={activeAgent}
          style={
            isNarrowViewport
              ? { width: subWidth, maxHeight: mobileMaxH }
              : {
                  position: 'absolute',
                  top: 72,
                  ...(openSubOnLeft ? { right: mainWidth - 6 } : { left: mainWidth - 6 }),
                }
          }
          className={`${isNarrowViewport ? 'overflow-y-auto' : 'w-[416px]'} rounded-[12px] tako-menu text-xs text-[#e5e5e5] overflow-hidden ${
            isNarrowViewport
              ? 'tako-menu-enter'
              : openSubOnLeft
                ? 'tako-submenu-enter-left'
                : 'tako-submenu-enter-right'
          }`}
        >
          {/* Mobile Back Header */}
          {isNarrowViewport && (
            <div className="px-2.5 py-2 border-b border-white/[0.08] flex items-center justify-between bg-white/[0.02]">
              <button
                type="button"
                onClick={() => setSubmenu(null)}
                className="flex items-center gap-1.5 px-1.5 py-1 rounded-md text-[#acacac] hover:text-[#f0f0f0] active:bg-white/[0.08] cursor-pointer"
              >
                <ArrowLeft className="size-3.5" />
                <span className="text-[11.5px] font-medium">{t('common.back', 'Back')}</span>
              </button>
              <span className="flex items-center gap-1.5 text-[12px] font-semibold text-[#f0f0f0] pr-1">
                {activeAgent === 'codex' ? (
                  <OpenAIIcon className="size-3.5 text-[#e5e5e5]" />
                ) : (
                  <AntigravityIcon className="size-3.5" />
                )}
                <span>{activeAgent === 'codex' ? 'Codex' : 'Antigravity'}</span>
              </span>
            </div>
          )}
          {/* Model Search Header (36px height, px-2.5, 13px text) */}
          <div className="h-9 px-2.5 border-b border-white/[0.08] flex items-center gap-2">
            <Search className="size-3.5 text-[#acacac] opacity-50 shrink-0" />
            <input
              ref={modelSearchRef}
              value={modelQuery}
              onChange={(e) => setModelQuery(e.target.value)}
              placeholder={
                activeAgent === 'codex'
                  ? t('launcher.searchCodexModels', 'Search Codex models...')
                  : t('launcher.searchAntigravityModels', 'Search Antigravity models...')
              }
              className="flex-1 h-9 bg-transparent text-[13px] text-[#f0f0f0] placeholder:text-[#737373] focus:outline-none"
            />
            <TakoTooltip content={t('launcher.refreshModels', 'Refresh models')}>
              <button
                type="button"
                onClick={() => {
                  setRefreshing(true);
                  setTimeout(() => setRefreshing(false), 500);
                }}
                className="p-1 rounded hover:bg-white/[0.08] text-[#acacac] hover:text-[#f0f0f0] cursor-pointer"
              >
                <RefreshCw className={`size-3.5 ${refreshing ? 'animate-spin' : ''}`} />
              </button>
            </TakoTooltip>
          </div>

          {/* Model List (36px full-width flat rows, max-h-56, no vertical list padding) */}
          <div className="max-h-56 overflow-y-auto">
            {(() => {
              const hasSearch = modelQuery.trim().length > 0;
              const primaryModels = hasSearch
                ? filteredModels
                : filteredModels.filter((m) => !m.legacy);
              const legacyModels = hasSearch
                ? []
                : filteredModels.filter((m) => Boolean(m.legacy));
              const shownLegacy = showMoreModels ? legacyModels : [];
              const renderModelRow = (m: AgentModelOption) => {
                const selected = activePref.model === m.id;
                return (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => updatePref(activeAgent, { model: m.id })}
                    className={`w-full h-9 flex items-center justify-between gap-2 px-2.5 text-[13px] font-normal text-left transition-colors cursor-pointer ${
                      selected
                        ? 'bg-white/[0.1] text-[#f0f0f0]'
                        : 'text-[#e5e5e5] hover:bg-white/[0.06] hover:text-white'
                    }`}
                  >
                    <span className="min-w-0 flex-1 truncate">{m.label}</span>
                    <span className="flex size-3.5 shrink-0 items-center justify-center">
                      {selected ? <Check className="size-3.5 text-[#acacac]" /> : null}
                    </span>
                  </button>
                );
              };
              return (
                <>
                  {primaryModels.map(renderModelRow)}
                  {shownLegacy.map(renderModelRow)}
                  {legacyModels.length > 0 && (
                    <button
                      type="button"
                      aria-expanded={showMoreModels}
                      onClick={() => setShowMoreModels((v) => !v)}
                      className="w-full h-9 flex items-center justify-between gap-2 px-2.5 text-[13px] font-normal text-[#e5e5e5] hover:bg-white/[0.06] hover:text-white text-left transition-colors cursor-pointer"
                    >
                      <span>
                        {t('launcher.moreModels', 'More models ({{count}})', {
                          count: legacyModels.length,
                        })}
                      </span>
                      <ChevronRight
                        className={`ml-auto size-3.5 text-[#acacac] transition-transform ${
                          showMoreModels ? 'rotate-90' : ''
                        }`}
                      />
                    </button>
                  )}
                  {filteredModels.length === 0 && (
                    <div className="flex h-9 items-center px-2.5 text-xs text-[#737373]">
                      {t('launcher.noMatchingModels', 'No matching models.')}
                    </div>
                  )}
                </>
              );
            })()}
          </div>

          {/* Codex Account Selector */}
          {activeAgent === 'codex' && codexAccounts.length > 0 && (
            <div className="min-h-9 px-2.5 py-1.5 border-t border-white/[0.08] flex items-center gap-2">
              <span className="text-xs text-[#acacac] shrink-0">
                {t('launcher.accountLabel', 'Account')}
              </span>
              <TakoSelect
                size="sm"
                value={accountQuery.data ?? ''}
                disabled={accountQuery.isFetching || accountQuery.isError || accountMutation.isPending}
                onChange={(v) => accountMutation.mutate(v)}
                className="flex-1 min-w-0 bg-white/[0.04] border-white/[0.09]"
                options={[
                  { value: '', label: t('worktree.projectOrGlobalDefault', '(Project / Global Default)') },
                  ...codexAccounts.map((acc) => {
                    const label =
                      acc.email && (/^[0-9a-f]{12,64}$/i.test(acc.display_name) || acc.display_name === 'Codex Default')
                        ? acc.email
                        : acc.display_name;
                    return {
                      value: acc.id,
                      label: `${label}${acc.plan_label ? ` (${acc.plan_label})` : ''}`,
                    };
                  }),
                ]}
              />
            </div>
          )}

          {/* Reasoning Effort Selector + Codex Fast Mode Toggle (min-h-9, px-2.5 py-1.5, h-6 controls) */}
          <div className="min-h-9 px-2.5 py-1.5 border-t border-white/[0.08] flex flex-wrap sm:flex-nowrap items-center justify-between gap-2">
            <div className="flex flex-wrap sm:flex-nowrap items-center gap-0.5">
              {EFFORT_OPTIONS.map((opt) => {
                const isSelected = activePref.effort === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => updatePref(activeAgent, { effort: opt.id })}
                    className={`h-6 px-1.5 rounded-md text-xs font-medium whitespace-nowrap transition-colors cursor-pointer ${
                      isSelected
                        ? 'bg-white/[0.14] text-[#f0f0f0]'
                        : 'text-[#acacac] hover:text-[#f0f0f0]'
                    }`}
                  >
                    {t(opt.labelKey, opt.defaultLabel)}
                  </button>
                );
              })}
            </div>
            {activeAgent === 'codex' && (
              <button
                type="button"
                onClick={() => updatePref('codex', { fastMode: !activePref.fastMode })}
                aria-pressed={Boolean(activePref.fastMode)}
                title={t('launcher.fastModeTooltip', 'Enable Codex Fast mode (-c service_tier="fast")')}
                className={`inline-flex h-6 items-center gap-1.5 px-2 rounded-md text-xs font-medium border whitespace-nowrap transition-colors shrink-0 cursor-pointer ${
                  activePref.fastMode
                    ? 'border-transparent bg-white/[0.16] text-[#f0f0f0]'
                    : 'bg-transparent border-white/[0.14] text-[#acacac] hover:text-[#f0f0f0] hover:bg-white/[0.06]'
                }`}
              >
                <Zap className={`size-3 ${activePref.fastMode ? 'text-amber-300' : ''}`} />
                <span>{t('launcher.fastMode', 'Fast')}</span>
              </button>
            )}
          </div>

          {/* Optional Prompt Input (border-t, px-2 pt-2 pb-2) */}
          <div className="border-t border-white/[0.08] px-2 pt-2 pb-2">
            <input
              value={promptText}
              onChange={(e) => setPromptText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  launchAgent(activeAgent, e.ctrlKey || e.metaKey, true);
                }
              }}
              placeholder={t('launcher.promptPlaceholder', 'Add a prompt (optional): / for skills, @ for files')}
              className="w-full h-9 rounded-[10px] bg-transparent border border-white/[0.12] px-3 text-[13px] text-[#f0f0f0] placeholder:text-[#737373] focus:outline-none focus:border-white/25"
            />
          </div>

          {/* Footer Action Buttons (px-2 pb-2, equal-width grid, h-8 rounded-md text-sm) */}
          <div className="px-2 pb-2 grid w-full auto-cols-fr grid-flow-col gap-2">
            <button
              type="button"
              onClick={() => launchAgent(activeAgent, true, true)}
              className="min-w-0 w-full h-8 flex items-center gap-1.5 px-2.5 rounded-md bg-white/[0.04] hover:bg-white/[0.09] border border-white/[0.12] text-[#f0f0f0] font-medium text-sm transition-colors cursor-pointer"
            >
              <Columns2 className="size-4 text-[#d4d4d4] shrink-0" />
              <span className="mr-auto truncate">{t('launcher.launchSplit', 'Launch split')}</span>
              <span className="text-[10px] opacity-60 font-sans shrink-0">Ctrl + ↵</span>
            </button>
            <button
              type="button"
              onClick={() => launchAgent(activeAgent, false, true)}
              className="min-w-0 w-full h-8 flex items-center gap-1.5 px-2.5 rounded-md bg-[#f0f0f0] hover:bg-white text-[#0a0a0a] font-medium text-sm transition-colors cursor-pointer"
            >
              <SquareTerminal className="size-4 text-[#0a0a0a] shrink-0" />
              <span className="mr-auto truncate">{t('launcher.launchTerminal', 'Launch terminal')}</span>
              <span className="text-[10px] opacity-60 font-sans shrink-0">↵</span>
            </button>
          </div>
        </div>
      )}
    </PopoverSurface>
  );
};
