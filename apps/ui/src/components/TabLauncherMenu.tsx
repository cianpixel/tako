import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Account, api, SessionSummary, TerminalInfo } from '../api/client';
import { AntigravityIcon, CmdIcon, GitBashIcon, OpenAIIcon, PowerShellIcon } from './ProviderIcons';
import { TakoTooltip } from './TakoTooltip';
import { useTranslation } from '../i18n';
import {
  Check,
  ChevronRight,
  Columns2,
  Eye,
  EyeOff,
  GripVertical,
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
} from 'lucide-react';

export type LauncherAgentId = 'codex' | 'antigravity';
export type ReasoningEffort = 'default' | 'low' | 'medium' | 'high' | 'xhigh';
type QuickActionId = 'powershell' | 'cmd' | 'gitbash' | 'history' | 'accounts' | 'remote';
type SubmenuView = { kind: 'agent'; agent: LauncherAgentId } | { kind: 'customize' } | null;

interface AgentModelOption {
  id: string;
  label: string;
}

const AGENT_MODELS: Record<LauncherAgentId, AgentModelOption[]> = {
  codex: [
    { id: '', label: 'Default (CLI config)' },
    { id: 'gpt-5.4', label: 'GPT-5.4' },
    { id: 'gpt-5.3-codex', label: 'GPT-5.3 Codex' },
    { id: 'gpt-5.2-codex', label: 'GPT-5.2 Codex' },
    { id: 'gpt-5.1-codex', label: 'GPT-5.1 Codex' },
    { id: 'o3', label: 'o3' },
    { id: 'o4-mini', label: 'o4-mini' },
  ],
  antigravity: [
    { id: '', label: 'Default (CLI config)' },
    { id: 'gemini-4-neon', label: 'Gemini 4 Neon' },
    { id: 'gemini-4-carbon', label: 'Gemini 4 Carbon' },
    { id: 'gemini-4-argon', label: 'Gemini 4 Argon' },
    { id: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen' },
    { id: 'orchestrator-neon', label: 'Orchestrator (Neon)' },
    { id: 'orchestrator-carbon', label: 'Orchestrator (Carbon)' },
  ],
};

const EFFORT_OPTIONS: { id: ReasoningEffort; labelKey: string; defaultLabel: string }[] = [
  { id: 'default', labelKey: 'launcher.effortDefault', defaultLabel: 'Default' },
  { id: 'low', labelKey: 'launcher.effortLow', defaultLabel: 'Low' },
  { id: 'medium', labelKey: 'launcher.effortMed', defaultLabel: 'Med' },
  { id: 'high', labelKey: 'launcher.effortHigh', defaultLabel: 'High' },
  { id: 'xhigh', labelKey: 'launcher.effortXHigh', defaultLabel: 'XHigh' },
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
  order: QUICK_ACTION_DEFS.map((d) => d.id),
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
  } catch {
    // ignore storage errors
  }
}

interface AgentLauncherPref {
  model: string;
  effort: ReasoningEffort;
  accountId?: string;
}

const PREFS_KEY = 'tako_agent_launcher_prefs_v1';

function loadLauncherPrefs(): Record<LauncherAgentId, AgentLauncherPref> {
  const fallback: Record<LauncherAgentId, AgentLauncherPref> = {
    codex: { model: '', effort: 'default' },
    antigravity: { model: '', effort: 'high' },
  };
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw);
    return {
      codex: { ...fallback.codex, ...(parsed?.codex ?? {}) },
      antigravity: { ...fallback.antigravity, ...(parsed?.antigravity ?? {}) },
    };
  } catch {
    return fallback;
  }
}

function saveLauncherPrefs(prefs: Record<LauncherAgentId, AgentLauncherPref>) {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // ignore storage errors
  }
}

