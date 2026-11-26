import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, TerminalInfo } from './api/client';
import { TerminalView } from './components/TerminalView';
import { HistoryPanel } from './components/HistoryPanel';
import { AccountsPanel } from './components/AccountsPanel';
import { AppDialogHost, showConfirm, showPrompt } from './components/AppDialog';
import { RemotePanel } from './components/RemotePanel';
import { ResumeAccountModal } from './components/ResumeAccountModal';
import { CommandPalette } from './components/CommandPalette';
import { WorkspaceTreePanel, AgentStateDot } from './components/WorkspaceTreePanel';
import { CreateWorktreeModal, WorkspaceCreatedAction } from './components/CreateWorktreeModal';
import { FolderPickerModal } from './components/FolderPickerModal';
import { WorkspaceLaunchpad } from './components/WorkspaceLaunchpad';
import { SettingsModal, SettingsTabId } from './components/SettingsModal';
import { AntigravityIcon, OpenAIIcon } from './components/ProviderIcons';
import { TakoLogo } from './components/TakoLogo';
import { formatCompactTokens, formatUSD, loadUsagePercentMode, UsagePanel } from './components/UsagePanel';
import { useGlobalEvents } from './hooks/useGlobalEvents';
import { useTranslation } from './i18n';
import { loadSettings, saveSettings } from './utils/settings';
import { normalizePathKey, pathsMatch, suggestWorkspaceName } from './utils/workspaceNames';
import {
  BarChart3,
  ChevronDown,
  Columns2,
  ExternalLink,
  GitBranch,
  History,
  Menu,
  PanelLeft,
  PanelRight,
  Play,
  Plus,
  Rows2,
  Settings,
  Smartphone,
  Terminal as TerminalIcon,
  Users,
  X,
} from 'lucide-react';

type RightPanelTab = 'history' | 'accounts' | 'usage' | 'remote';

interface WorkspaceLayoutState {
  activeTabId: string | null;
  splitPaneIds: string[];
  splitDir: 'vertical' | 'horizontal';
}

declare global {
  interface Window {
    go?: {
      main?: {
        App?: {
          PickFolder?: () => Promise<string>;
        };
      };
    };
  }
}