function quoteShellArg(arg: string): string {
  const clean = arg.replace(/\r?\n/g, ' ').trim();
  const escaped = clean.replace(/"/g, '\\"');
  return `"${escaped}"`;
}

function buildAgentCommand(agent: LauncherAgentId, pref: AgentLauncherPref, prompt: string): string {
  if (agent === 'codex') {
    const parts = ['codex'];
    if (pref.model) {
      parts.push('-m', pref.model);
    }
    if (pref.effort && pref.effort !== 'default') {
      parts.push('-c', `model_reasoning_effort="${pref.effort}"`);
    }
    if (prompt.trim()) {
      parts.push(quoteShellArg(prompt));
    }
    return parts.join(' ');
  }

  const parts = ['agy'];
  if (pref.model) {
    parts.push('--model', pref.model);
  }
  if (pref.effort && pref.effort !== 'default') {
    parts.push('--effort', pref.effort);
  }
  if (prompt.trim()) {
    parts.push(quoteShellArg(prompt));
  }
  return parts.join(' ');
}

function renderQuickActionIcon(id: QuickActionId, sizeClass = 'w-[15px] h-[15px]') {
  switch (id) {
    case 'powershell':
      return <PowerShellIcon className={sizeClass} />;
    case 'cmd':
      return <CmdIcon className={sizeClass} />;
    case 'gitbash':
      return <GitBashIcon className={sizeClass} />;
    case 'history':
      return <History className={`${sizeClass} text-[#a1a1aa]`} />;
    case 'accounts':
      return <Users className={`${sizeClass} text-[#a1a1aa]`} />;
    case 'remote':
      return <Smartphone className={`${sizeClass} text-[#a1a1aa]`} />;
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
            <kbd className="px-1.5 py-0.5 rounded bg-[#71717a]/85 text-[#f4f4f5] text-[10.5px] font-medium leading-none">
              {k}
            </kbd>
          </React.Fragment>
        ))}
      </span>
    </span>
  );
}

interface Props {
  anchorPos: { top: number; left: number };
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
  onOpenSettings: (tab?: 'general' | 'accounts') => void;
}