export default function App() {
  const qc = useQueryClient();
  const { t } = useTranslation();
  const [leftSidebarOpen, setLeftSidebarOpen] = useState(true);
  const [rightSidebarOpen, setRightSidebarOpen] = useState(true);
  const [leftSidebarWidth, setLeftSidebarWidth] = useState<number>(() => {
    const saved = Number(localStorage.getItem('tako_left_sidebar_width'));
    return Number.isFinite(saved) && saved >= 190 && saved <= 520 ? saved : 256;
  });
  const [rightSidebarWidth, setRightSidebarWidth] = useState<number>(() => {
    const saved = Number(localStorage.getItem('tako_right_sidebar_width'));
    return Number.isFinite(saved) && saved >= 240 && saved <= 640 ? saved : 320;
  });
  const [resizingSide, setResizingSide] = useState<'left' | 'right' | null>(null);
  const [rightTab, setRightTab] = useState<RightPanelTab>('history');
  const [mobileDrawerOpen, setMobileDrawerOpen] = useState(false);
  const [mobileTab, setMobileTab] = useState<'projects' | RightPanelTab>('projects');
  const [pairCodeInput, setPairCodeInput] = useState('');
  const [pairDeviceName, setPairDeviceName] = useState(() =>
    /iPhone|iPad|Android/i.test(navigator.userAgent) ? 'My Phone' : 'Remote Browser',
  );
  const [pairErr, setPairErr] = useState<string | null>(null);
  const [pairBusy, setPairBusy] = useState(false);
  const [activeProjectId, setActiveProjectId] = useState<string | undefined>(
    () => localStorage.getItem('tako_active_project') || undefined,
  );
  const [activeWorktreePath, setActiveWorktreePath] = useState<string | undefined>(
    () => localStorage.getItem('tako_active_worktree_path') || undefined,
  );
  const [activeWorktreeBranch, setActiveWorktreeBranch] = useState<string | undefined>(
    () => localStorage.getItem('tako_active_worktree_branch') || undefined,
  );
  const [createWTProjectId, setCreateWTProjectId] = useState<string | null>(null);
  const [openTabs, setOpenTabs] = useState<TerminalInfo[]>([]);
  const [workspaceLayouts, setWorkspaceLayouts] = useState<Record<string, WorkspaceLayoutState>>({});
  const [resumeSessionId, setResumeSessionId] = useState<string | null>(null);
  const [closePromptTab, setClosePromptTab] = useState<TerminalInfo | null>(null);
  const [dontAskCloseAgain, setDontAskCloseAgain] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [plusMenuOpen, setPlusMenuOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<SettingsTabId>('general');
  const [projectPickerOpen, setProjectPickerOpen] = useState(false);
  const didInitialRestoreRef = React.useRef(false);

  const openSettings = useCallback((tab: SettingsTabId = 'general') => {
    setSettingsTab(tab);
    setSettingsOpen(true);
  }, []);

  const healthQ = useQuery({ queryKey: ['health'], queryFn: api.health, refetchInterval: 15000 });
  const projectsQ = useQuery({ queryKey: ['projects'], queryFn: api.listProjects });
  const accountsQ = useQuery({ queryKey: ['accounts'], queryFn: api.listAccounts });
  const terminalsQ = useQuery({ queryKey: ['terminals'], queryFn: api.listTerminals });
  const usageQ = useQuery({
    queryKey: ['usage', '30d'],
    queryFn: () => api.getUsage('30d', false),
    refetchInterval: 60000,
  });

  useGlobalEvents(healthQ.isSuccess);

  const activeProject = projectsQ.data?.items.find((p) => p.id === activeProjectId);
  const activeWorktreesQ = useQuery({
    queryKey: ['worktrees', activeProjectId],
    queryFn: () => api.listWorktrees(activeProjectId!),
    enabled: !!activeProjectId,
  });

  // Resolve current workspace path & branch (defaults to activeProject's main worktree)
  const effectiveWorktreePath = activeWorktreePath || activeProject?.display_path;
  const activeWorktreeObj = useMemo(() => {
    const items = activeWorktreesQ.data?.items ?? [];
    if (!effectiveWorktreePath) return items.find((w) => w.is_main);
    return items.find((w) => pathsMatch(w.path, effectiveWorktreePath)) ?? items.find((w) => w.is_main);
  }, [activeWorktreesQ.data, effectiveWorktreePath]);

  const effectiveWorktreeBranch =
    activeWorktreeObj?.branch || activeWorktreeBranch || activeProject?.git_branch;
  const workspaceKey = normalizePathKey(effectiveWorktreePath) || '__global__';

  useEffect(() => {
    if (activeProjectId) {
      localStorage.setItem('tako_active_project', activeProjectId);
    }
  }, [activeProjectId]);

  useEffect(() => {
    localStorage.setItem('tako_left_sidebar_width', String(leftSidebarWidth));
  }, [leftSidebarWidth]);

  useEffect(() => {
    localStorage.setItem('tako_right_sidebar_width', String(rightSidebarWidth));
  }, [rightSidebarWidth]);

  const startResizeLeft = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    setResizingSide('left');
    const onMove = (ev: MouseEvent) => {
      const next = Math.max(190, Math.min(520, Math.round(ev.clientX)));
      setLeftSidebarWidth(next);
    };
    const onUp = () => {
      setResizingSide(null);
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  }, []);

  const startResizeRight = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    setResizingSide('right');
    const onMove = (ev: MouseEvent) => {
      const next = Math.max(240, Math.min(640, Math.round(window.innerWidth - ev.clientX)));
      setRightSidebarWidth(next);
    };
    const onUp = () => {
      setResizingSide(null);
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  }, []);

  useEffect(() => {
    if (effectiveWorktreePath) {
      localStorage.setItem('tako_active_worktree_path', effectiveWorktreePath);
    }
    if (effectiveWorktreeBranch) {
      localStorage.setItem('tako_active_worktree_branch', effectiveWorktreeBranch);
    }
  }, [effectiveWorktreePath, effectiveWorktreeBranch]);

  useEffect(() => {
    const items = projectsQ.data?.items ?? [];
    if (!activeProjectId && items.length > 0) {
      const first = items[0];
      setActiveProjectId(first.id);
      setActiveWorktreePath(first.display_path);
      setActiveWorktreeBranch(first.git_branch);
    }
  }, [projectsQ.data, activeProjectId]);

  // Restore running daemon terminals once on initial load
  useEffect(() => {
    if (!didInitialRestoreRef.current && terminalsQ.data?.items) {
      didInitialRestoreRef.current = true;
      if (!loadSettings().restoreRunningTerminalsOnLoad) return;
      const running = terminalsQ.data.items.filter((t) => t.status === 'running');
      if (running.length > 0) {
        setOpenTabs(running);
        const layouts: Record<string, WorkspaceLayoutState> = {};
        for (const t of running) {
          const k = normalizePathKey(t.cwd) || '__global__';
          if (!layouts[k]) {
            layouts[k] = {
              activeTabId: t.id,
              splitPaneIds: [t.id],
              splitDir: 'vertical',
            };
          }
        }
        setWorkspaceLayouts(layouts);
        const curKey = normalizePathKey(activeWorktreePath || activeProject?.display_path);
        if (!curKey || !layouts[curKey]) {
          const first = running[0];
          if (first.project_id) setActiveProjectId(first.project_id);
          if (first.cwd) setActiveWorktreePath(first.cwd);
        }
      }
    }
  }, [terminalsQ.data, activeWorktreePath, activeProject]);

  const codexAccounts = accountsQ.data?.items.filter((a) => a.provider === 'codex') ?? [];

  // Orca-model Workspace-scoped tabs: only tabs belonging to the currently active worktree are shown in the tab strip!
  // Also merge live status/activity_state from terminalsQ so spinners and checkmarks update in real time.
  const liveTerminalMap = useMemo(() => {
    const m = new Map<string, TerminalInfo>();
    for (const t of terminalsQ.data?.items ?? []) {
      m.set(t.id, t);
    }
    return m;
  }, [terminalsQ.data]);

  const workspaceTabs = useMemo(() => {
    const merged = openTabs.map((t) => {
      const live = liveTerminalMap.get(t.id);
      return live ? { ...t, ...live } : t;
    });
    if (!effectiveWorktreePath) return merged;
    return merged.filter((t) => pathsMatch(t.cwd, effectiveWorktreePath));
  }, [openTabs, liveTerminalMap, effectiveWorktreePath]);

  const currentLayout: WorkspaceLayoutState = workspaceLayouts[workspaceKey] ?? {
    activeTabId: workspaceTabs[workspaceTabs.length - 1]?.id ?? null,
    splitPaneIds: workspaceTabs[workspaceTabs.length - 1] ? [workspaceTabs[workspaceTabs.length - 1].id] : [],
    splitDir: 'vertical',
  };

  const wsTabIdSet = useMemo(() => new Set(workspaceTabs.map((t) => t.id)), [workspaceTabs]);
  const validSplitPanes = currentLayout.splitPaneIds.filter((id) => wsTabIdSet.has(id));
  const activeTabId =
    currentLayout.activeTabId && wsTabIdSet.has(currentLayout.activeTabId)
      ? currentLayout.activeTabId
      : workspaceTabs[workspaceTabs.length - 1]?.id ?? null;
  const visiblePanes =
    validSplitPanes.length > 0 ? validSplitPanes : activeTabId ? [activeTabId] : [];
  const splitDir = currentLayout.splitDir;

  const updateWorkspaceLayout = useCallback(
    (key: string, updater: (prev: WorkspaceLayoutState) => WorkspaceLayoutState) => {
      setWorkspaceLayouts((prev) => {
        const existing = prev[key] ?? {
          activeTabId: null,
          splitPaneIds: [],
          splitDir: 'vertical',
        };
        return {
          ...prev,
          [key]: updater(existing),
        };
      });
    },
    [],
  );

  const selectWorkspace = useCallback((projectId: string, wtPath: string, branch?: string) => {
    setActiveProjectId(projectId);
    setActiveWorktreePath(wtPath);
    setActiveWorktreeBranch(branch);
  }, []);

  const attachTab = useCallback(
    (term: TerminalInfo, inNewSplit = false) => {
      const targetKey = normalizePathKey(term.cwd) || workspaceKey;
      if (term.project_id && term.project_id !== activeProjectId) {
        setActiveProjectId(term.project_id);
      }
      if (term.cwd && !pathsMatch(term.cwd, effectiveWorktreePath)) {
        setActiveWorktreePath(term.cwd);
      }

      setOpenTabs((prev) => (prev.some((t) => t.id === term.id) ? prev : [...prev, term]));
      updateWorkspaceLayout(targetKey, (prev) => {
        let nextPanes = prev.splitPaneIds;
        if (inNewSplit && nextPanes.length < 4 && !nextPanes.includes(term.id)) {
          nextPanes = [...nextPanes, term.id];
        } else if (!nextPanes.includes(term.id)) {
          if (nextPanes.length <= 1) {
            nextPanes = [term.id];
          } else {
            const copy = [...nextPanes];
            const idx = prev.activeTabId ? copy.indexOf(prev.activeTabId) : 0;
            copy[idx >= 0 ? idx : 0] = term.id;
            nextPanes = copy;
          }
        }
        return {
          ...prev,
          activeTabId: term.id,
          splitPaneIds: nextPanes,
        };
      });
      qc.invalidateQueries({ queryKey: ['terminals'] });
    },
    [workspaceKey, activeProjectId, effectiveWorktreePath, updateWorkspaceLayout, qc],
  );

  const handleNewTerminal = useCallback(
    async (
      command?: string,
      accountId?: string,
      inNewSplit = false,
      cwdOverride?: string,
      projectOverride?: string,
      branchOverride?: string,
    ) => {
      const targetProjectId = projectOverride ?? activeProjectId;
      const targetCwd = cwdOverride ?? effectiveWorktreePath;
      if (targetProjectId && targetProjectId !== activeProjectId) {
        setActiveProjectId(targetProjectId);
      }
      if (targetCwd && !pathsMatch(targetCwd, effectiveWorktreePath)) {
        setActiveWorktreePath(targetCwd);
        if (branchOverride !== undefined) setActiveWorktreeBranch(branchOverride);
      }

      const cfg = loadSettings();
      const term = await api.createTerminal({
        project_id: targetProjectId,
        account_id: accountId,
        command,
        shell: cfg.defaultShell,
        cwd: targetCwd,
        title: command ? 'codex' : undefined,
      });
      attachTab(term, inNewSplit);
      setMobileDrawerOpen(false);
    },
    [activeProjectId, effectiveWorktreePath, attachTab],
  );

  // 1-Click Quick Create Workspace (Orca Shift+Click / Instant Worktree + Codex)
  const handleQuickCreateWorkspace = useCallback(
    async (projectId: string) => {
      const [wtsRes, branchesRes] = await Promise.all([
        api.listWorktrees(projectId).catch(() => ({ items: [] })),
        api.listBranches(projectId).catch(() => ({ items: [] })),
      ]);
      const branch = suggestWorkspaceName(wtsRes.items, branchesRes.items);
      const wt = await api.createWorktree(projectId, { branch });
      qc.invalidateQueries({ queryKey: ['worktrees', projectId] });
      qc.invalidateQueries({ queryKey: ['branches', projectId] });
      selectWorkspace(projectId, wt.path, wt.branch);
      await handleNewTerminal('codex', undefined, false, wt.path, projectId, wt.branch);
    },
    [qc, selectWorkspace, handleNewTerminal],
  );

  const handleWorkspaceCreated = useCallback(
    async ({ projectId, worktree, launchMode, accountId }: WorkspaceCreatedAction) => {
      selectWorkspace(projectId, worktree.path, worktree.branch);
      if (launchMode === 'codex') {
        await handleNewTerminal('codex', accountId, false, worktree.path, projectId, worktree.branch);
      } else if (launchMode === 'shell') {
        await handleNewTerminal(undefined, accountId, false, worktree.path, projectId, worktree.branch);
      }
    },
    [selectWorkspace, handleNewTerminal],
  );

  const handleSplit = useCallback(
    async (dir: 'vertical' | 'horizontal') => {
      updateWorkspaceLayout(workspaceKey, (prev) => ({ ...prev, splitDir: dir }));
      if (visiblePanes.length >= 4) return;
      await handleNewTerminal(undefined, undefined, true);
    },
    [workspaceKey, visiblePanes.length, updateWorkspaceLayout, handleNewTerminal],
  );

  const handleSelectTab = useCallback(
    (tabId: string) => {
      updateWorkspaceLayout(workspaceKey, (prev) => {
        let nextPanes = prev.splitPaneIds.filter((id) => wsTabIdSet.has(id));
        if (!nextPanes.includes(tabId)) {
          if (nextPanes.length <= 1) {
            nextPanes = [tabId];
          } else {
            const copy = [...nextPanes];
            const idx = prev.activeTabId ? copy.indexOf(prev.activeTabId) : 0;
            copy[idx >= 0 ? idx : 0] = tabId;
            nextPanes = copy;
          }
        }
        return {
          ...prev,
          activeTabId: tabId,
          splitPaneIds: nextPanes,
        };
      });
    },
    [workspaceKey, wsTabIdSet, updateWorkspaceLayout],
  );

  const handleWorkspaceDefaultAccountChange = async (accountId: string) => {
    if (!activeProjectId) return;
    await api.updateProject(activeProjectId, {
      default_codex_account_id: accountId === '' ? null : accountId,
    });
    qc.invalidateQueries({ queryKey: ['projects'] });
    qc.invalidateQueries({ queryKey: ['sessions'] });
  };

  const handleAddProject = async (pathStr: string) => {
    const p = pathStr.trim();
    if (!p) return;
    const prj = await api.createProject(p);
    selectWorkspace(prj.id, prj.display_path, prj.git_branch);
    qc.invalidateQueries({ queryKey: ['projects'] });
  };

  const handleRenameTab = async (tab: TerminalInfo) => {
    const next = await showPrompt({
      title: t('app.renameTabTitle', 'Rename Terminal Tab'),
      description: t('app.renameTabDesc', 'Enter a new display name for this tab:'),
      defaultValue: tab.title,
      placeholder: t('app.renameTabPlaceholder', 'Tab name...'),
      confirmLabel: t('app.saveName', 'Save name'),
    });
    if (!next || !next.trim() || next.trim() === tab.title) return;
    const updated = await api.renameTerminal(tab.id, next.trim());
    setOpenTabs((prev) => prev.map((tabItem) => (tabItem.id === tab.id ? { ...tabItem, title: updated.title } : tabItem)));
  };

  const handleNativeFolderPick = async () => {
    if (window.go?.main?.App?.PickFolder) {
      const picked = await window.go.main.App.PickFolder();
      if (picked) {
        await handleAddProject(picked);
      }
      return;
    }
    setProjectPickerOpen(true);
  };

  const handleOpenExternal = useCallback(async () => {
    await api.openExternalTerminal(
      effectiveWorktreePath || activeProject?.display_path,
      activeProject?.default_codex_account_id ?? undefined,
    );
  }, [effectiveWorktreePath, activeProject]);

  const handleStopDaemon = useCallback(async () => {
    const ok = await showConfirm({
      title: t('app.stopDaemonTitle', 'Stop Go ConPTY Daemon?'),
      description: t(
        'app.stopDaemonDesc',
        'Stopping the Go Daemon will terminate ALL background terminal processes. Are you sure you want to stop it?',
      ),
      confirmLabel: t('app.stopDaemonBtn', 'Stop Daemon'),
      danger: true,
    });
    if (!ok) return;
    await api.stopDaemon();
    qc.invalidateQueries({ queryKey: ['health'] });
  }, [qc, t]);

  const detachTabFromUI = useCallback(
    (id: string) => {
      setOpenTabs((prevTabs) => {
        const closingTab = prevTabs.find((t) => t.id === id);
        const nextTabs = prevTabs.filter((t) => t.id !== id);
        const targetKey = normalizePathKey(closingTab?.cwd) || workspaceKey;
        const remainingInWs = nextTabs.filter((t) => (normalizePathKey(t.cwd) || workspaceKey) === targetKey);
        const fallbackId = remainingInWs[remainingInWs.length - 1]?.id ?? null;

        updateWorkspaceLayout(targetKey, (prev) => {
          const validIds = new Set(remainingInWs.map((t) => t.id));
          const filtered = prev.splitPaneIds.filter((pid) => pid !== id && validIds.has(pid));
          const nextPanes = filtered.length === 0 && fallbackId ? [fallbackId] : filtered;
          const nextActive =
            !fallbackId
              ? null
              : !prev.activeTabId || prev.activeTabId === id || !validIds.has(prev.activeTabId)
                ? fallbackId
                : prev.activeTabId;
          return {
            ...prev,
            activeTabId: nextActive,
            splitPaneIds: nextPanes,
          };
        });

        return nextTabs;
      });
      setClosePromptTab(null);
    },
    [workspaceKey, updateWorkspaceLayout],
  );

  const killAndCloseTab = useCallback(
    async (id: string) => {
      setClosePromptTab(null);
      try {
        await api.killTerminal(id);
      } catch {
        // Proceed with UI detach even if process already exited
      }
      detachTabFromUI(id);
      qc.invalidateQueries({ queryKey: ['terminals'] });
    },
    [detachTabFromUI, qc],
  );

  const requestCloseTab = useCallback(
    (tab: TerminalInfo) => {
      if (tab.status === 'running' && loadSettings().confirmOnCloseRunningTab) {
        setDontAskCloseAgain(false);
        setClosePromptTab(tab);
        return;
      }
      void killAndCloseTab(tab.id);
    },
    [killAndCloseTab],
  );

  // Global keyboard shortcuts with strict pass-through
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.ctrlKey && !e.shiftKey && !e.altKey && e.key === ',') {
        e.preventDefault();
        openSettings('general');
        return;
      }
      if (e.ctrlKey && e.shiftKey && !e.altKey) {
        const k = e.key.toLowerCase();
        if (k === 'p') {
          e.preventDefault();
          setPaletteOpen((v) => !v);
        } else if (k === 'n') {
          e.preventDefault();
          if (activeProjectId) setCreateWTProjectId(activeProjectId);
        } else if (k === 'b') {
          e.preventDefault();
          setLeftSidebarOpen((v) => !v);
        } else if (k === 't') {
          e.preventDefault();
          handleNewTerminal();
        } else if (k === 'k') {
          e.preventDefault();
          handleNewTerminal('codex');
        } else if (k === 'h') {
          e.preventDefault();
          setRightSidebarOpen(true);
          setRightTab('history');
        } else if (k === 'w' && activeTabId) {
          e.preventDefault();
          const tab = workspaceTabs.find((t) => t.id === activeTabId);
          if (tab) requestCloseTab(tab);
        } else if (e.key === '|' || e.key === '\\') {
          e.preventDefault();
          handleSplit('vertical');
        } else if (e.key === '_' || e.key === '-') {
          e.preventDefault();
          handleSplit('horizontal');
        }
      } else if (e.altKey && !e.ctrlKey && !e.shiftKey && e.key >= '1' && e.key <= '9') {
        const idx = parseInt(e.key, 10) - 1;
        if (workspaceTabs[idx]) {
          e.preventDefault();
          handleSelectTab(workspaceTabs[idx].id);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeProjectId, activeTabId, workspaceTabs, handleNewTerminal, handleSplit, requestCloseTab, handleSelectTab]);

  const handleCompletePair = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pairCodeInput.trim()) return;
    setPairBusy(true);
    setPairErr(null);
    try {
      await api.completePairing(pairCodeInput.trim(), pairDeviceName.trim() || 'Mobile Device');
      window.location.reload();
    } catch (err: any) {
      setPairErr(err.message || t('app.pairFailed', 'Pairing failed'));
    } finally {
      setPairBusy(false);
    }
  };

  const unauthorized = (healthQ.error as any)?.status === 401;
  if (unauthorized) {
    return (
      <div className="h-full flex items-center justify-center bg-zinc-950 p-6">
        <div className="w-full max-w-md rounded-xl border border-zinc-800 bg-zinc-900 p-6 space-y-5">
          <div className="flex flex-col items-center text-center space-y-2">
            <TakoLogo className="w-11 h-11" />
            <div className="space-y-1">
              <h1 className="text-lg font-semibold text-zinc-100">
                {t('app.connectTitle', 'Connect to Tako Daemon')}
              </h1>
              <p className="text-xs text-zinc-400">
                {t(
                  'app.connectSubtitle',
                  'Enter the 6-digit pairing code from your computer (Mobile Remote), or run the command below on the local host.',
                )}
              </p>
            </div>
          </div>

          <form onSubmit={handleCompletePair} className="space-y-3">
            <div>
              <label className="block text-xs text-zinc-400 mb-1">
                {t('app.pairCodeLabel', '6-Digit Pairing Code')}
              </label>
              <input
                value={pairCodeInput}
                onChange={(e) => setPairCodeInput(e.target.value)}
                placeholder="123456"
                inputMode="numeric"
                maxLength={6}
                className="w-full px-3 py-2 text-center font-mono text-lg tracking-[0.25em] rounded-lg bg-zinc-950 border border-zinc-800 text-zinc-100 focus:outline-none focus:border-emerald-500"
              />
            </div>
            <div>
              <label className="block text-xs text-zinc-400 mb-1">
                {t('app.deviceNameLabel', 'Device Name')}
              </label>
              <input
                value={pairDeviceName}
                onChange={(e) => setPairDeviceName(e.target.value)}
                className="w-full px-3 py-2 text-xs rounded-lg bg-zinc-950 border border-zinc-800 text-zinc-200 focus:outline-none focus:border-emerald-500"
              />
            </div>
            {pairErr && <div className="text-xs text-red-300 bg-red-950/50 border border-red-900 rounded p-2">{pairErr}</div>}
            <button
              type="submit"
              disabled={pairBusy || pairCodeInput.trim().length < 6}
              className="w-full py-2.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white text-xs font-semibold cursor-pointer"
            >
              {pairBusy ? t('app.pairingBtn', 'Pairing...') : t('app.pairAndOpenBtn', 'Pair & Open Terminal')}
            </button>
          </form>

          <div className="pt-3 border-t border-zinc-800 text-center space-y-1.5">
            <div className="text-[11px] text-zinc-500">
              {t('app.onHostHint', 'On the machine running the daemon?')}
            </div>
            <pre className="p-2 rounded-lg bg-zinc-950 border border-zinc-800 text-emerald-400 font-mono text-xs">tako ui</pre>
          </div>
        </div>
      </div>
    );
  }

  const openTabIdSet = new Set(openTabs.map((t) => t.id));
  const hasNativePicker = true;

  return (
    <div className="h-full flex flex-col bg-[#0a0a0c] text-[#f0f0f0]">
      {/* Orca-Style Unified Top Chrome Bar: Left Sidebar Header | Center Tab Strip + "+ | ▷ Command" | Right Inspector Toggle */}
      <header className="h-9 shrink-0 flex items-center border-b border-white/[0.07] bg-[#141416] select-none">
        {/* Left Chrome Zone (matches Left Sidebar width when open on Desktop) */}
        <div
          style={leftSidebarOpen ? ({ '--left-w': `${leftSidebarWidth}px` } as React.CSSProperties) : undefined}
          className={`relative flex items-center justify-between px-2.5 h-full shrink-0 ${
            leftSidebarOpen ? 'md:w-[var(--left-w)] md:border-r md:border-white/[0.07]' : ''
          }`}
        >
          <div className="flex items-center gap-2">
            {/* Mobile Hamburger */}
            <button
              onClick={() => setMobileDrawerOpen(true)}
              title={t('app.mobileMenuTooltip', 'Menu (Workspaces, History, Accounts, Remote)')}
              className="md:hidden p-1.5 -ml-1 rounded-md text-[#c4c4c4] hover:bg-white/[0.06]"
            >
              <Menu className="w-4 h-4" />
            </button>

            <div className="flex items-center gap-1.5">
              <TakoLogo className="w-5 h-5" />
              <span className="font-semibold tracking-tight text-[#f0f0f0] text-xs">tako</span>
            </div>

            {/* Desktop Left Sidebar Collapse Toggle (Orca PanelLeft icon) */}
            <button
              onClick={() => setLeftSidebarOpen((v) => !v)}
              title={t('app.toggleLeftSidebar', 'Toggle Workspaces Sidebar (Ctrl+Shift+B)')}
              className={`hidden md:inline-flex p-1 rounded-md transition-colors cursor-pointer ${
                leftSidebarOpen ? 'text-[#c4c4c4] hover:bg-white/[0.06]' : 'text-[#737373] hover:text-[#f0f0f0] hover:bg-white/[0.06]'
              }`}
            >
              <PanelLeft className="w-3.5 h-3.5" />
            </button>
          </div>

          {leftSidebarOpen && activeProject && (
            <button
              onClick={() => setCreateWTProjectId(activeProject.id)}
              title={t('app.newWorkspaceTooltip', 'New Workspace (Git Worktree) — Ctrl+Shift+N')}
              className="hidden md:inline-flex items-center gap-1 p-1 rounded text-[#8a8a90] hover:text-[#f0f0f0] hover:bg-white/[0.06] cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
            </button>
          )}

          {leftSidebarOpen && (
            <div
              onMouseDown={startResizeLeft}
              onDoubleClick={() => setLeftSidebarWidth(256)}
              title={t('app.resizeHandleTooltip', 'Drag to resize (Double-click to reset)')}
              className={`hidden md:block absolute top-0 -right-1 w-2 h-full cursor-col-resize z-30 transition-colors ${
                resizingSide === 'left' ? 'bg-white/25' : 'hover:bg-white/15'
              }`}
            />
          )}
        </div>

        {/* Center Chrome Zone: Orca-Style Integrated Workspace Tab Strip + "+" + "▷ Command" */}
        <div className="flex-1 min-w-0 h-full flex items-center justify-between px-2 gap-2 overflow-hidden">
          <div className="flex items-center gap-1 min-w-0 flex-1 overflow-x-auto no-scrollbar">
            {/* Active Workspace Pill */}
            {activeProject && (
              <div
                onClick={() => setCreateWTProjectId(activeProject.id)}
                title={t('app.activeWorkspaceTooltip', 'Project: {{project}} · Branch: {{branch}}\nClick to create or switch Workspace', {
                  project: activeProject.name,
                  branch: effectiveWorktreeBranch || 'main',
                })}
                className="flex items-center gap-1.5 px-2 py-0.5 mr-1 rounded-md bg-white/[0.04] hover:bg-white/[0.08] border border-white/[0.07] text-[11px] text-[#c4c4c4] shrink-0 cursor-pointer transition-colors"
              >
                <GitBranch className="w-3 h-3 text-[#8a8a90] shrink-0" />
                <span className="font-medium text-[#e5e5e5] truncate max-w-28">{activeProject.name}</span>
                {effectiveWorktreeBranch && (
                  <>
                    <span className="text-[#52525b]">/</span>
                    <span className="font-mono text-[#a3a3a3] truncate max-w-28">{effectiveWorktreeBranch}</span>
                  </>
                )}
              </div>
            )}

            {/* Workspace-Scoped Terminal Tabs */}
            {workspaceTabs.map((tab) => {
              const inSplit = visiblePanes.includes(tab.id);
              const isFocused = tab.id === activeTabId;
              const isCodex = tab.command?.includes('codex') || tab.title.toLowerCase().includes('codex');
              const isAgy = tab.command?.includes('agy') || tab.title.toLowerCase().includes('agy');
              return (
                <div
                  key={tab.id}
                  onClick={() => handleSelectTab(tab.id)}
                  onDoubleClick={() => handleRenameTab(tab)}
                  title={t('app.renameTabTooltip', '{{title}} ({{cwd}})\nDouble-click to rename tab', {
                    title: tab.title,
                    cwd: tab.cwd,
                  })}
                  className={`group flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs cursor-pointer shrink-0 transition-colors border ${
                    isFocused
                      ? 'bg-[#252529] text-[#f0f0f0] border-white/[0.1]'
                      : inSplit
                        ? 'bg-white/[0.05] text-[#d4d4d4] border-white/[0.07]'
                        : 'bg-transparent text-[#8a8a90] hover:text-[#e5e5e5] hover:bg-white/[0.04] border-transparent'
                  }`}
                >
                  {tab.status === 'running' && tab.activity_state === 'working' ? (
                    <AgentStateDot state="working" size="md" />
                  ) : tab.status === 'running' && (isCodex || isAgy) && tab.activity_state === 'done' ? (
                    <AgentStateDot state="done" size="md" />
                  ) : tab.status === 'exited' && typeof tab.exit_code === 'number' && tab.exit_code !== 0 ? (
                    <AgentStateDot state="failed" size="md" />
                  ) : null}
                  {isCodex ? (
                    <OpenAIIcon className="w-3.5 h-3.5 text-[#e4e4e7]" />
                  ) : isAgy ? (
                    <AntigravityIcon className="w-3.5 h-3.5" />
                  ) : (
                    <TerminalIcon className="w-3.5 h-3.5 text-[#8a8a90]" />
                  )}
                  <span className="max-w-40 truncate">{tab.title}</span>
                  {tab.account_name && (
                    <span className="px-1 py-0 rounded bg-white/[0.06] text-[#9e9e9e] text-[10px]">{tab.account_name}</span>
                  )}
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      requestCloseTab(tab);
                    }}
                    className="opacity-50 group-hover:opacity-100 p-0.5 rounded hover:bg-white/[0.1] text-[#8a8a90] hover:text-[#f0f0f0] cursor-pointer"
                  >
                    <X className="w-3 h-3" />
                  </button>
                </div>
              );
            })}

            {/* Orca-Style "+" Create Tab Menu right next to the last tab */}
            <div className="relative flex items-center shrink-0">
              <button
                onClick={() => handleNewTerminal('codex')}
                title={t('app.startCodexNewTab', 'Start new Codex CLI tab (Ctrl+Shift+K)')}
                className="p-1 rounded-l-md text-[#8a8a90] hover:text-[#f0f0f0] hover:bg-white/[0.06] cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
              </button>
              <button
                onClick={() => setPlusMenuOpen((v) => !v)}
                title={t('app.newTabMenuTooltip', 'Choose new tab type (Codex / Shell / Account)')}
                className="p-1 rounded-r-md text-[#737373] hover:text-[#e5e5e5] hover:bg-white/[0.06] cursor-pointer"
              >
                <ChevronDown className="w-3 h-3" />
              </button>

              {plusMenuOpen && (
                <div
                  className="fixed mt-1 top-9 z-50 w-64 rounded-[12px] orca-menu p-1.5 text-xs"
                  onMouseLeave={() => setPlusMenuOpen(false)}
                >
                  <button
                    onClick={() => {
                      setPlusMenuOpen(false);
                      handleNewTerminal('codex');
                    }}
                    className="w-full text-left px-2.5 py-1.5 rounded-lg hover:bg-white/[0.06] flex items-center justify-between text-[#f0f0f0] cursor-pointer"
                  >
                    <span className="flex items-center gap-2">
                      <OpenAIIcon className="w-3.5 h-3.5 text-[#e4e4e7]" />
                      <span>{t('app.startCodexCli', 'Start Codex CLI')}</span>
                    </span>
                    <kbd className="text-[10px] text-[#737373] font-mono">^⇧K</kbd>
                  </button>
                  <button
                    onClick={() => {
                      setPlusMenuOpen(false);
                      handleNewTerminal();
                    }}
                    className="w-full text-left px-2.5 py-1.5 rounded-lg hover:bg-white/[0.06] flex items-center justify-between text-[#d4d4d4] cursor-pointer"
                  >
                    <span className="flex items-center gap-2">
                      <TerminalIcon className="w-3.5 h-3.5 text-[#a3a3a3]" />
                      <span>{t('app.blankPowershell', 'Blank PowerShell')}</span>
                    </span>
                    <kbd className="text-[10px] text-[#737373] font-mono">^⇧T</kbd>
                  </button>

                  {codexAccounts.length > 0 && (
                    <>
                      <div className="my-1 border-t border-white/[0.07]" />
                      <div className="px-2.5 py-1 text-[10px] text-[#737373] uppercase">
                        {t('app.codexWithAccount', 'Codex with Account')}
                      </div>
                      {codexAccounts.map((acc) => {
                        const primaryLabel =
                          acc.email && (/^[0-9a-f]{12,64}$/i.test(acc.display_name) || acc.display_name === 'Codex Default')
                            ? acc.email
                            : acc.display_name;
                        const secondaryLabel =
                          acc.email && acc.email !== primaryLabel
                            ? acc.email
                            : acc.plan_label || acc.workspace_label || '';
                        return (
                          <button
                            key={acc.id}
                            onClick={() => {
                              setPlusMenuOpen(false);
                              handleNewTerminal('codex', acc.id);
                            }}
                            className="w-full text-left px-2.5 py-1.5 rounded-lg hover:bg-white/[0.06] flex items-center justify-between gap-2 text-[#c4c4c4] cursor-pointer"
                          >
                            <div className="flex items-center gap-2 min-w-0">
                              <OpenAIIcon className="w-3.5 h-3.5 text-[#a1a1aa] shrink-0" />
                              <div className="min-w-0">
                                <div className="truncate font-medium text-[#e4e4e7]">{primaryLabel}</div>
                                {secondaryLabel && (
                                  <div className="truncate text-[10px] text-[#8a8a90]">
                                    {secondaryLabel}
                                    {acc.plan_label && secondaryLabel !== acc.plan_label ? ` · ${acc.plan_label}` : ''}
                                  </div>
                                )}
                              </div>
                            </div>
                            <div className="flex items-center gap-1 shrink-0">
                              {acc.plan_label && (
                                <span className="text-[9.5px] px-1.5 py-0.2 rounded bg-white/[0.06] text-[#a1a1aa]">
                                  {acc.plan_label}
                                </span>
                              )}
                              {(activeProject?.default_codex_account_id === acc.id ||
                                (!activeProject?.default_codex_account_id && acc.is_global_default)) && (
                                <span className="text-[9.5px] px-1.5 py-0.2 rounded bg-emerald-500/15 text-emerald-400">
                                  Default
                                </span>
                              )}
                            </div>
                          </button>
                        );
                      })}
                    </>
                  )}
                </div>
              )}
            </div>

            {/* Orca-Style "▷ Command" Quick Launcher Pill */}
            <button
              onClick={() => setPaletteOpen(true)}
              title="Command Palette & Quick Actions (Ctrl+Shift+P)"
              className="hidden sm:inline-flex items-center gap-1 px-2 py-1 rounded-md text-xs text-[#8a8a90] hover:text-[#f0f0f0] hover:bg-white/[0.06] transition-colors shrink-0 cursor-pointer"
            >
              <Play className="w-3 h-3" />
              <span>Command</span>
            </button>
          </div>

          {/* Right side of Center Tab Bar: Pane Split Controls & Right Inspector Toggle */}
          <div className="flex items-center gap-0.5 shrink-0">
            {visiblePanes.length > 1 && (
              <button
                onClick={() =>
                  activeTabId &&
                  updateWorkspaceLayout(workspaceKey, (prev) => ({
                    ...prev,
                    splitPaneIds: [activeTabId],
                  }))
                }
                className="text-[11px] text-[#e5e5e5] hover:bg-white/[0.1] px-2 py-0.5 rounded bg-white/[0.06] border border-white/[0.08] cursor-pointer mr-1"
              >
                Unsplit ({visiblePanes.length})
              </button>
            )}

            <button
              onClick={() => handleSplit('vertical')}
              title={t('app.splitVertical', 'Split Pane Vertically (Ctrl+Shift+\\)')}
              className="hidden md:inline-flex p-1.5 rounded-md text-[#8a8a90] hover:text-[#f0f0f0] hover:bg-white/[0.06] cursor-pointer"
            >
              <Columns2 className="w-3.5 h-3.5" />
            </button>
            <button
              onClick={() => handleSplit('horizontal')}
              title={t('app.splitHorizontal', 'Split Pane Horizontally (Ctrl+Shift+-)')}
              className="hidden md:inline-flex p-1.5 rounded-md text-[#8a8a90] hover:text-[#f0f0f0] hover:bg-white/[0.06] cursor-pointer"
            >
              <Rows2 className="w-3.5 h-3.5" />
            </button>
            <button
              onClick={handleOpenExternal}
              title={t('app.openExternalTerminal', 'Open workspace folder in external Windows Terminal')}
              className="hidden md:inline-flex p-1.5 rounded-md text-[#8a8a90] hover:text-[#f0f0f0] hover:bg-white/[0.06] cursor-pointer"
            >
              <ExternalLink className="w-3.5 h-3.5" />
            </button>
            <button
              onClick={() => openSettings('general')}
              title={t('app.settingsTooltip', 'Settings (Ctrl+,)')}
              className="p-1.5 rounded-md text-[#8a8a90] hover:text-[#f0f0f0] hover:bg-white/[0.06] cursor-pointer"
            >
              <Settings className="w-3.5 h-3.5" />
            </button>

            {!rightSidebarOpen && (
              <button
                onClick={() => setRightSidebarOpen(true)}
                title={t('app.openRightInspector', 'Open Right Inspector (History, Accounts, Usage, Remote)')}
                className="hidden md:inline-flex p-1.5 rounded-md text-[#737373] hover:text-[#f0f0f0] hover:bg-white/[0.06] transition-colors cursor-pointer"
              >
                <PanelRight className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>

        {/* Right Chrome Zone (matches Right Sidebar width when open, so the vertical border cuts straight through the top bar!) */}
        {rightSidebarOpen && (
          <div
            style={{ width: rightSidebarWidth }}
            className="relative hidden md:flex md:shrink-0 h-full items-center justify-between px-2.5 border-l border-white/[0.07]"
          >
            <div
              onMouseDown={startResizeRight}
              onDoubleClick={() => setRightSidebarWidth(320)}
              title={t('app.resizeHandleTooltip', 'Drag to resize (Double-click to reset)')}
              className={`hidden md:block absolute top-0 -left-1 w-2 h-full cursor-col-resize z-30 transition-colors ${
                resizingSide === 'right' ? 'bg-white/25' : 'hover:bg-white/15'
              }`}
            />
            <div className="flex items-center gap-1">
              <button
                onClick={() => setRightTab('history')}
                title="Agent Session History (Ctrl+Shift+H)"
                className={`flex items-center gap-1.5 px-2 py-1 rounded-md text-xs font-medium cursor-pointer transition-colors ${
                  rightTab === 'history' ? 'bg-[#252529] text-[#f0f0f0]' : 'text-[#8a8a90] hover:text-[#e5e5e5]'
                }`}
              >
                <History className="w-3.5 h-3.5" />
                <span>{t('app.tabHistory', 'History')}</span>
              </button>
              <button
                onClick={() => setRightTab('accounts')}
                title="Codex & Antigravity Accounts"
                className={`flex items-center gap-1.5 px-2 py-1 rounded-md text-xs font-medium cursor-pointer transition-colors ${
                  rightTab === 'accounts' ? 'bg-[#252529] text-[#f0f0f0]' : 'text-[#8a8a90] hover:text-[#e5e5e5]'
                }`}
              >
                <Users className="w-3.5 h-3.5" />
                <span>{t('app.tabAccounts', 'Accounts')}</span>
              </button>
              <button
                onClick={() => setRightTab('usage')}
                title="Usage, Rate Limits (5h / 7d) & Token Analytics"
                className={`flex items-center gap-1.5 px-2 py-1 rounded-md text-xs font-medium cursor-pointer transition-colors ${
                  rightTab === 'usage' ? 'bg-[#252529] text-[#f0f0f0]' : 'text-[#8a8a90] hover:text-[#e5e5e5]'
                }`}
              >
                <BarChart3 className="w-3.5 h-3.5" />
                <span>{t('app.tabUsage', 'Usage')}</span>
              </button>
              <button
                onClick={() => setRightTab('remote')}
                title="Mobile Remote Pairing"
                className={`flex items-center gap-1.5 px-2 py-1 rounded-md text-xs font-medium cursor-pointer transition-colors ${
                  rightTab === 'remote' ? 'bg-[#252529] text-[#f0f0f0]' : 'text-[#8a8a90] hover:text-[#e5e5e5]'
                }`}
              >
                <Smartphone className="w-3.5 h-3.5" />
                <span>{t('app.tabRemote', 'Remote')}</span>
              </button>
            </div>
            <button
              onClick={() => setRightSidebarOpen(false)}
              title={t('app.hideRightInspector', 'Hide Right Inspector')}
              className="p-1.5 rounded-md text-[#8a8a90] hover:text-[#f0f0f0] hover:bg-white/[0.06] transition-colors cursor-pointer"
            >
              <PanelRight className="w-3.5 h-3.5" />
            </button>
          </div>
        )}
      </header>

      {/* Main 3-Column Workbench (Orca Architecture: Left Workspaces Sidebar | Center Terminal Stage | Right Inspector Dock) */}
      <div className="flex-1 min-h-0 flex">
        {/* Column 1: Left Workspaces & Projects Sidebar */}
        {leftSidebarOpen && (
          <aside
            style={{ width: leftSidebarWidth }}
            className="relative hidden md:flex md:shrink-0 border-r border-white/[0.07] bg-[#141416] flex-col min-h-0"
          >
            <div
              onMouseDown={startResizeLeft}
              onDoubleClick={() => setLeftSidebarWidth(256)}
              title={t('app.resizeSidebarTooltip', 'Drag to resize (Double-click to reset)')}
              className={`hidden md:block absolute top-0 -right-1 w-2 h-full cursor-col-resize z-30 transition-colors ${
                resizingSide === 'left' ? 'bg-white/25' : 'hover:bg-white/15'
              }`}
            />
            <WorkspaceTreePanel
              projects={projectsQ.data?.items ?? []}
              activeProjectId={activeProjectId}
              activeWorktreePath={effectiveWorktreePath}
              openTabIds={openTabIdSet}
              terminals={terminalsQ.data?.items ?? []}
              hasNativePicker={hasNativePicker}
              onSelectWorktree={selectWorkspace}
              onRequestCreateWorktree={(pid) => setCreateWTProjectId(pid)}
              onQuickCreateWorkspace={handleQuickCreateWorkspace}
              onQuickStartCodex={(pid, cwd, branch, accId) => handleNewTerminal('codex', accId, false, cwd, pid, branch)}
              onQuickStartShell={(pid, cwd, branch) => handleNewTerminal(undefined, undefined, false, cwd, pid, branch)}
              onAttachTerminal={(t) => attachTab(t)}
              onKillTerminal={killAndCloseTab}
              onAddProject={handleAddProject}
              onNativePickFolder={handleNativeFolderPick}
              onOpenSettings={openSettings}
            />
          </aside>
        )}

        {/* Column 2: Center Terminal Stage */}
        <main className="flex-1 min-w-0 flex flex-col bg-[#09090b]">
          <div className="flex-1 min-h-0 relative">
            {workspaceTabs.length === 0 && (
              <div className="absolute inset-0 z-10">
                <WorkspaceLaunchpad
                  project={activeProject}
                  worktreePath={effectiveWorktreePath}
                  worktreeBranch={effectiveWorktreeBranch}
                  workspaceAccountName={
                    codexAccounts.find((a) => a.id === activeProject?.default_codex_account_id)?.display_name
                  }
                  onNewShell={() => handleNewTerminal()}
                  onStartCodex={() => handleNewTerminal('codex')}
                  onCreateWorktree={() => activeProjectId && setCreateWTProjectId(activeProjectId)}
                  onResumeSession={(sid) => setResumeSessionId(sid)}
                />
              </div>
            )}

            {/* Keep all openTabs mounted across workspaces so switching worktrees is 0ms instant */}
            <div
              className={`h-full w-full flex ${splitDir === 'vertical' ? 'flex-row' : 'flex-col'} gap-px bg-white/[0.08]`}
              style={{ display: workspaceTabs.length > 0 ? 'flex' : 'none' }}
            >
              {openTabs.map((tab) => {
                const inCurrentWorkspace = !effectiveWorktreePath || pathsMatch(tab.cwd, effectiveWorktreePath);
                const isVisible = inCurrentWorkspace && visiblePanes.includes(tab.id);
                const isFocused = inCurrentWorkspace && tab.id === activeTabId;
                return (
                  <div
                    key={tab.id}
                    onMouseDown={() =>
                      updateWorkspaceLayout(workspaceKey, (prev) => ({ ...prev, activeTabId: tab.id }))
                    }
                    style={{ display: isVisible ? 'flex' : 'none' }}
                    className={`flex-1 min-w-0 min-h-0 flex-col bg-[#09090b] ${
                      visiblePanes.length > 1 && isFocused ? 'ring-1 ring-inset ring-white/25' : ''
                    }`}
                  >
                    <TerminalView
                      terminalId={tab.id}
                      cwd={tab.cwd}
                      accountName={tab.account_name}
                      pid={tab.pid}
                      active={isVisible}
                      onStatusChange={(st) => {
                        setOpenTabs((prev) => prev.map((t) => (t.id === tab.id ? { ...t, status: st } : t)));
                      }}
                    />
                  </div>
                );
              })}
            </div>
          </div>
        </main>

        {/* Column 3: Orca-Style Right Inspector Sidebar (Agent Session History, Accounts, Mobile Remote) */}
        {rightSidebarOpen && (
          <aside
            style={{ width: rightSidebarWidth }}
            className="relative hidden md:flex md:shrink-0 border-l border-white/[0.07] bg-[#141416] flex-col min-h-0"
          >
            <div
              onMouseDown={startResizeRight}
              onDoubleClick={() => setRightSidebarWidth(320)}
              title={t('app.resizeSidebarTooltip', 'Drag to resize (Double-click to reset)')}
              className={`hidden md:block absolute top-0 -left-1 w-2 h-full cursor-col-resize z-30 transition-colors ${
                resizingSide === 'right' ? 'bg-white/25' : 'hover:bg-white/15'
              }`}
            />
            {/* Right Inspector Body */}
            <div className="flex-1 min-h-0 flex flex-col">
              {rightTab === 'history' && (
                <HistoryPanel
                  activeProjectId={activeProjectId}
                  activeWorktreePath={effectiveWorktreePath}
                  onRequestResume={(sid) => setResumeSessionId(sid)}
                />
              )}
              {rightTab === 'accounts' && (
                <div className="flex-1 min-h-0 flex flex-col">
                  {activeProject && (
                    <div className="p-2.5 border-b border-white/[0.07] bg-[#101012] space-y-1">
                      <label className="block text-[11px] text-[#8a8a90]">
                        {t('app.defaultAccountForProject', 'Default Account for Project')}{' '}
                        <strong className="text-[#e5e5e5]">{activeProject.name}</strong>:
                      </label>
                      <select
                        value={activeProject.default_codex_account_id ?? ''}
                        onChange={(e) => handleWorkspaceDefaultAccountChange(e.target.value)}
                        className="w-full bg-[#1a1a1d] border border-white/[0.08] rounded-md px-2 py-1 text-xs text-[#e5e5e5]"
                      >
                        <option value="">{t('app.useGlobalDefault', '(Use Global Default)')}</option>
                        {codexAccounts.map((a) => (
                          <option key={a.id} value={a.id}>
                            {a.display_name}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}
                  <div className="flex-1 min-h-0">
                    <AccountsPanel onOpenTerminal={(t) => attachTab(t)} />
                  </div>
                </div>
              )}
              {rightTab === 'usage' && <UsagePanel compact />}
              {rightTab === 'remote' && <RemotePanel />}
            </div>
          </aside>
        )}
      </div>

      {/* Mobile Slide-Over Drawer */}
      {mobileDrawerOpen && (
        <div
          className="md:hidden fixed inset-0 z-50 flex bg-black/70 backdrop-blur-xs"
          onClick={() => setMobileDrawerOpen(false)}
        >
          <div
            className="w-[85vw] max-w-xs h-full bg-[#141416] border-r border-white/[0.08] flex flex-col shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between px-3 py-2.5 border-b border-white/[0.07]">
              <div className="flex gap-1 text-[11px]">
                {(
                  [
                    { id: 'projects', label: 'Workspaces' },
                    { id: 'history', label: 'History' },
                    { id: 'accounts', label: 'Acc' },
                    { id: 'usage', label: 'Usage' },
                    { id: 'remote', label: 'Remote' },
                  ] as const
                ).map((t) => (
                  <button
                    key={t.id}
                    onClick={() => setMobileTab(t.id)}
                    className={`px-2 py-1 rounded-md font-medium ${
                      mobileTab === t.id ? 'bg-[#252529] text-[#f0f0f0]' : 'text-[#8a8a90]'
                    }`}
                  >
                    {t.label}
                  </button>
                ))}
              </div>
              <button onClick={() => setMobileDrawerOpen(false)} className="p-1 text-[#8a8a90]">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="flex-1 min-h-0">
              {mobileTab === 'projects' && (
                <WorkspaceTreePanel
                  projects={projectsQ.data?.items ?? []}
                  activeProjectId={activeProjectId}
                  activeWorktreePath={effectiveWorktreePath}
                  openTabIds={openTabIdSet}
                  terminals={terminalsQ.data?.items ?? []}
                  hasNativePicker={hasNativePicker}
                  onSelectWorktree={(pid, wtPath, branch) => {
                    selectWorkspace(pid, wtPath, branch);
                    setMobileDrawerOpen(false);
                  }}
                  onRequestCreateWorktree={(pid) => {
                    setMobileDrawerOpen(false);
                    setCreateWTProjectId(pid);
                  }}
                  onQuickCreateWorkspace={async (pid) => {
                    setMobileDrawerOpen(false);
                    await handleQuickCreateWorkspace(pid);
                  }}
                  onQuickStartCodex={(pid, cwd, branch, accId) => handleNewTerminal('codex', accId, false, cwd, pid, branch)}
                  onQuickStartShell={(pid, cwd, branch) => handleNewTerminal(undefined, undefined, false, cwd, pid, branch)}
                  onAttachTerminal={(t) => {
                    attachTab(t);
                    setMobileDrawerOpen(false);
                  }}
                  onKillTerminal={killAndCloseTab}
                  onAddProject={handleAddProject}
                  onNativePickFolder={handleNativeFolderPick}
                  onOpenSettings={(tab) => {
                    setMobileDrawerOpen(false);
                    openSettings(tab);
                  }}
                />
              )}
              {mobileTab === 'history' && (
                <HistoryPanel
                  activeProjectId={activeProjectId}
                  activeWorktreePath={effectiveWorktreePath}
                  onRequestResume={(sid) => {
                    setMobileDrawerOpen(false);
                    setResumeSessionId(sid);
                  }}
                />
              )}
              {mobileTab === 'accounts' && (
                <AccountsPanel
                  onOpenTerminal={(t) => {
                    attachTab(t);
                    setMobileDrawerOpen(false);
                  }}
                />
              )}
              {mobileTab === 'usage' && <UsagePanel compact />}
              {mobileTab === 'remote' && <RemotePanel />}
            </div>
          </div>
        </div>
      )}

      {/* Orca-Style Compact Bottom Status Bar (Desktop) */}
      <footer className="hidden md:flex h-6 shrink-0 items-center justify-between px-3 border-t border-white/[0.07] bg-[#141416] text-[11px] text-[#8a8a90] select-none">
        <div className="flex items-center gap-3 min-w-0">
          <span className="flex items-center gap-1.5 shrink-0">
            <span className={`w-1.5 h-1.5 rounded-full ${healthQ.isSuccess ? 'bg-emerald-400' : 'bg-red-500'}`} />
            tako {healthQ.data ? `v${healthQ.data.version}` : 'offline'}
          </span>
          {activeProject && <span className="text-[#c4c4c4] font-medium truncate">{activeProject.name}</span>}
          {effectiveWorktreeBranch && (
            <span className="flex items-center gap-1 text-[#a3a3a3] font-mono shrink-0">
              <GitBranch className="w-3 h-3 text-[#737373]" /> {effectiveWorktreeBranch}
              {(activeWorktreeObj?.dirty_count ?? 0) > 0 ? ` (+${activeWorktreeObj?.dirty_count})` : ''}
            </span>
          )}
          {effectiveWorktreePath && (
            <span className="hidden lg:inline font-mono text-[#696970] truncate max-w-md">{effectiveWorktreePath}</span>
          )}
        </div>
        <div className="flex items-center gap-3 shrink-0">
          {(() => {
            const activeAccId =
              activeProject?.default_codex_account_id ||
              codexAccounts.find((a) => a.is_global_default)?.id ||
              codexAccounts[0]?.id;
            const activeQuota = usageQ.data?.codex_accounts?.find((q) => q.account_id === activeAccId);
            const agyQuota = usageQ.data?.antigravity;
            const mode = loadUsagePercentMode();
            const c5h = activeQuota?.session_window;
            const c7d = activeQuota?.weekly_window;
            const agy7d = agyQuota?.weekly_window;
            if (!c5h && !c7d && !agy7d && !(usageQ.data?.summary?.total_tokens)) return null;
            return (
              <>
                <button
                  onClick={() => {
                    setRightSidebarOpen(true);
                    setRightTab('usage');
                  }}
                  title={t('app.openUsageTooltip', 'Click to open Usage, Rate Limits & Token Analytics')}
                  className="flex items-center gap-2.5 px-1.5 py-0.5 rounded hover:bg-white/[0.06] hover:text-[#f0f0f0] transition-colors cursor-pointer font-mono"
                >
                  {(c5h || c7d) && (
                    <span className="flex items-center gap-1.5">
                      <OpenAIIcon className="w-3 h-3 text-[#d4d4d8]" />
                      <span className="text-[#a1a1aa]">Codex</span>
                      {c5h && (
                        <span className="flex items-center gap-1">
                          <span className="text-[10px] text-[#73737a]">5h</span>
                          <span className="w-6 h-1 rounded-full bg-white/[0.1] overflow-hidden inline-block">
                            <span
                              className="block h-full bg-[#e4e4e7]"
                              style={{ width: `${mode === 'remaining' ? c5h.remaining_percent : c5h.used_percent}%` }}
                            />
                          </span>
                          <span className="text-[#e4e4e7]">
                            {Math.round(mode === 'remaining' ? c5h.remaining_percent : c5h.used_percent)}%
                          </span>
                        </span>
                      )}
                      {c7d && (
                        <span className="flex items-center gap-1">
                          <span className="text-[10px] text-[#73737a]">7d</span>
                          <span className="w-6 h-1 rounded-full bg-white/[0.1] overflow-hidden inline-block">
                            <span
                              className="block h-full bg-[#e4e4e7]"
                              style={{ width: `${mode === 'remaining' ? c7d.remaining_percent : c7d.used_percent}%` }}
                            />
                          </span>
                          <span className="text-[#e4e4e7]">
                            {Math.round(mode === 'remaining' ? c7d.remaining_percent : c7d.used_percent)}%
                          </span>
                        </span>
                      )}
                    </span>
                  )}
                  {agy7d && (
                    <span className="flex items-center gap-1">
                      <AntigravityIcon className="w-3 h-3" />
                      <span className="text-[#a1a1aa]">AGY</span>
                      <span className="w-6 h-1 rounded-full bg-white/[0.1] overflow-hidden inline-block">
                        <span
                          className="block h-full bg-[#e4e4e7]"
                          style={{ width: `${mode === 'remaining' ? agy7d.remaining_percent : agy7d.used_percent}%` }}
                        />
                      </span>
                      <span className="text-[#e4e4e7]">
                        {Math.round(mode === 'remaining' ? agy7d.remaining_percent : agy7d.used_percent)}%
                      </span>
                    </span>
                  )}
                  {usageQ.data?.summary && usageQ.data.summary.total_tokens > 0 && (
                    <span className="text-[#a1a1aa]">
                      {formatCompactTokens(usageQ.data.summary.total_tokens)} ({formatUSD(usageQ.data.summary.estimated_cost_usd)})
                    </span>
                  )}
                </button>
                <span className="text-white/[0.14]">·</span>
              </>
            );
          })()}
          <button
            onClick={() => openSettings('accounts')}
            className="hover:text-[#f0f0f0] transition-colors cursor-pointer"
          >
            Acc:{' '}
            <span className="text-[#c4c4c4]">
              {codexAccounts.find((a) => a.id === activeProject?.default_codex_account_id)?.display_name || 'Default'}
            </span>
          </button>
          <span className="text-white/[0.14]">·</span>
          <span>
            {workspaceTabs.length} tab{workspaceTabs.length === 1 ? '' : 's'}
          </span>
          <span className="text-white/[0.14]">·</span>
          <span>{openTabs.filter((t) => t.status === 'running').length} running</span>
        </div>
      </footer>

      {/* Command Palette (Ctrl+Shift+P) */}
      <CommandPalette
        open={paletteOpen}
        onClose={() => setPaletteOpen(false)}
        projects={projectsQ.data?.items ?? []}
        accounts={accountsQ.data?.items ?? []}
        onSelectProject={(id) => {
          const prj = projectsQ.data?.items.find((p) => p.id === id);
          if (prj) selectWorkspace(prj.id, prj.display_path, prj.git_branch);
        }}
        onNewWorkspace={() => activeProjectId && setCreateWTProjectId(activeProjectId)}
        onNewShell={() => handleNewTerminal()}
        onStartCodex={(accId) => handleNewTerminal('codex', accId)}
        onSplit={handleSplit}
        onOpenExternal={handleOpenExternal}
        onSwitchSidebar={(t) => {
          if (t === 'projects') {
            setLeftSidebarOpen(true);
          } else {
            setRightSidebarOpen(true);
            setRightTab(t);
          }
        }}
        onOpenSettings={() => openSettings('general')}
        onStopDaemon={handleStopDaemon}
      />

      {/* Orca-Style Settings Modal (Ctrl+,) */}
      <SettingsModal
        open={settingsOpen}
        initialTab={settingsTab}
        activeProject={activeProject}
        onClose={() => setSettingsOpen(false)}
        onOpenTerminal={(t) => attachTab(t)}
        onStopDaemon={handleStopDaemon}
      />

      {/* Orca-Style New Workspace (Git Worktree) Composer Modal */}
      <CreateWorktreeModal
        projectId={createWTProjectId}
        projects={projectsQ.data?.items ?? []}
        accounts={accountsQ.data?.items ?? []}
        onClose={() => setCreateWTProjectId(null)}
        onCreated={handleWorkspaceCreated}
      />

      {/* Resume Account Picker Modal */}
      <ResumeAccountModal
        sessionId={resumeSessionId}
        workspaceProjectId={activeProjectId}
        onClose={() => setResumeSessionId(null)}
        onResumed={(t) => attachTab(t)}
      />

      {/* Instant In-App Folder Picker Modal (works on Desktop Browser & Mobile Remote!) */}
      <FolderPickerModal
        open={projectPickerOpen}
        title={t('app.selectProjectFolderTitle', 'Select Project / Git Repository Folder')}
        onClose={() => setProjectPickerOpen(false)}
        onSelect={(picked) => {
          void handleAddProject(picked);
        }}
      />

      {/* Global In-App Confirm / Prompt / Alert Dialog Host */}
      <AppDialogHost />

      {/* Orca-Style Stop Running Command Prompt */}
      {closePromptTab && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center orca-backdrop p-4"
          onClick={() => setClosePromptTab(null)}
        >
          <div
            className="w-full max-w-[380px] rounded-[10px] orca-dialog p-5 space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 className="text-[13.5px] font-semibold text-[#f4f4f5]">
              {t('app.stopRunningCommandTitle', 'Stop the running command?')}
            </h3>
            <div className="flex items-center justify-between gap-3 pt-0.5">
              <label className="flex items-center gap-2 text-xs text-[#9e9ea6] hover:text-[#d4d4d8] cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={dontAskCloseAgain}
                  onChange={(e) => setDontAskCloseAgain(e.target.checked)}
                  className="w-3.5 h-3.5 rounded border-white/20 bg-transparent accent-[#a34848] cursor-pointer"
                />
                <span>{t('app.dontAskAgain', "Don't ask again")}</span>
              </label>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setClosePromptTab(null)}
                  className="px-3 py-1.5 rounded-lg text-xs font-medium bg-[#141416] hover:bg-white/[0.06] border border-white/[0.12] text-[#e4e4e7] transition-colors cursor-pointer"
                >
                  {t('common.cancel', 'Cancel')}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    if (dontAskCloseAgain) {
                      saveSettings({ confirmOnCloseRunningTab: false });
                    }
                    void killAndCloseTab(closePromptTab.id);
                  }}
                  className="px-3 py-1.5 rounded-lg text-xs font-medium bg-[#9e4b4b] hover:bg-[#b25555] text-white transition-colors cursor-pointer"
                >
                  {t('app.stopAndClose', 'Stop and close')}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