export const TabLauncherMenu: React.FC<Props> = ({
  anchorPos,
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
  const containerRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const modelSearchRef = useRef<HTMLInputElement>(null);

  const [query, setQuery] = useState('');
  const [submenu, setSubmenu] = useState<SubmenuView>(null);
  const [modelQuery, setModelQuery] = useState('');
  const [promptText, setPromptText] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const [prefs, setPrefs] = useState<Record<LauncherAgentId, AgentLauncherPref>>(() => loadLauncherPrefs());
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

  const sessionsQ = useQuery({
    queryKey: ['sessions', activeProjectId ?? 'all', 'launcher'],
    queryFn: () => api.listSessions({ project_id: activeProjectId }),
    staleTime: 15000,
  });

  useEffect(() => {
    searchInputRef.current?.focus();
  }, []);

  useEffect(() => {
    const onMouseDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (containerRef.current?.contains(target)) return;
      onClose();
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        if (submenu) {
          setSubmenu(null);
          searchInputRef.current?.focus();
        } else {
          onClose();
        }
      }
    };
    window.addEventListener('mousedown', onMouseDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('mousedown', onMouseDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [submenu, onClose]);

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
      case 'powershell':
        onLaunchTerminal({ shellOverride: 'pwsh', titleOverride: 'PowerShell' });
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
    const pref = prefs[agent];
    const cmd = buildAgentCommand(agent, pref, useCustomPrompt ? promptText : '');
    const accountId =
      agent === 'codex' ? (pref.accountId || defaultCodexAccountId || undefined) : undefined;
    onClose();
    onLaunchTerminal({
      command: cmd,
      accountId,
      inNewSplit,
      titleOverride: agent === 'codex' ? 'codex' : 'agy',
    });
  };

  const visibleQuickActions = useMemo(
    () => quickConfig.order.filter((id) => !quickConfig.hidden.includes(id)),
    [quickConfig],
  );

  const hiddenQuickActions = useMemo(
    () => quickConfig.order.filter((id) => quickConfig.hidden.includes(id)),
    [quickConfig],
  );

  const trimmedQuery = query.trim().toLowerCase();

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
    const all: { id: LauncherAgentId; name: string }[] = [
      { id: 'codex', name: 'Codex' },
      { id: 'antigravity', name: 'Antigravity' },
    ];
    if (!trimmedQuery) return all;
    return all.filter((a) => a.name.toLowerCase().includes(trimmedQuery));
  }, [trimmedQuery]);

  const activeAgent = submenu?.kind === 'agent' ? submenu.agent : null;
  const activePref = activeAgent ? prefs[activeAgent] : null;

  const filteredModels = useMemo(() => {
    if (!activeAgent) return [];
    const list = AGENT_MODELS[activeAgent];
    const q = modelQuery.trim().toLowerCase();
    if (!q) return list;
    return list.filter((m) => m.label.toLowerCase().includes(q) || m.id.toLowerCase().includes(q));
  }, [activeAgent, modelQuery]);

  const mainWidth = 248;
  const subWidth = submenu?.kind === 'customize' ? 264 : 308;
  const clampedLeft = Math.max(8, Math.min(anchorPos.left, window.innerWidth - mainWidth - 8));
  const openSubOnLeft = clampedLeft + mainWidth + subWidth + 12 > window.innerWidth;

  return (
    <div
      ref={containerRef}
      style={{ top: anchorPos.top, left: clampedLeft }}
      className="fixed z-50 flex items-start"
    >
      {/* Main "+" Launcher Panel (248px width, 5px surface padding, full-bleed separators) */}
      <div className="w-[248px] rounded-[11px] p-[5px] tako-menu tako-menu-enter text-[12px] text-[#e4e4e7]">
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
                }
              }
            }}
            placeholder={t('launcher.searchPlaceholder', 'Search open tabs, history, files, URLs, agents...')}
            className="w-full h-7 bg-transparent text-[11px] font-normal text-[#f4f4f5] placeholder:text-[#8a8a90] focus:outline-none"
          />
        </div>

        <div className="-mx-[5px] my-[5px] h-px bg-white/10" />

        {/* Quick Action Icon Row */}
        <div className="flex items-center gap-0.5">
          <div className="flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto no-scrollbar">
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
                    onClick={() => runQuickAction(id)}
                    className="flex h-[26px] w-[31px] shrink-0 items-center justify-center rounded-[6px] hover:bg-white/14 transition-colors cursor-pointer"
                  >
                    {renderQuickActionIcon(id, 'size-[14px]')}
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
                  ? 'bg-white/14 text-[#f4f4f5]'
                  : 'text-[#8a8a90]/80 hover:text-[#f4f4f5] hover:bg-white/14'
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
                <div className="px-2 py-0.5 text-[10px] uppercase tracking-wider text-[#73737a]">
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
                    <TerminalIcon className="w-3.5 h-3.5 text-[#8a8a90] shrink-0" />
                    <span className="truncate text-[#e4e4e7]">{tab.title}</span>
                  </button>
                ))}
              </div>
            )}
            {matchedSessions.length > 0 && (
              <div>
                <div className="px-2 py-0.5 text-[10px] uppercase tracking-wider text-[#73737a]">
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
                      <OpenAIIcon className="w-3.5 h-3.5 text-[#a1a1aa] shrink-0" />
                    ) : (
                      <AntigravityIcon className="w-3.5 h-3.5 shrink-0" />
                    )}
                    <span className="truncate text-[#d4d4d8]">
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
          {visibleAgents.map((agent) => {
            const isSubOpen = activeAgent === agent.id;
            return (
              <div
                key={agent.id}
                className={`flex items-center min-h-[30px] rounded-[6px] overflow-hidden transition-colors ${
                  isSubOpen ? 'bg-white/14 text-white' : 'hover:bg-white/14 text-[#e4e4e7]'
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
                    <OpenAIIcon className="size-[14px] text-[#e4e4e7] shrink-0" />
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
                    isSubOpen ? 'text-white bg-white/[0.06]' : 'text-[#8a8a90] hover:text-white'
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
              onOpenSettings('accounts');
            }}
            className="w-full flex items-center gap-2 px-2 py-[5px] rounded-[6px] text-[12px] leading-4 font-normal text-[#e4e4e7] hover:bg-white/14 transition-colors text-left cursor-pointer"
          >
            <Settings className="size-[14px] text-[#8a8a90]" />
            <span>{t('launcher.agentSettings', 'Agent settings...')}</span>
          </button>
        </div>
      </div>

      {/* Customize "+" Menu Submenu (flush against the gear button's right edge) */}
      {submenu?.kind === 'customize' && (
        <div
          key="customize"
          style={{
            position: 'absolute',
            top: 38,
            ...(openSubOnLeft ? { right: mainWidth - 6 } : { left: mainWidth - 6 }),
          }}
          className={`w-[264px] rounded-[11px] p-[5px] tako-menu text-[12px] text-[#e4e4e7] ${
            openSubOnLeft ? 'tako-submenu-enter-left' : 'tako-submenu-enter-right'
          }`}
        >
          {/* Header: In the + menu + overflow menu */}
          <div className="flex items-center justify-between pr-0.5 relative">
            <div className="px-2 pt-[4px] pb-[2px] text-[10.5px] font-semibold text-[#8a8a90]">
              {t('launcher.inPlusMenu', 'In the + menu')}
            </div>
            <div className="relative">
              <button
                type="button"
                onClick={() => setCustomizeOverflowOpen((v) => !v)}
                className="flex h-5 items-center justify-center rounded-md px-1 text-[#8a8a90] hover:bg-white/14 hover:text-[#f4f4f5] cursor-pointer"
              >
                <MoreVertical className="size-3" />
              </button>
              {customizeOverflowOpen && (
                <div className="absolute right-0 top-5 z-20 w-40 rounded-[10px] p-[5px] tako-menu text-[11.5px]">
                  <button
                    type="button"
                    onClick={() => {
                      updateQuickConfig(() => DEFAULT_QUICK_CONFIG);
                      setCustomizeOverflowOpen(false);
                    }}
                    className="w-full text-left px-2 py-1 rounded-md hover:bg-white/14 text-[#e4e4e7] leading-4 cursor-pointer"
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
                    className="w-full text-left px-2 py-1 rounded-md hover:bg-white/14 text-[#d4d4d8] leading-4 cursor-pointer"
                  >
                    {t('launcher.openAllSettings', 'All Keyboard Shortcuts…')}
                  </button>
                </div>
              )}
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
                  <span className="flex h-4 w-3.5 cursor-grab items-center justify-center text-[#8a8a90]/60 hover:text-[#f4f4f5] active:cursor-grabbing shrink-0">
                    <GripVertical className="size-3" />
                  </span>
                  <span className="flex shrink-0 text-[#8a8a90]">
                    {renderQuickActionIcon(id, 'size-[14px]')}
                  </span>
                  <span className="min-w-0 flex-1 truncate text-[#f4f4f5]">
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
                            : 'border-white/15 text-[#a1a1aa] hover:border-white/30 hover:text-[#f4f4f5]'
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
                        className="hidden group-hover/row:flex h-[19px] shrink-0 items-center justify-center rounded-[5px] border border-dashed border-white/15 px-1.5 text-[10px] text-[#8a8a90] hover:border-white/30 hover:text-[#f4f4f5] cursor-pointer"
                      >
                        {t('launcher.addShortcut', 'Add shortcut')}
                      </button>
                    )}
                    {def.locked ? (
                      <TakoTooltip content={t('launcher.pinnedDefault', 'Always shown')} side="top">
                        <span className="flex h-[19px] min-w-[19px] items-center justify-center text-[#8a8a90]">
                          <Lock className="size-3" />
                        </span>
                      </TakoTooltip>
                    ) : (
                      <TakoTooltip content={t('launcher.hideItem', 'Hide')} side="top">
                        <button
                          type="button"
                          onClick={() => toggleActionHidden(id)}
                          className="flex h-[19px] min-w-[19px] items-center justify-center rounded text-[#8a8a90] hover:text-[#f4f4f5] cursor-pointer"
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
          <div className="px-2 pt-[3px] pb-[3px] text-[10.5px] font-semibold text-[#8a8a90]">
            <span className="flex items-center gap-1">
              <span>{t('launcher.hiddenSection', 'Hidden')}</span>
              <TakoTooltip
                content={t('launcher.hiddenHint', 'Hidden items still open from search and their shortcuts.')}
                side="top"
              >
                <span className="inline-flex size-3.5 items-center justify-center rounded-sm text-[#8a8a90]/70 hover:text-[#f4f4f5] cursor-help">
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
                    className="flex items-center gap-1.5 py-[2.5px] pr-1 pl-0.5 rounded-md text-[12px] leading-4 hover:bg-white/14 text-[#8a8a90]"
                  >
                    <span className="flex h-4 w-3.5 items-center justify-center text-[#8a8a90]/40 shrink-0">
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
                        className="flex h-[19px] min-w-[19px] items-center justify-center rounded text-[#8a8a90] hover:text-[#f4f4f5] cursor-pointer"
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
                  ? 'border-white/30 bg-white/10 text-[#f4f4f5]'
                  : 'border-white/15 text-[#8a8a90]'
              }`}
            >
              {t('launcher.dragToHide', 'Drag items here to hide them')}
            </div>
          )}
        </div>
      )}

      {/* Agent Configuration Submenu (Model list + Reasoning Effort + Prompt + Launch Buttons) */}
      {activeAgent && activePref && (
        <div
          key={activeAgent}
          style={{
            position: 'absolute',
            top: 72,
            ...(openSubOnLeft ? { right: mainWidth - 6 } : { left: mainWidth - 6 }),
          }}
          className={`w-[340px] rounded-[11px] tako-menu text-xs text-[#e4e4e7] overflow-hidden ${
            openSubOnLeft ? 'tako-submenu-enter-left' : 'tako-submenu-enter-right'
          }`}
        >
          {/* Model Search Header */}
          <div className="px-3 py-2 border-b border-white/[0.08] flex items-center gap-2">
            <Search className="w-3.5 h-3.5 text-[#73737a] shrink-0" />
            <input
              ref={modelSearchRef}
              value={modelQuery}
              onChange={(e) => setModelQuery(e.target.value)}
              placeholder={
                activeAgent === 'codex'
                  ? t('launcher.searchCodexModels', 'Search Codex models...')
                  : t('launcher.searchAntigravityModels', 'Search Antigravity models...')
              }
              className="flex-1 bg-transparent text-[12px] text-[#f4f4f5] placeholder:text-[#73737a] focus:outline-none"
            />
            <TakoTooltip content={t('launcher.refreshModels', 'Refresh models')}>
              <button
                type="button"
                onClick={() => {
                  setRefreshing(true);
                  setTimeout(() => setRefreshing(false), 500);
                }}
                className="p-1 rounded hover:bg-white/[0.08] text-[#8a8a90] hover:text-[#f4f4f5] cursor-pointer"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
              </button>
            </TakoTooltip>
          </div>

          {/* Model List */}
          <div className="max-h-[216px] overflow-y-auto py-1">
            {filteredModels.map((m) => {
              const selected = activePref.model === m.id;
              return (
                <button
                  key={m.id || '__default__'}
                  type="button"
                  onClick={() => updatePref(activeAgent, { model: m.id })}
                  className={`w-full flex items-center justify-between px-3 py-1.5 text-[12.5px] text-left transition-colors cursor-pointer ${
                    selected
                      ? 'bg-white/[0.08] text-white font-medium'
                      : 'text-[#d4d4d8] hover:bg-white/[0.05] hover:text-white'
                  }`}
                >
                  <span className="truncate">{m.label}</span>
                  {selected && <Check className="w-3.5 h-3.5 text-[#a1a1aa] shrink-0" />}
                </button>
              );
            })}
            {filteredModels.length === 0 && (
              <div className="px-3 py-4 text-center text-[#73737a]">
                {t('launcher.noMatchingModels', 'No matching models.')}
              </div>
            )}
          </div>

          {/* Codex Account Selector */}
          {activeAgent === 'codex' && codexAccounts.length > 0 && (
            <div className="px-3 py-1.5 border-t border-white/[0.08] flex items-center gap-2">
              <span className="text-[11px] text-[#8a8a90] shrink-0">
                {t('launcher.accountLabel', 'Account')}
              </span>
              <select
                value={activePref.accountId ?? ''}
                onChange={(e) => updatePref('codex', { accountId: e.target.value || undefined })}
                className="flex-1 min-w-0 bg-white/[0.04] border border-white/[0.09] rounded-md px-2 py-1 text-[11px] text-[#e4e4e7] focus:outline-none focus:border-white/25"
              >
                <option value="" className="bg-[#18181b]">
                  {t('worktree.projectOrGlobalDefault', '(Project / Global Default)')}
                </option>
                {codexAccounts.map((acc) => {
                  const label =
                    acc.email && (/^[0-9a-f]{12,64}$/i.test(acc.display_name) || acc.display_name === 'Codex Default')
                      ? acc.email
                      : acc.display_name;
                  return (
                    <option key={acc.id} value={acc.id} className="bg-[#18181b]">
                      {label}
                      {acc.plan_label ? ` (${acc.plan_label})` : ''}
                    </option>
                  );
                })}
              </select>
            </div>
          )}

          {/* Reasoning Effort Selector (Default | Low | Med | High | XHigh) */}
          <div className="px-3 py-1.5 border-t border-white/[0.08] flex items-center gap-1">
            {EFFORT_OPTIONS.map((opt) => {
              const isSelected = activePref.effort === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => updatePref(activeAgent, { effort: opt.id })}
                  className={`px-2 py-0.5 rounded-md text-[11px] transition-colors cursor-pointer ${
                    isSelected
                      ? 'bg-white/[0.16] text-white font-medium'
                      : 'text-[#8a8a90] hover:text-[#e4e4e7] hover:bg-white/[0.05]'
                  }`}
                >
                  {t(opt.labelKey, opt.defaultLabel)}
                </button>
              );
            })}
          </div>

          {/* Optional Prompt Input */}
          <div className="px-3 pt-1 pb-2">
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
              className="w-full rounded-[8px] bg-white/[0.03] border border-white/[0.1] px-2.5 py-1.5 text-[11.5px] text-[#f4f4f5] placeholder:text-[#73737a] focus:outline-none focus:border-white/25"
            />
          </div>

          {/* Footer Action Buttons (Launch split Ctrl+↵ | Launch terminal ↵) */}
          <div className="px-3 pb-2.5 flex items-center gap-2">
            <button
              type="button"
              onClick={() => launchAgent(activeAgent, true, true)}
              className="flex-1 flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-[8px] bg-white/[0.04] hover:bg-white/[0.09] border border-white/[0.1] text-[#e4e4e7] font-medium text-[12px] transition-colors cursor-pointer"
            >
              <span className="flex items-center gap-1.5 truncate">
                <Columns2 className="w-3.5 h-3.5 text-[#a1a1aa] shrink-0" />
                <span className="truncate">{t('launcher.launchSplit', 'Launch split')}</span>
              </span>
              <kbd className="text-[10px] text-[#8a8a90] font-mono shrink-0">Ctrl+↵</kbd>
            </button>
            <button
              type="button"
              onClick={() => launchAgent(activeAgent, false, true)}
              className="flex-1 flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-[8px] bg-[#f4f4f5] hover:bg-white text-[#09090b] font-semibold text-[12px] transition-colors cursor-pointer shadow-sm"
            >
              <span className="flex items-center gap-1.5 truncate">
                <SquareTerminal className="w-3.5 h-3.5 text-[#18181b] shrink-0" />
                <span className="truncate">{t('launcher.launchTerminal', 'Launch terminal')}</span>
              </span>
              <kbd className="text-[10.5px] text-[#52525b] font-mono shrink-0">↵</kbd>
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
