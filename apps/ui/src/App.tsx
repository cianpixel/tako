import {menuTrigger} from './components/overlays/RadixOverlays';
import { useStartupWorktreeRefresh } from './hooks/useStartupWorktreeRefresh';
import { MenuSurface, ModalSurface, RetainedOverlay, MenuSub, MenuSubTrigger, MenuSubContent } from './components/overlays/RadixOverlays';
import {loadFileViewerPane,loadDiffViewerPane,warmEditorOnIntent} from './utils/editorPrewarm';
import { useWorkspaceEditorTabs } from './hooks/useWorkspaceEditorTabs';
import {useVisibilityCatchUp} from './hooks/useVisibilityCatchUp';
import {useDocumentVisible} from './hooks/useDocumentVisible';
import React, { Suspense, lazy, useCallback, useEffect, useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  api,
  resolveEffectiveAgentState,
  TerminalInfo,
  type WorkspacePathChange,
  type WorkspaceDiffTarget,
} from './api/client';
import {loadResumeAccountModal,loadCommandPalette,loadCreateWorktreeModal,loadFolderPickerModal,loadSettingsModal,loadTabLauncherMenu,startupCodeWarmers,loadRightInspectorSidebar,loadCombinedDiffPane,loadGitGraphPane,onCodeIntent} from './utils/uiCodeLoaders';
import {scheduleIdlePrewarm} from './utils/idlePrewarm';
import { DeferredTerminalView } from './components/DeferredTerminalView';
import { markStartup, releaseStartupBackground, useStartupBackground } from './utils/startup';
import { AntigravityStatusUsage } from './components/AntigravityStatusUsage';
import { AppDialogHost, showAlert, showConfirm } from './components/AppDialog';
import {
  WorkspaceTreePanel,
  getWorktreeCodexAccountId,
  clearWorktreeUnread,
  wakeWorktree,
  WORKTREE_META_UPDATED_EVENT,
} from './components/WorkspaceTreePanel';
import type { WorkspaceCreatedAction } from './components/CreateWorktreeModal';
import { WorkspaceLaunchpad } from './components/WorkspaceLaunchpad';
import type { SettingsTabId } from './components/SettingsModal';
import { QuickCommandsMenu } from './components/QuickCommandsMenu';
const RightInspectorSidebar = lazy(loadRightInspectorSidebar);
import { MobileRightDrawer } from './components/MobileRightDrawer';
import { MobileSessionTabBar, type MobileTabItem } from './components/MobileSessionTabBar';
import { loadInspectorBarPosition, type InspectorBarPosition } from './components/inspector/InspectorActivityBar';
import { AnimatedBottomSheet } from './components/MobileCustomKeyModal';
import { SidebarToggleIcon } from './components/SidebarToggleIcon';
import { notificationStore } from './utils/notifications';
import { acknowledgeTerminalActivity, refreshActivityMarks, setViewedActivityTerminal } from './utils/activityMarks';
import { BrowserPane } from './components/BrowserPane';
import { PaneGroupStrip } from './components/PaneGroupStrip';
import { MoveTabMenuItems } from './components/MoveTabMenuItems';
import { PaneDividers } from './components/PaneDividers';
import { bindPaneTabs, reconcilePaneTree, activatePaneTab, paneGeometry, paneLeaves, resizePaneTree, movePaneTab, splitPaneTab, replacePaneTabId, restoreSleepingPaneTree, parsePaneTree } from './utils/paneTree';
import { ownsWorkspaceTab, claimWorkspaceTab, subscribeWorkspaceWindows, transferWorkspaceTab, workspaceWindowId, windowSelectionKey } from './utils/workspaceWindows';
import { AppRail, type RailView } from './components/AppRail';
import { RailCatalogPage } from './components/RailCatalogPage';
import { TasksPage } from './components/TasksPage';
import { AutomationsPage } from './components/AutomationsPage';
import { NativeChatPane } from './components/NativeChatPane';
import { BotsSidebar } from './components/BotsSidebar';
const loadBotsPanel = () => import('./components/BotsPanel').then((module) => ({ default: module.BotsPanel }));
const BotsPanel = lazy(loadBotsPanel);

const ResumeAccountModal=lazy(loadResumeAccountModal);
const CommandPalette=lazy(loadCommandPalette);
const CreateWorktreeModal=lazy(loadCreateWorktreeModal);
const FolderPickerModal=lazy(loadFolderPickerModal);
const SettingsModal=lazy(loadSettingsModal);
const RailMobilePage=lazy(() => import('./components/RailMobilePage').then((module) => ({default:module.RailMobilePage})));
const TabLauncherMenu=lazy(loadTabLauncherMenu);
type LauncherPosition = { top: number; left: number };
function createLauncherState() {
  let position: LauncherPosition | null = null;
  const listeners = new Set<() => void>();
  return {
    get: () => position,
    subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    set: (next: LauncherPosition | null) => { position = next; listeners.forEach((listener) => listener()); },
  };
}
function LauncherStateView({ state, children }: { state: ReturnType<typeof createLauncherState>; children: (position: LauncherPosition | null) => React.ReactNode }) {
  const position = React.useSyncExternalStore(state.subscribe, state.get, state.get);
  return <>{children(position)}</>;
}
const FileViewerPane=lazy(loadFileViewerPane);
const DiffViewerPane=lazy(loadDiffViewerPane);
const CombinedDiffPane = lazy(loadCombinedDiffPane);
const GitGraphPane = lazy(loadGitGraphPane);

import {
  resolveEditorTabId,
  type DiffSourceKind,
  type WorkspaceEditorTab,
} from './components/editor/types';
import { splitPathDisplay } from './components/editor/syntax';
import { TakoTooltip } from './components/TakoTooltip';
import { AntigravityIcon, CmdIcon, GitBashIcon, OpenAIIcon, PowerShellIcon } from './components/ProviderIcons';
import { WorkspaceTabStrip } from './components/WorkspaceTabStrip';
import { InlineTitleInput } from './components/InlineTitleInput';
import { TerminalPaneHeader, terminalWorkspaceTitle } from './components/TerminalPaneHeader';
import { TakoLogo } from './components/TakoLogo';
import { PairingScreen } from './components/PairingScreen';
import { p2pSession } from './p2p/p2pSession';
import { formatCompactTokens, formatUSD, useUsagePercentMode } from './components/UsagePanel';
import { useGlobalEvents } from './hooks/useGlobalEvents';
import { useTranslation } from './i18n';
import { buildAgentLaunchCommand, loadSettings, saveSettings } from './utils/settings';
import { resolveTerminalProvider } from './utils/terminalProvider';
import { shellTabLabels, type ShellTabAssignments } from './utils/shellTabLabels';
import { TerminalTabStatus } from './components/TerminalTabStatus';
import { loadTerminalLayouts, restoreTerminalLayouts, saveTerminalLayouts, type WorkspaceLayoutState } from './utils/terminalLayouts';
import { hydrateSyncedPrefs, pushSyncedPref } from './utils/syncedPrefs';
import { registerAddedProjects } from './utils/registerAddedProjects';
import { UpdateCard } from './components/UpdateCard';
import {
  loadProjectSetupScript,
  normalizePathKey,
  normalizeProjectSetupScript,
  pathsMatch,
  suggestWorkspaceName,
} from './utils/workspaceNames';
import {
  Ban,
  ChevronRight,
  Columns2,
  Copy,
  FileText,
  Globe,
  MessageSquare,
  AppWindow,
  GitBranch,
  GitCompareArrows,
  GitGraph,
  Pencil,
  Pin,
  Play,
  Plus,
  Settings,
  SquareTerminal,
  Terminal as TerminalIcon,
  X,
  XSquare,
} from 'lucide-react';


const TAB_COLOR_PALETTE = [
  '#3b82f6', // blue
  '#a855f7', // purple
  '#ec4899', // pink
  '#ef4444', // red
  '#f97316', // orange
  '#eab308', // yellow
  '#22c55e', // green
  '#14b8a6', // teal
  '#9ca3af', // gray
];

interface TabUIMeta {
  paneTitle?: string;
  pinned?: boolean;
  color?: string;
}

function loadTabMeta(): Record<string, TabUIMeta> {
  try {
    const raw = localStorage.getItem('tako_tab_meta_v1');
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

export default function App() {
  useVisibilityCatchUp();
  const visible=useDocumentVisible();
  const qc = useQueryClient();
  const { t } = useTranslation();
  const [railView, setRailView] = useState<RailView>('workspaces');
  const [railWidth, setRailWidth] = useState(40);
  const railPage = ['tasks', 'automations', 'artifacts', 'skills', 'plugins', 'mobile'].includes(railView);
  const [leftSidebarOpen, setLeftSidebarOpen] = useState<boolean>(() => loadSettings().defaultLeftSidebarOpen);
  const [botsOpen, setBotsOpen] = useState(false);
  const [selectedBot, setSelectedBot] = useState('');
  const [createBotRequest, setCreateBotRequest] = useState(0);
  const [desktopLayout, setDesktopLayout] = useState(() => window.matchMedia('(min-width: 768px)').matches);
  useEffect(() => {
    const query = window.matchMedia('(min-width: 768px)');
    const update = () => setDesktopLayout(query.matches);
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, []);
  const [rightSidebarOpen, setRightSidebarOpen] = useState<boolean>(() => loadSettings().defaultRightSidebarOpen);
  const [focusExplorerSearchNonce, setFocusExplorerSearchNonce] = useState(0);
  const [terminalFolderRequest, setTerminalFolderRequest] = useState<{ cwd: string; workspaceCwd?: string; nonce: number }>();
  const [leftSidebarWidth, setLeftSidebarWidth] = useState<number>(() => {
    const saved = Number(localStorage.getItem('tako_left_sidebar_width'));
    return Number.isFinite(saved) && saved >= 190 && saved <= 520 ? saved : 280;
  });
  const [rightSidebarWidth, setRightSidebarWidth] = useState<number>(() => {
    const saved = Number(localStorage.getItem('tako_right_sidebar_width'));
    return Number.isFinite(saved) && saved >= 220 && saved <= 2000 ? saved : 280;
  });
  const [inspectorBarPosition, setInspectorBarPosition] = useState<InspectorBarPosition>(loadInspectorBarPosition);
  const [viewportWidth, setViewportWidth] = useState(() => innerWidth);
  useEffect(() => { const resize = () => setViewportWidth(innerWidth); window.addEventListener('resize', resize); return () => window.removeEventListener('resize', resize); }, []);
  const inspectorSideWidth = inspectorBarPosition === 'side' ? 40 : 0;
  const maxInspectorWidth = Math.max(220, viewportWidth - 320 - (leftSidebarOpen ? leftSidebarWidth : 0) - railWidth - inspectorSideWidth);
  const renderedInspectorWidth = Math.min(maxInspectorWidth, Math.max(220, rightSidebarWidth));
  const changeInspectorWidth = (width: number) => { const next = Math.min(maxInspectorWidth, Math.max(220, width)); setRightSidebarWidth(next); localStorage.setItem('tako_right_sidebar_width', String(next)); };
  const [resizingSide, setResizingSide] = useState<'left' | 'right' | null>(null);
  const [mobileDrawerOpen, setMobileDrawerOpen] = useState(false);
  const [mobileRightDrawerOpen, setMobileRightDrawerOpen] = useState(false);
  const [activeProjectId, setActiveProjectId] = useState<string | undefined>(
    () => localStorage.getItem(windowSelectionKey('tako_active_project')) || undefined,
  );
  const [activeWorktreePath, setActiveWorktreePath] = useState<string | undefined>(
    () => localStorage.getItem(windowSelectionKey('tako_active_worktree_path')) || undefined,
  );
  const [activeWorktreeBranch, setActiveWorktreeBranch] = useState<string | undefined>(
    () => localStorage.getItem(windowSelectionKey('tako_active_worktree_branch')) || undefined,
  );
  const [createWTProjectId, setCreateWTProjectId] = useState<string | null>(null);
  const [openTabs, setOpenTabs] = useState<TerminalInfo[]>([]);
  const [openEditorTabs, setOpenEditorTabs] = useWorkspaceEditorTabs(p2pSession.getState().host?.id || 'local');
  const openEditorTabsRef = React.useRef(openEditorTabs);
  openEditorTabsRef.current = openEditorTabs;
  const [tabCtxMenu, setTabCtxMenu] = useState<{ tab: TerminalInfo; x: number; y: number } | null>(null);
  const [editorCtxMenu, setEditorCtxMenu] = useState<{ id: string; x: number; y: number } | null>(null);
  const [tabCtxSub, setTabCtxSub] = useState<null | 'move-split' | 'split-term'>(null);
  const [tabSheet, setTabSheet] = useState<TerminalInfo | null>(null);
  const tabLongPressRef = React.useRef<number | null>(null);
  const tabLongPressTriggeredRef = React.useRef(false);
  const [tabMeta, setTabMeta] = useState<Record<string, TabUIMeta>>(loadTabMeta);
  const usagePercentMode = useUsagePercentMode();
  const [workspaceLayoutsHostId, setWorkspaceLayoutsHostId] = useState<string | null>(() => p2pSession.getState().host?.id ?? null);
  const [workspaceLayouts, setWorkspaceLayouts] = useState<Record<string, WorkspaceLayoutState>>(
    () => loadTerminalLayouts(p2pSession.getState().host?.id ?? null),
  );

  const updateTabMeta = useCallback((tabId: string, patch: Partial<TabUIMeta>) => {
    setTabMeta((prev) => {
      const nextEntry: TabUIMeta = { ...prev[tabId], ...patch };
      if (!nextEntry.pinned) delete nextEntry.pinned;
      if (!nextEntry.color) delete nextEntry.color;
      const next = { ...prev };
      if (!nextEntry.pinned && !nextEntry.color && !nextEntry.paneTitle) {
        delete next[tabId];
      } else {
        next[tabId] = nextEntry;
      }
      try {
        localStorage.setItem('tako_tab_meta_v1', JSON.stringify(next));
        pushSyncedPref('tab_meta', next);
      } catch {
        // ignore
      }
      return next;
    });
  }, []);

  useEffect(() => {
    const onTabMetaUpdated = () => setTabMeta(loadTabMeta());
    window.addEventListener('tako:tab-meta-updated', onTabMetaUpdated);
    return () => window.removeEventListener('tako:tab-meta-updated', onTabMetaUpdated);
  }, []);


  const [resumeSessionId, setResumeSessionId] = useState<string | null>(null);
  const [resumeSleepingId, setResumeSleepingId] = useState<string | null>(null);
  const [resumeSleepingScope, setResumeSleepingScope] = useState<string | null>(null);
  const [closePromptTab, setClosePromptTab] = useState<TerminalInfo | null>(null);
  const [dontAskCloseAgain, setDontAskCloseAgain] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [launcherState] = useState(createLauncherState);
  const plusBtnRef = React.useRef<HTMLButtonElement>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);

  const togglePlusMenu = useCallback(() => {
    if (launcherState.get()) { launcherState.set(null); return; }
    const rect = plusBtnRef.current?.getBoundingClientRect();
    if (rect) launcherState.set({ top: rect.bottom + 6, left: rect.left });
  }, [launcherState]);
  const [settingsTab, setSettingsTab] = useState<SettingsTabId>('general');
  const [projectPickerOpen, setProjectPickerOpen] = useState(false);
  const didInitialRestoreRef = React.useRef(false);
  const knownTerminalIdsRef = React.useRef<Set<string>>(new Set());
  const openTabsRef = React.useRef<TerminalInfo[]>(openTabs);
  openTabsRef.current = openTabs;

  const openSettings = useCallback((tab: SettingsTabId = 'general') => {
    setSettingsTab(tab);
    setSettingsOpen(true);
  }, []);

  useEffect(() => {
    const onOpenSettings = (ev: Event) => {
      const tab = (ev as CustomEvent<{ tab?: SettingsTabId }>).detail?.tab ?? 'general';
      openSettings(tab);
    };
    window.addEventListener('tako:open-settings', onOpenSettings);
    return () => window.removeEventListener('tako:open-settings', onOpenSettings);
  }, [openSettings]);

  const [p2pState, setP2pState] = useState(() => p2pSession.getState());
  useEffect(() => p2pSession.subscribe(setP2pState), []);
  const verifiedRemoteHost = React.useRef<string | null>(null);
  if(p2pState.phase === 'connected') verifiedRemoteHost.current=p2pState.host?.id ?? null;
  if(p2pState.phase === 'idle' || p2pState.phase === 'failed' || (p2pState.host?.id && p2pState.host.id!==verifiedRemoteHost.current)) verifiedRemoteHost.current=null;
  const isP2PConnected = p2pState.phase === 'connected' || (p2pState.phase === 'reconnecting' && verifiedRemoteHost.current===p2pState.host?.id);
  const activeP2PHostId = isP2PConnected ? p2pState.host?.id ?? null : null;
  useEffect(() => { notificationStore.switchScope(); void refreshActivityMarks(); }, [activeP2PHostId]);
  const prevP2PHostIdRef = React.useRef<string | null>(null);
  useEffect(() => {
    if (activeP2PHostId && activeP2PHostId !== prevP2PHostIdRef.current) {
      prevP2PHostIdRef.current = activeP2PHostId;
      setOpenTabs([]);
      setOpenEditorTabs([]);
      setWorkspaceLayoutsHostId(activeP2PHostId);
      setWorkspaceLayouts(loadTerminalLayouts(activeP2PHostId));
      didInitialRestoreRef.current = false;
      knownTerminalIdsRef.current.clear();
      qc.clear();
      void qc.invalidateQueries();
    } else if (!activeP2PHostId) {
      prevP2PHostIdRef.current = null;
    }
  }, [activeP2PHostId, qc]);

  const handleSwitchP2PHost = useCallback(() => {
    p2pSession.disconnect();
    setOpenTabs([]);
    setOpenEditorTabs([]);
    setWorkspaceLayouts({});
    setWorkspaceLayoutsHostId(null);
    didInitialRestoreRef.current = false;
    knownTerminalIdsRef.current.clear();
    qc.clear();
  }, [qc]);

  const healthQ = useQuery({
    queryKey: ['health', activeP2PHostId ?? 'direct'],
    queryFn: api.health,
    enabled: visible,
    staleTime:15_000,refetchOnWindowFocus:true,refetchIntervalInBackground:false,
    retry: (failureCount, err) => {
      const e = err as { status?: number; code?: string } | null;
      if (e?.status === 401 || e?.status === 403 || e?.code === 'HUB_ONLY') return false;
      return failureCount < 1;
    },
    refetchInterval: (query) => {
      const e = query.state.error as { status?: number; code?: string } | null;
      if (e?.status === 401 || e?.status === 403 || e?.code === 'HUB_ONLY') return false;
      return 20000;
    },
  });
  const isAuthed = healthQ.isSuccess;

  const backgroundReady = useStartupBackground(isAuthed);
  const codeWarmReady=useStartupBackground(isAuthed,true);
  useEffect(()=>{if(codeWarmReady)return scheduleIdlePrewarm(startupCodeWarmers);},[codeWarmReady]);
  const [resumePickerReady, setResumePickerReady] = useState(false);
  useEffect(() => {
    if (!codeWarmReady) return;
    let cancelled = false;
    void loadResumeAccountModal().then(() => {
      if (!cancelled) setResumePickerReady(true);
    }).catch(() => {}); // Optional activation must not break startup if loading fails.
    return () => { cancelled = true; };
  }, [codeWarmReady]);
  const [inspectorReady, setInspectorReady] = useState(false);
  useEffect(() => {
    if (!codeWarmReady || !desktopLayout) return;
    let cancelled = false;
    void loadRightInspectorSidebar().then(() => {
      if (!cancelled) setInspectorReady(true);
    }).catch(() => {});
    return () => { cancelled = true; };
  }, [codeWarmReady, desktopLayout]);
  const projectsQ = useQuery({ queryKey: ['projects'], queryFn: api.listProjects, enabled: isAuthed && visible,staleTime:15_000,refetchOnWindowFocus:true });
  const startupWorktreesComplete = useStartupWorktreeRefresh(projectsQ.data?.items ?? [], activeP2PHostId || 'local', isAuthed && backgroundReady && (projectsQ.isSuccess || projectsQ.isError));
  const [checkForUpdates, setCheckForUpdates] = useState(() => loadSettings().checkForUpdates);
  useEffect(() => {
    const refresh = () => setCheckForUpdates(loadSettings().checkForUpdates);
    window.addEventListener('tako:settings-updated', refresh);
    return () => window.removeEventListener('tako:settings-updated', refresh);
  }, []);
  const accountsQ = useQuery({ queryKey: ['accounts'], queryFn: api.listAccounts, enabled: isAuthed && visible,staleTime:15_000,refetchOnWindowFocus:true });
  const terminalsQ = useQuery({ queryKey: ['terminals'], queryFn: api.listTerminals, enabled: isAuthed && visible,staleTime:15_000,refetchOnWindowFocus:true });
  const usageQ = useQuery({
    queryKey: ['usage', '30d'],
    queryFn: () => api.getUsage('30d', false),
    enabled: backgroundReady && visible,
    refetchOnWindowFocus:true,refetchIntervalInBackground:false,
    refetchInterval: 60000,
    staleTime: 30000,
  });

  useEffect(() => {
    if (projectsQ.isSuccess && terminalsQ.isSuccess) markStartup('data-ready');
    if (terminalsQ.isSuccess && (!loadSettings().restoreRunningTerminalsOnLoad || !terminalsQ.data.items.some(terminal => terminal.status === 'running' && !terminal.workload_id))) releaseStartupBackground();
  }, [projectsQ.isSuccess, terminalsQ.isSuccess, terminalsQ.data]);
  const activeTabIdRef = React.useRef<string | null>(null);
  useGlobalEvents(isAuthed, () => activeTabIdRef.current);

  const activeProject = projectsQ.data?.items.find((p) => p.id === activeProjectId);
  const activeWorktreesQ = useQuery({
    queryKey: ['worktrees', activeProjectId],
    queryFn: () => api.listWorktrees(activeProjectId!),
    enabled: isAuthed && visible && !!activeProjectId,
    refetchOnWindowFocus:true,
    staleTime: 15000,
  });

  // Resolve current workspace path & branch (strictly undefined when no active project is selected)
  const effectiveWorktreePath = activeProject
    ? activeWorktreePath || activeProject.display_path
    : undefined;
  const activeWorktreeObj = useMemo(() => {
    const items = activeWorktreesQ.data?.items ?? [];
    if (!effectiveWorktreePath) return items.find((w) => w.is_main);
    return items.find((w) => pathsMatch(w.path, effectiveWorktreePath)) ?? items.find((w) => w.is_main);
  }, [activeWorktreesQ.data, effectiveWorktreePath]);

  const effectiveWorktreeBranch = activeProject
    ? activeWorktreeObj?.branch || activeWorktreeBranch || activeProject.git_branch
    : undefined;
  const workspaceKey = normalizePathKey(effectiveWorktreePath) || '__global__';

  useEffect(() => {
    if (activeProjectId) {
      localStorage.setItem(windowSelectionKey('tako_active_project'), activeProjectId);
      if (backgroundReady) {
        void api.prepareWorktree(activeProjectId).catch(() => {});
      }
    } else {
      localStorage.removeItem(windowSelectionKey('tako_active_project'));
    }
  }, [activeProjectId, backgroundReady]);

  const startResizeLeft = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    setResizingSide('left');
    let latest = leftSidebarWidth;
    const onMove = (ev: MouseEvent) => {
      latest = Math.max(190, Math.min(520, Math.round(ev.clientX)));
      setLeftSidebarWidth(latest);
    };
    const onUp = () => {
      setResizingSide(null);
      localStorage.setItem('tako_left_sidebar_width', String(latest));
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  }, [leftSidebarWidth]);

  const startResizeRight = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    setResizingSide('right');
    const startX = e.clientX;
    let latest = renderedInspectorWidth;
    const onMove = (ev: MouseEvent) => {
      latest = Math.max(220, Math.min(maxInspectorWidth, Math.round(renderedInspectorWidth + startX - ev.clientX)));
      setRightSidebarWidth(latest);
    };
    const onUp = () => {
      setResizingSide(null);
      localStorage.setItem('tako_right_sidebar_width', String(latest));
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  }, [renderedInspectorWidth, maxInspectorWidth]);

  useEffect(() => {
    if (effectiveWorktreePath) {
      localStorage.setItem(windowSelectionKey('tako_active_worktree_path'), effectiveWorktreePath);
    } else {
      localStorage.removeItem(windowSelectionKey('tako_active_worktree_path'));
    }
    if (effectiveWorktreeBranch) {
      localStorage.setItem(windowSelectionKey('tako_active_worktree_branch'), effectiveWorktreeBranch);
    } else {
      localStorage.removeItem(windowSelectionKey('tako_active_worktree_branch'));
    }
  }, [effectiveWorktreePath, effectiveWorktreeBranch]);

  // If the currently selected project was deleted (or no longer exists), clear selection back to the empty state.
  // Never auto-select another project when nothing is selected.
  useEffect(() => {
    if (!projectsQ.isSuccess) return;
    const items = projectsQ.data?.items ?? [];
    if (activeProjectId && !items.some((p) => p.id === activeProjectId)) {
      setActiveProjectId(undefined);
      setActiveWorktreePath(undefined);
      setActiveWorktreeBranch(undefined);
      localStorage.removeItem(windowSelectionKey('tako_active_project'));
      localStorage.removeItem(windowSelectionKey('tako_active_worktree_path'));
      localStorage.removeItem(windowSelectionKey('tako_active_worktree_branch'));
    } else if (!activeProjectId && (activeWorktreePath || activeWorktreeBranch)) {
      setActiveWorktreePath(undefined);
      setActiveWorktreeBranch(undefined);
      localStorage.removeItem(windowSelectionKey('tako_active_worktree_path'));
      localStorage.removeItem(windowSelectionKey('tako_active_worktree_branch'));
    }
  }, [projectsQ.isSuccess, projectsQ.data, activeProjectId, activeWorktreePath, activeWorktreeBranch]);

  // Restore running daemon terminals on initial load, and live-sync newly created / closed
  // terminals across devices (Desktop <-> Mobile) whenever terminalsQ updates via WebSocket.
  useEffect(() => {
    const items = terminalsQ.data?.items;
    if (!items || !isAuthed || workspaceLayoutsHostId !== (activeP2PHostId ?? null)) return;

    if (!didInitialRestoreRef.current) {
      didInitialRestoreRef.current = true;
      for (const t of items) {
        knownTerminalIdsRef.current.add(t.id);
      }
      if (!loadSettings().restoreRunningTerminalsOnLoad) return;
      const running = items.filter((t) => t.status === 'running' && !t.workload_id && ownsWorkspaceTab(activeP2PHostId || 'local', t.id));
      const restoredTabs = [...running, ...openEditorTabs.map((tab) => ({ id: tab.id, cwd: tab.workspaceCwd || tab.cwd }))];
      setWorkspaceLayouts(restoreTerminalLayouts(restoredTabs, loadTerminalLayouts(workspaceLayoutsHostId)));
      if (running.length > 0) {
        setOpenTabs(running);
        const curKey = normalizePathKey(activeWorktreePath || activeProject?.display_path);
        if (!activeProjectId && !curKey) {
          const first = running[0];
          if (first.project_id) setActiveProjectId(first.project_id);
          if (first.cwd) setActiveWorktreePath(first.cwd);
        }
      }
      return;
    }

    const liveIdSet = new Set(items.map((t) => t.id));
    const newlyCreatedRunning = items.filter(
      (t) => t.status === 'running' && !t.workload_id && !knownTerminalIdsRef.current.has(t.id) && ownsWorkspaceTab(activeP2PHostId || 'local', t.id),
    );
    const previouslyKnown = new Set(knownTerminalIdsRef.current);
    for (const t of items) {
      knownTerminalIdsRef.current.add(t.id);
    }

    const currentTabs = openTabsRef.current;
    const removedIds = new Set<string>();
    const kept = currentTabs.filter((t) => {
      if (previouslyKnown.has(t.id) && !liveIdSet.has(t.id)) {
        removedIds.add(t.id);
        return false;
      }
      return true;
    });
    const existingIds = new Set(kept.map((t) => t.id));
    const toAdd = newlyCreatedRunning.filter((t) => !existingIds.has(t.id));
    if (removedIds.size === 0 && toAdd.length === 0) {
      return;
    }

    const nextTabs = [...kept, ...toAdd];
    setOpenTabs(nextTabs);

    // Update workspaceLayouts for any workspace that gained a first tab or lost its active/split tab.
    setWorkspaceLayouts((prevLayouts) => {
      let changed = false;
      const nextLayouts = { ...prevLayouts };

      // 1. Clean up removed terminal IDs from split panes & activeTabId
      if (removedIds.size > 0) {
        for (const [k, lay] of Object.entries(nextLayouts)) {
          const hadActive = lay.activeTabId ? removedIds.has(lay.activeTabId) : false;
          const filteredSplits = lay.splitPaneIds.filter((pid) => !removedIds.has(pid));
          if (hadActive || filteredSplits.length !== lay.splitPaneIds.length) {
            changed = true;
            const remainingInWs = nextTabs.filter(
              (t) => (normalizePathKey(t.cwd) || '__global__') === k,
            );
            const nextActive = hadActive
              ? (filteredSplits[0] ?? remainingInWs[remainingInWs.length - 1]?.id ?? null)
              : lay.activeTabId;
            const nextSplits =
              filteredSplits.length > 0
                ? filteredSplits
                : nextActive
                  ? [nextActive]
                  : [];
            nextLayouts[k] = {
              ...lay,
              activeTabId: nextActive,
              splitPaneIds: nextSplits,
            };
          }
        }
      }

      // 2. For newly created terminals, auto-activate only if that workspace has no active tab yet
      for (const added of toAdd) {
        const k = normalizePathKey(added.cwd) || '__global__';
        const lay = nextLayouts[k];
        if (!lay || !lay.activeTabId) {
          changed = true;
          nextLayouts[k] = {
            activeTabId: added.id,
            splitPaneIds: [added.id],
            splitDir: lay?.splitDir ?? 'vertical',
          };
        }
      }

      return changed ? nextLayouts : prevLayouts;
    });
  }, [terminalsQ.data, activeWorktreePath, activeProject, isAuthed, activeP2PHostId, workspaceLayoutsHostId]);

  useEffect(() => {
    // Device-local selection must not be overwritten by Desktop or another PC.
    // Wait for the correct host's terminal list before persisting its layout.
    if (!isAuthed || !didInitialRestoreRef.current || workspaceLayoutsHostId !== (activeP2PHostId ?? null)) return;
    saveTerminalLayouts(workspaceLayoutsHostId, workspaceLayouts);
  }, [workspaceLayouts, workspaceLayoutsHostId, activeP2PHostId, isAuthed]);

  const codexAccounts = accountsQ.data?.items.filter((a) => a.provider === 'codex') ?? [];
  const agyAccounts = accountsQ.data?.items.filter((a) => a.provider === 'antigravity') ?? [];
  const activeAgyAccount = agyAccounts.find((a) => a.is_global_default) ?? agyAccounts[0];

  // Workspace-scoped Workspace-scoped tabs: only tabs belonging to the currently active worktree are shown in the tab strip!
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
    const scoped = effectiveWorktreePath
      ? merged.filter((t) => pathsMatch(t.cwd, effectiveWorktreePath))
      : activeProjectId
        ? merged.filter((t) => t.project_id === activeProjectId)
        : merged;
    // Keep pinned tabs grouped on the left while preserving relative order
    return [...scoped].sort((a, b) => {
      const ap = tabMeta[a.id]?.pinned ? 1 : 0;
      const bp = tabMeta[b.id]?.pinned ? 1 : 0;
      return bp - ap;
    });
  }, [openTabs, liveTerminalMap, effectiveWorktreePath, activeProjectId, tabMeta]);

  const shellAssignments = React.useRef(new Map<string, ShellTabAssignments>());
  const shellScope = `${activeP2PHostId || 'local'}:${workspaceKey}`;
  let assignments = shellAssignments.current.get(shellScope);
  if (!assignments) { assignments = new Map(); shellAssignments.current.set(shellScope, assignments); }
  const shellLabels = shellTabLabels(workspaceTabs, accountsQ.data?.items ?? [], assignments);

  const workspaceEditorTabs = useMemo(() => {
    if (!effectiveWorktreePath) return openEditorTabs;
    return openEditorTabs.filter((t) => pathsMatch(t.workspaceCwd || t.cwd, effectiveWorktreePath));
  }, [openEditorTabs, effectiveWorktreePath]);

  const totalWorkspaceTabCount = workspaceTabs.length + workspaceEditorTabs.length;

  const defaultLastTabId =
    workspaceTabs[workspaceTabs.length - 1]?.id ??
    workspaceEditorTabs[workspaceEditorTabs.length - 1]?.id ??
    null;

  const currentLayout: WorkspaceLayoutState = workspaceLayouts[workspaceKey] ?? {
    activeTabId: defaultLastTabId,
    splitPaneIds: defaultLastTabId ? [defaultLastTabId] : [],
    splitDir: 'vertical',
  };

  const wsTabIdSet = useMemo(() => {
    const s = new Set(workspaceTabs.map((t) => t.id));
    for (const et of workspaceEditorTabs) s.add(et.id);
    return s;
  }, [workspaceTabs, workspaceEditorTabs]);
  const validSplitPanes = currentLayout.splitPaneIds.filter((id) => wsTabIdSet.has(id));
  const activeTabId =
    currentLayout.activeTabId && wsTabIdSet.has(currentLayout.activeTabId)
      ? currentLayout.activeTabId
      : defaultLastTabId;
  const visiblePanes =
    validSplitPanes.length > 0 ? validSplitPanes : activeTabId ? [activeTabId] : [];
  const paneTree = bindPaneTabs(reconcilePaneTree(currentLayout.paneTree, visiblePanes, currentLayout.activeTabId, currentLayout.splitDir), [...wsTabIdSet]);
  const paneLayout = paneGeometry(paneTree);
  const paneGroups = paneLeaves(paneTree);
  const paneDropRef = React.useRef<{ target: string; zone: 'left'|'right'|'up'|'down' } | null>(null);
  const paneDropOverlayRef = React.useRef<HTMLDivElement | null>(null);
  useEffect(() => () => { paneDropOverlayRef.current?.remove(); paneDropOverlayRef.current = null; }, []);
  const focusedGroup = paneGroups.find((group) => group.tabId === activeTabId) || paneGroups[0];
  const paneStyle = (id: string, visible: boolean): React.CSSProperties => {
    const rect = paneLayout.rects[id];
    return { display: visible ? 'flex' : 'none', position: 'absolute', left: desktopLayout && rect ? `${rect.x}%` : 0, top: desktopLayout && rect ? `${rect.y}%` : 0, width: desktopLayout && rect ? `${rect.width}%` : '100%', height: desktopLayout && rect ? `${rect.height}%` : '100%', padding: desktopLayout && visiblePanes.length > 1 ? '3px' : 0 };
  };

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
          [key]: (() => { const next = updater(existing); return { ...next, paneTree: reconcilePaneTree(next.paneTree || existing.paneTree, next.splitPaneIds, existing.activeTabId, next.splitDir) }; })(),
        };
      });
    },
    [],
  );

  useEffect(() => {
    const clearPreview = () => { paneDropRef.current = null; paneDropOverlayRef.current?.remove(); paneDropOverlayRef.current = null; };
    const onPointerDrag = (event: Event) => {
      const detail = (event as CustomEvent<{phase:string;id:string;x:number;y:number}>).detail;
      if (!detail || !desktopLayout || !wsTabIdSet.has(detail.id)) return;
      if (detail.phase === 'end') { clearPreview(); return; }
      if (detail.phase === 'drop') {
        const candidate = paneDropRef.current;
        if (candidate && paneTree) {
          const next = splitPaneTab(paneTree, detail.id, candidate.target, candidate.zone);
          if (next !== paneTree) updateWorkspaceLayout(workspaceKey, prev => ({...prev, activeTabId:detail.id, splitPaneIds:paneLeaves(next).map(leaf=>leaf.tabId), paneTree:next}));
        }
        clearPreview(); return;
      }
      const hit = document.elementFromPoint(detail.x,detail.y);
      const panel = hit?.closest<HTMLElement>('[data-pane-owner]');
      const target = panel?.dataset.paneOwner;
      if (!panel || !target || hit?.closest('.workspace-tab-strip')) { clearPreview(); return; }
      const rect = panel.getBoundingClientRect();
      // The unsplit pane's tab bar lives in the window header, outside the pane.
      // Include it in the visual split bounds, as Orca does for its group panel.
      const sharedTabBar = visiblePanes.length === 1 ? document.querySelector<HTMLElement>('.workspace-tab-bar') : null;
      const previewTop = sharedTabBar ? Math.min(rect.top, sharedTabBar.getBoundingClientRect().top) : rect.top;
      const previewHeight = rect.bottom - previewTop;
      const strip = panel.querySelector<HTMLElement>('.pane-group-tabbar');
      const bodyTop = strip ? strip.getBoundingClientRect().bottom : rect.top;
      const sourceGroup = paneGroups.find(group => group.tabId === detail.id || group.tabs?.includes(detail.id));
      if (detail.y < bodyTop + (sourceGroup?.tabId === target ? 18 : 0)) { clearPreview(); return; }
      const x=(detail.x-rect.left)/rect.width, y=(detail.y-bodyTop)/Math.max(1,rect.bottom-bodyTop);
      const zone: 'left'|'right'|'up'|'down'|null = x<.2?'left':x>.8?'right':y<.2?'up':y>.8?'down':null;
      const candidate = zone ? {target,zone} : null;
      if (!candidate) { clearPreview(); return; }
      if (paneDropRef.current?.target === target && paneDropRef.current.zone === zone) return;
      paneDropRef.current = candidate;
      let overlay = paneDropOverlayRef.current;
      if (!overlay) {
        overlay = document.createElement('div'); overlay.className = 'pane-drop-preview'; overlay.setAttribute('aria-hidden','true');
        const label = document.createElement('span'); label.textContent = 'New split'; overlay.appendChild(label);
        document.body.appendChild(overlay); paneDropOverlayRef.current = overlay;
      }
      const horizontal = zone === 'left' || zone === 'right';
      Object.assign(overlay.style, {position:'fixed', left:`${rect.left + (zone === 'right' ? rect.width / 2 : 0)}px`, top:`${previewTop + (zone === 'down' ? previewHeight / 2 : 0)}px`, width:`${horizontal ? rect.width / 2 : rect.width}px`, height:`${horizontal ? previewHeight : previewHeight / 2}px`});
    };
    window.addEventListener('tako:tab-pointer-drag',onPointerDrag);
    return () => window.removeEventListener('tako:tab-pointer-drag',onPointerDrag);
  }, [desktopLayout, paneTree, paneGroups, workspaceKey, updateWorkspaceLayout, wsTabIdSet]);

  const focusOrSplitTab = useCallback(
    (tabId: string, splitRight?: boolean) => {
      updateWorkspaceLayout(workspaceKey, (prev) => {
        if (splitRight) {
          const base = prev.splitPaneIds.length > 0 ? prev.splitPaneIds : prev.activeTabId ? [prev.activeTabId] : [];
          const nextPanes = base.includes(tabId) ? base : [...base, tabId].slice(-32);
          return {
            ...prev,
            activeTabId: tabId,
            splitPaneIds: nextPanes,
            splitDir: 'vertical',
          };
        }
        return {
          ...prev,
          activeTabId: tabId,
          splitPaneIds: prev.splitPaneIds.includes(tabId) ? prev.splitPaneIds : [tabId],
        };
      });
    },
    [workspaceKey, updateWorkspaceLayout],
  );

  const [remoteTarget, setRemoteTarget] = useState<{terminalId?:string;sessionId?:string;projectId?:string;cwd?:string;fromNotification?:boolean}|null>(null);
  useEffect(() => {
    const holder = window as Window & { takoHandleBack?: () => boolean };
    holder.takoHandleBack = () => {
      if (tabSheet) { setTabSheet(null); return true; }
      if (mobileDrawerOpen) { setMobileDrawerOpen(false); return true; }
      if (mobileRightDrawerOpen) { setMobileRightDrawerOpen(false); return true; }
      if (settingsOpen) { setSettingsOpen(false); return true; }
      if (launcherState.get()) { launcherState.set(null); return true; }
      if (document.querySelector('[role="dialog"][aria-modal="true"]')) {
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        return true;
      }
      return false;
    };
    return () => { delete holder.takoHandleBack; };
  }, [tabSheet, mobileDrawerOpen, mobileRightDrawerOpen, settingsOpen, launcherState]);
  useEffect(() => {
    const open = (event: MessageEvent) => {
      if (window.parent===window || event.source!==window.parent || event.origin!==window.location.origin || event.data?.type!=='TAKO_OPEN_WORKSPACE' || event.data.hostId!==p2pSession.getState().host?.id) return;
      setRemoteTarget(event.data);
    };
    window.addEventListener('message',open);
    return()=>window.removeEventListener('message',open);
  },[]);
  useEffect(()=>{
    if(!remoteTarget || !isAuthed || !terminalsQ.isSuccess) return;
    const target=remoteTarget;
    const terminal=terminalsQ.data?.items.find(item=>target.terminalId?item.id===target.terminalId:item.resumed_session_id===target.sessionId);
    if(!terminal){
      if(target.sessionId)setResumeSessionId(target.sessionId);
      else if (target.fromNotification) void showAlert({ title: 'Session unavailable', description: 'This terminal is no longer available on the computer.' });
      setRemoteTarget(null);
      return;
    }
    if(terminal.project_id && activeProjectId!==terminal.project_id){setActiveProjectId(terminal.project_id);return;}
    if(terminal.cwd && !pathsMatch(terminal.cwd,effectiveWorktreePath)){setActiveWorktreePath(terminal.cwd);setActiveWorktreeBranch(undefined);return;}
    setOpenTabs(previous=>previous.some(item=>item.id===terminal.id)?previous:[...previous,terminal]);
    focusOrSplitTab(terminal.id);
    setRemoteTarget(null);
  },[remoteTarget,isAuthed,terminalsQ.isSuccess,terminalsQ.data,activeProjectId,effectiveWorktreePath,focusOrSplitTab]);

  const handleOpenFileTab = useCallback(
    (
      cwd: string,
      filePath: string,
      opts?: { line?: number; column?: number; preview?: boolean; splitRight?: boolean; workspaceCwd?: string },
    ) => {
      const owner = normalizePathKey(effectiveWorktreePath);
      const source = normalizePathKey(cwd);
      if (owner && source.startsWith(owner + '\\') && effectiveWorktreePath) {
        filePath = cwd.replace(/\\/g, '/').replace(/\/+$/, '').slice(effectiveWorktreePath.replace(/\\/g, '/').replace(/\/+$/, '').length + 1) + '/' + filePath;
        cwd = effectiveWorktreePath;
      }
      const id = resolveEditorTabId(openEditorTabsRef.current, cwd, 'edit', filePath);
      const wantPreview = opts?.preview !== false && opts?.line === undefined;
      setOpenEditorTabs((prev) => {
        const existingIdx = prev.findIndex((t) => t.id === id);
        if (existingIdx >= 0) {
          const next = [...prev];
          next[existingIdx] = {
            ...next[existingIdx],
            isPreview: wantPreview ? next[existingIdx].isPreview : false,
            revealLine: opts?.line ?? next[existingIdx].revealLine,
            revealColumn: opts?.line !== undefined ? opts?.column : next[existingIdx].revealColumn,
            revealNonce: opts?.line !== undefined ? Date.now() : next[existingIdx].revealNonce,
          };
          return next;
        }
        const newTab: WorkspaceEditorTab = {
          id,
          cwd,
          mode: 'edit',
          filePath,
          isPreview: wantPreview,
          revealLine: opts?.line,
          revealColumn: opts?.column,
          workspaceCwd: opts?.workspaceCwd || effectiveWorktreePath || cwd,
          revealNonce: opts?.line !== undefined ? Date.now() : undefined,
        };
        if (wantPreview) {
          const previewIdx = prev.findIndex(
            (t) => t.isPreview && pathsMatch(t.cwd, cwd) && !t.isDirty,
          );
          if (previewIdx >= 0) {
            const next = [...prev];
            next[previewIdx] = newTab;
            return next;
          }
        }
        return [...prev, newTab];
      });
      focusOrSplitTab(id, opts?.splitRight);
    },
    [focusOrSplitTab, effectiveWorktreePath],
  );

  const handleOpenDiffTab = useCallback(
    (
      cwd: string,
      target: WorkspaceDiffTarget,
      opts?: { preview?: boolean; splitRight?: boolean },
    ) => {
      const isCombined = !target.path;
      const diffSource: DiffSourceKind = target.scope ?? (target.committed
        ? 'committed'
        : target.staged
          ? 'staged'
          : target.untracked
            ? 'untracked'
            : isCombined
              ? 'all'
              : 'unstaged');
      const mode = isCombined ? 'combined-diff' : 'diff';
      const id = resolveEditorTabId(openEditorTabsRef.current, cwd, mode, target.path, diffSource, target.commit ? `commit:${target.commit}` : target.baseRef ? `base:${target.baseRef}` : undefined);
      const wantPreview = !isCombined && opts?.preview !== false;

      setOpenEditorTabs((prev) => {
        const existingIdx = prev.findIndex((t) => t.id === id);
        if (existingIdx >= 0) {
          const cur = prev[existingIdx];
          const needsPromote = !wantPreview && cur.isPreview;
          const needsOIDUpdate =
            (target.baseOID && target.baseOID !== cur.baseOID) ||
            (target.headOID && target.headOID !== cur.headOID);
          if (needsPromote || needsOIDUpdate) {
            const next = [...prev];
            next[existingIdx] = {
              ...cur,
              isPreview: needsPromote ? false : cur.isPreview,
              baseOID: target.baseOID ?? cur.baseOID,
              headOID: target.headOID ?? cur.headOID,
            };
            return next;
          }
          return prev;
        }
        const newTab: WorkspaceEditorTab = {
          id,
          cwd,
          mode,
          workspaceCwd: effectiveWorktreePath && normalizePathKey(cwd).startsWith(normalizePathKey(effectiveWorktreePath) + '/') ? effectiveWorktreePath : cwd,
          filePath: target.path,
          diffSource,
          originalPath: target.originalPath,
          baseRef: target.baseRef,
          commit: target.commit,
          baseOID: target.baseOID,
          headOID: target.headOID,
          isPreview: wantPreview,
        };
        if (wantPreview) {
          const previewIdx = prev.findIndex(
            (t) => t.isPreview && pathsMatch(t.cwd, cwd) && !t.isDirty,
          );
          if (previewIdx >= 0) {
            const next = [...prev];
            next[previewIdx] = newTab;
            return next;
          }
        }
        return [...prev, newTab];
      });
      focusOrSplitTab(id, opts?.splitRight);
    },
    [focusOrSplitTab, effectiveWorktreePath],
  );

  const handleOpenGitGraphTab = useCallback(
    (cwd: string) => {
      const id = resolveEditorTabId(openEditorTabsRef.current, cwd, 'git-graph', '');
      setOpenEditorTabs((prev) => {
        if (prev.some((t) => t.id === id)) return prev;
        return [
          ...prev,
          {
            id,
            cwd,
            workspaceCwd:
              effectiveWorktreePath && normalizePathKey(cwd).startsWith(normalizePathKey(effectiveWorktreePath) + '/')
                ? effectiveWorktreePath
                : cwd,
            mode: 'git-graph',
            filePath: '',
            isPreview: false,
          },
        ];
      });
      focusOrSplitTab(id, false);
    },
    [focusOrSplitTab, effectiveWorktreePath],
  );

  const handleCloseEditorTab = useCallback(
    (tabId: string) => {
      setBotsOpen(false);
      setOpenEditorTabs((prev) => prev.filter((t) => t.id !== tabId));
      updateWorkspaceLayout(workspaceKey, (prev) => {
        const nextSplit = prev.splitPaneIds.filter((id) => id !== tabId);
        const nextActive = prev.activeTabId === tabId ? (nextSplit[0] ?? null) : prev.activeTabId;
        return { ...prev, activeTabId: nextActive, splitPaneIds: nextSplit };
      });
    },
    [workspaceKey, updateWorkspaceLayout],
  );

  const handlePromoteEditorTab = useCallback((tabId: string) => {
    setOpenEditorTabs((prev) =>
      prev.map((t) => (t.id === tabId && t.isPreview ? { ...t, isPreview: false } : t)),
    );
  }, []);

  const applyWorkspacePathChanges = useCallback((cwd: string, changes: WorkspacePathChange[]) => {
    const matches = (tab: WorkspaceEditorTab, path: string) => tab.diffSource !== 'committed' && pathsMatch(tab.cwd, cwd) &&
      (tab.filePath === path || tab.filePath.startsWith(`${path}/`));
    for (const change of changes) {
      if (change.to) {
        const target = change.to;
        setOpenEditorTabs(tabs => tabs.map(tab => matches(tab, change.from)
          ? { ...tab, filePath: target + tab.filePath.slice(change.from.length) } : tab));
      }
    }
    const deleted = changes.filter(change => change.deleted);
    if (deleted.length) {
      const removed = new Set(openEditorTabsRef.current.filter(tab => deleted.some(change => matches(tab, change.from)) && !tab.isDirty).map(tab => tab.id));
      setOpenEditorTabs(tabs => tabs.filter(tab => !removed.has(tab.id) || tab.isDirty));
      setWorkspaceLayouts(layouts => Object.fromEntries(Object.entries(layouts).map(([key, layout]) => {
        const splitPaneIds = layout.splitPaneIds.filter(id => !removed.has(id));
        return [key, { ...layout, splitPaneIds, activeTabId: layout.activeTabId && removed.has(layout.activeTabId) ? splitPaneIds[0] ?? null : layout.activeTabId }];
      })));
    }
  }, []);

  useEffect(() => {
    const changed = (event: Event) => {
      const detail = (event as CustomEvent<{ cwd?: string; changes?: WorkspacePathChange[] }>).detail;
      if (detail?.cwd && detail.changes?.length) applyWorkspacePathChanges(detail.cwd, detail.changes);
    };
    window.addEventListener('tako:workspace-files-changed', changed);
    return () => window.removeEventListener('tako:workspace-files-changed', changed);
  }, [applyWorkspacePathChanges]);

  const handleWorkspaceFileOperation = useCallback(async (operation: Parameters<typeof api.workspaceFileOperation>[0]) => {
    let removes = operation.action === 'delete' ? operation.paths ?? [operation.path] : [];
    if (operation.action === 'undo' || operation.action === 'redo') {
      const history = await api.workspaceHistory(operation.cwd);
      removes = history[operation.action]?.removes ?? [];
    }
    const matches = (tab: WorkspaceEditorTab, path: string) => pathsMatch(tab.cwd, operation.cwd) &&
      (tab.filePath === path || tab.filePath.startsWith(`${path}/`));
    if (openEditorTabsRef.current.some(tab => tab.isDirty && removes.some(path => matches(tab, path)))) {
      throw new Error(t('explorer.unsavedDelete', 'Save or close files with unsaved changes before deleting this item.'));
    }
    const result = await api.workspaceFileOperation(operation);
    applyWorkspacePathChanges(operation.cwd, result.changes ?? []);
    return result;
  }, [t, applyWorkspacePathChanges]);

  const handleBeforeGitWorkingTreeChange = useCallback((cwd: string, paths: string[]) => {
    if (openEditorTabsRef.current.some(tab => {
      if (!tab.isDirty) return false;
      const absolute = normalizePathKey(tab.cwd + '/' + tab.filePath);
      return paths.length ? paths.some(path => { const target = normalizePathKey(cwd + '/' + path); return absolute === target || absolute.startsWith(target + '/'); }) : absolute.startsWith(normalizePathKey(cwd) + '/');
    })) {
      throw new Error(t('sc.unsavedChanges', 'Save or close files with unsaved editor changes before changing the working tree.'));
    }
  }, [t]);

  const handleEditorDirtyChange = useCallback((tabId: string, dirty: boolean) => {
    setOpenEditorTabs((prev) =>
      prev.map((t) => (t.id === tabId && Boolean(t.isDirty) !== dirty ? { ...t, isDirty: dirty } : t)),
    );
  }, []);

  const selectWorkspace = useCallback((projectId: string, wtPath: string, branch?: string) => {
    setBotsOpen(false);
    setRailView('workspaces');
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
      claimWorkspaceTab(activeP2PHostId || 'local', term.id);
      updateWorkspaceLayout(targetKey, (prev) => {
        let nextPanes = prev.splitPaneIds;
        if (inNewSplit && nextPanes.length < 32 && !nextPanes.includes(term.id)) {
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

  const getSleepingPlacement = useCallback((term: TerminalInfo) => {
    const layout = workspaceLayouts[normalizePathKey(term.cwd) || '__global__'];
    if (!layout) return undefined;
    const tree = bindPaneTabs(reconcilePaneTree(layout.paneTree, layout.splitPaneIds, layout.activeTabId, layout.splitDir), [...openTabs.filter(tab => pathsMatch(tab.cwd, term.cwd)).map(tab => tab.id), ...openEditorTabs.filter(tab => pathsMatch(tab.workspaceCwd || tab.cwd, term.cwd)).map(tab => tab.id)]);
    const leaves = paneLeaves(tree);
    const owner = leaves.find(leaf => leaf.tabId === term.id || leaf.tabs?.includes(term.id));
    if (!owner) return undefined;
    return { panePeers: (owner.tabs || []).filter(id => id !== term.id).slice(0, 32), wasSplit: leaves.length > 1, paneTree: tree || undefined };
  }, [workspaceLayouts, openTabs, openEditorTabs]);

  const openWorkspaceSurface = (mode: 'chat' | 'browser', options?: { cwd?: string; projectId?: string; prompt?: string; botId?: string }) => {
    const cwd = options?.cwd || effectiveWorktreePath || activeProject?.display_path;
    if (!cwd) { void showAlert({ title: 'Choose a workspace', description: 'Open a project before creating this tab.' }); return; }
    const id = `editor::${mode}::${crypto.randomUUID()}`;
    claimWorkspaceTab(activeP2PHostId || 'local', id);
    setOpenEditorTabs((prev) => [...prev, { id, cwd, workspaceCwd: cwd, mode, projectId: options?.projectId || activeProjectId, filePath: '', title: mode === 'chat' ? 'New chat' : 'New browser tab', isPreview: false, initialPrompt: options?.prompt, botId: options?.botId }]);
    const key = normalizePathKey(cwd) || workspaceKey;
    updateWorkspaceLayout(key, (prev) => {
      const tree = activatePaneTab(reconcilePaneTree(prev.paneTree, prev.splitPaneIds, prev.activeTabId, prev.splitDir), id, prev.activeTabId);
      return { ...prev, activeTabId: id, splitPaneIds: paneLeaves(tree).map((leaf) => leaf.tabId), paneTree: tree };
    });
  };
  const openRunTerminal = (id: string) => {
    const term = (terminalsQ.data?.items || []).find((entry) => entry.id === id);
    if (term) { setRailView('workspaces'); attachTab(term); }
    else void api.listTerminals().then(({ items }) => { const found = items.find((entry) => entry.id === id); if (found) { setRailView('workspaces'); attachTab(found); } else void showAlert({ title: 'Terminal unavailable', description: 'This run no longer has a live terminal. Its output is available in run history.' }); }).catch((e) => void showAlert({ title: 'Could not open terminal', description: String(e) }));
  };
  useEffect(() => subscribeWorkspaceWindows(activeP2PHostId || 'local', (transfer) => {
    setRailView('workspaces');
    const tab = transfer.terminal || transfer.editor!;
    if (transfer.terminal) attachTab(transfer.terminal);
    else {
      setActiveWorktreePath(tab.cwd);
      setActiveProjectId(projectsQ.data?.items.find((p) => pathsMatch(p.display_path, tab.cwd))?.id);
      setOpenEditorTabs((prev) => prev.some((item) => item.id === tab.id) ? prev : [...prev, transfer.editor!]);
      updateWorkspaceLayout(normalizePathKey(tab.cwd), (prev) => ({ ...prev, activeTabId: tab.id, splitPaneIds: [tab.id] }));
    }
  }, (id) => {
    if (!ownsWorkspaceTab(activeP2PHostId || 'local', id)) {
      setOpenTabs((prev) => prev.filter((tab) => tab.id !== id));
      setOpenEditorTabs((prev) => prev.filter((tab) => tab.id !== id));
    } else {
      const terminal = qc.getQueryData<{ items: TerminalInfo[] }>(['terminals'])?.items.find((item) => item.id === id && item.status === 'running');
      if (terminal && workspaceWindowId === 'main') {
        claimWorkspaceTab(activeP2PHostId || 'local', id);
        setOpenTabs((prev) => prev.some((item) => item.id === id) ? prev : [...prev, terminal]);
        updateWorkspaceLayout(normalizePathKey(terminal.cwd), (prev) => prev.activeTabId ? prev : { ...prev, activeTabId: id, splitPaneIds: [id] });
      } else { knownTerminalIdsRef.current.delete(id); void qc.invalidateQueries({ queryKey: ['terminals'] }); }
    }
  }), [activeP2PHostId, attachTab, projectsQ.data, updateWorkspaceLayout, qc]);

  useEffect(() => {
    activeTabIdRef.current = settingsOpen || railPage ? null : activeTabId;
    setViewedActivityTerminal(activeTabId);
    const acknowledgeViewed = () => {
      if (!activeTabId || settingsOpen || railPage || document.visibilityState !== 'visible' || !document.hasFocus()) return;
      notificationStore.markReadForTerminal(activeTabId);
      const active = qc.getQueryData<{ items: TerminalInfo[] }>(['terminals'])?.items.find((item) => item.id === activeTabId);
      if (active) acknowledgeTerminalActivity(active);
    };
    acknowledgeViewed();
    window.addEventListener('focus', acknowledgeViewed);
    document.addEventListener('visibilitychange', acknowledgeViewed);
    return () => {window.removeEventListener('focus', acknowledgeViewed); document.removeEventListener('visibilitychange', acknowledgeViewed);};
  }, [activeTabId, qc, settingsOpen, railPage, terminalsQ.data]);

  useEffect(() => {
    notificationStore.setJumpHandler((n) => {
      if (n.cwd) {
        clearWorktreeUnread(n.cwd);
      }
      const allProjects = projectsQ.data?.items ?? [];
      const resolveProjectId = (pid?: string | null, cwd?: string): string | undefined => {
        if (pid && allProjects.some((p) => p.id === pid)) return pid;
        if (!cwd) return undefined;
        const normCwd = normalizePathKey(cwd);
        return allProjects.find((p) => {
          const normP = normalizePathKey(p.display_path);
          return normP && (normCwd === normP || normCwd.startsWith(normP + '/'));
        })?.id;
      };
      const allTerms = terminalsQ.data?.items ?? [];
      const target =
        (n.terminalId &&
          (allTerms.find((t) => t.id === n.terminalId) ||
            openTabs.find((t) => t.id === n.terminalId))) ||
        null;
      if (target) {
        if (target.cwd) clearWorktreeUnread(target.cwd);
        const resolvedPid = resolveProjectId(target.project_id ?? n.projectId, target.cwd || n.cwd);
        if (resolvedPid && resolvedPid !== activeProjectId) {
          setActiveProjectId(resolvedPid);
        }
        attachTab(resolvedPid && !target.project_id ? { ...target, project_id: resolvedPid } : target);
        return;
      }
      const resolvedPid = resolveProjectId(n.projectId, n.cwd);
      if (resolvedPid && n.cwd) {
        selectWorkspace(resolvedPid, n.cwd);
      }
    });
    return () => notificationStore.setJumpHandler(null);
  }, [activeProjectId, attachTab, openTabs, projectsQ.data?.items, selectWorkspace, terminalsQ.data?.items]);

  const [wtMetaVersion, setWtMetaVersion] = useState(0);

  useEffect(() => {
    const onWtMetaUpdated = () => setWtMetaVersion((v) => v + 1);
    window.addEventListener(WORKTREE_META_UPDATED_EVENT, onWtMetaUpdated);
    return () => window.removeEventListener(WORKTREE_META_UPDATED_EVENT, onWtMetaUpdated);
  }, []);

  useEffect(() => {
    if (healthQ.isSuccess) {
      void hydrateSyncedPrefs();
    }
  }, [healthQ.isSuccess]);

  const effectiveWorkspaceCodexAccountId = useMemo(() => {
    void wtMetaVersion;
    const validIds = new Set(codexAccounts.map((a) => a.id));
    const wtAcc = getWorktreeCodexAccountId(effectiveWorktreePath);
    if (wtAcc && (validIds.size === 0 || validIds.has(wtAcc))) return wtAcc;
    const prjAcc = activeProject?.default_codex_account_id;
    if (prjAcc && (validIds.size === 0 || validIds.has(prjAcc))) return prjAcc;
    return undefined;
  }, [wtMetaVersion, effectiveWorktreePath, activeProject?.default_codex_account_id, codexAccounts]);

  const creatingTerminalRef = React.useRef(false);
  const [launchingAction, setLaunchingAction] = useState<'codex' | 'antigravity' | 'shell' | null>(null);

  const handleNewTerminal = useCallback(
    async (
      command?: string,
      accountId?: string,
      inNewSplit = false,
      cwdOverride?: string,
      projectOverride?: string,
      branchOverride?: string,
      shellOverride?: string,
      titleOverride?: string,
    ) => {
      if (creatingTerminalRef.current) return;
      creatingTerminalRef.current = true;
      const trimmedCmd = (command ?? '').trim().toLowerCase();
      setLaunchingAction(
        trimmedCmd.startsWith('agy')
          ? 'antigravity'
          : trimmedCmd.startsWith('codex')
            ? 'codex'
            : 'shell',
      );
      const targetProjectId = projectOverride ?? activeProjectId;
      const targetCwd = cwdOverride ?? effectiveWorktreePath;
      // Only send account_id when explicitly chosen by the user; otherwise let the Go backend
      // resolve worktree -> project -> global default authoritatively from SQLite.
      const validCodexIds = new Set(codexAccounts.map((a) => a.id));
      const effectiveAccountId =
        accountId && (validCodexIds.size === 0 || validCodexIds.has(accountId))
          ? accountId
          : undefined;
      if (targetProjectId && targetProjectId !== activeProjectId) {
        setActiveProjectId(targetProjectId);
      }
      if (targetCwd && !pathsMatch(targetCwd, effectiveWorktreePath)) {
        setActiveWorktreePath(targetCwd);
        if (branchOverride !== undefined) setActiveWorktreeBranch(branchOverride);
      }

      const inferredTitle =
        titleOverride ??
        (command
          ? command.trim().startsWith('agy')
            ? 'Antigravity'
            : command.trim().startsWith('codex')
              ? 'Codex'
              : command.trim().split(/\s+/)[0]
          : undefined);
      try {
        const term = await api.createTerminal({
          project_id: targetProjectId,
          account_id: effectiveAccountId,
          command,
          shell: shellOverride || undefined,
          cwd: targetCwd,
          title: inferredTitle,
        });
        attachTab(term, inNewSplit);
        setMobileDrawerOpen(false);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        void showAlert({
          title: t('app.createTerminalFailedTitle', 'Failed to open terminal'),
          description: msg,
        });
      } finally {
        creatingTerminalRef.current = false;
        setLaunchingAction(null);
      }
    },
    [activeProjectId, effectiveWorktreePath, attachTab, codexAccounts, t],
  );

  // 1-Click Quick Create Workspace (Tako Shift+Click / Instant Worktree + Codex)
  const handleQuickCreateWorkspace = useCallback(
    async (projectId: string) => {
      const [wtsRes, branchesRes] = await Promise.all([
        api.listWorktrees(projectId).catch(() => ({ items: [] })),
        api.listBranches(projectId).catch(() => ({ items: [], remote_items: [] })),
      ]);
      const remoteLeaves = (branchesRes.remote_items ?? []).map((r) => {
        const idx = r.indexOf('/');
        return idx >= 0 ? r.slice(idx + 1) : r;
      });
      const branch = suggestWorkspaceName(wtsRes.items, [...branchesRes.items, ...remoteLeaves]);
      const wt = await api.createWorktree(projectId, { branch });
      qc.invalidateQueries({ queryKey: ['worktrees', projectId] });
      qc.invalidateQueries({ queryKey: ['branches', projectId] });
      selectWorkspace(projectId, wt.path, wt.branch);
      const normalizedSetup = normalizeProjectSetupScript(loadProjectSetupScript(projectId));
      if (normalizedSetup) {
        await handleNewTerminal(
          normalizedSetup,
          undefined,
          false,
          wt.path,
          projectId,
          wt.branch,
        );
      }
      await handleNewTerminal(
        buildAgentLaunchCommand('codex'),
        undefined,
        false,
        wt.path,
        projectId,
        wt.branch,
        undefined,
        'codex',
      );
    },
    [qc, selectWorkspace, handleNewTerminal],
  );

  const handleWorkspaceCreated = useCallback(
    async ({ projectId, worktree, launchMode, accountId, setupScript }: WorkspaceCreatedAction) => {
      selectWorkspace(projectId, worktree.path, worktree.branch);
      if (setupScript && setupScript.trim()) {
        await handleNewTerminal(
          setupScript.trim(),
          accountId,
          false,
          worktree.path,
          projectId,
          worktree.branch,
        );
      }
      if (launchMode === 'codex') {
        await handleNewTerminal(
          buildAgentLaunchCommand('codex'),
          accountId,
          false,
          worktree.path,
          projectId,
          worktree.branch,
          undefined,
          'codex',
        );
      } else if (launchMode === 'antigravity') {
        await handleNewTerminal(
          buildAgentLaunchCommand('antigravity'),
          accountId,
          false,
          worktree.path,
          projectId,
          worktree.branch,
          undefined,
          'agy',
        );
      } else if (launchMode === 'shell') {
        await handleNewTerminal(undefined, accountId, false, worktree.path, projectId, worktree.branch);
      }
    },
    [selectWorkspace, handleNewTerminal],
  );

  const handleSplit = useCallback(
    async (dir: 'vertical' | 'horizontal', sourceId?: string) => {
      updateWorkspaceLayout(workspaceKey, (prev) => ({ ...prev, splitDir: dir, activeTabId: sourceId || prev.activeTabId }));
      if (visiblePanes.length >= 32) { void showAlert({ title: 'Pane limit', description: 'Close a pane before opening more than 32 panes in one workspace.' }); return; }
      await handleNewTerminal(undefined, undefined, true);
    },
    [workspaceKey, visiblePanes.length, updateWorkspaceLayout, handleNewTerminal],
  );

  const handleSelectTab = useCallback(
    (tabId: string) => {
      updateWorkspaceLayout(workspaceKey, (prev) => {
        const tree = bindPaneTabs(reconcilePaneTree(prev.paneTree, prev.splitPaneIds.filter((id) => wsTabIdSet.has(id)), prev.activeTabId, prev.splitDir), [...wsTabIdSet]);
        const next = activatePaneTab(tree, tabId, prev.activeTabId);
        return { ...prev, activeTabId: tabId, splitPaneIds: paneLeaves(next).map((leaf) => leaf.tabId), paneTree: next };
      });
    },
    [workspaceKey, wsTabIdSet, updateWorkspaceLayout],
  );

  const handleAddProject = async (pathStr: string) => {
    const p = pathStr.trim();
    if (!p) return;
    try {
      const prj = await api.createProject(p);
      registerAddedProjects(qc, [prj]);
      selectWorkspace(prj.id, prj.display_path, prj.git_branch);
      qc.invalidateQueries({ queryKey: ['projects'] });
    } catch (err) {
      void showAlert({
        title: t('app.addProjectFailedTitle', 'Failed to add project'),
        description: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const [renamingTabId, setRenamingTabId] = useState<string | null>(null);
  const handleRenameTab = (tab: TerminalInfo) => { setRenamingTabId(tab.id); };
  const commitTabTitle = async (tab: TerminalInfo, next: string) => {
    setRenamingTabId(null);
    if (!next || next === tab.title) return;
    try {
      const updated = await api.renameTerminal(tab.id, next);
      setOpenTabs((prev) => prev.map((item) => item.id === tab.id ? { ...item, title: updated.title } : item));
      qc.setQueryData<{ items: TerminalInfo[] }>(['terminals'], (prev) => prev ? { ...prev, items: prev.items.map((item) => item.id === tab.id ? { ...item, title: updated.title } : item) } : prev);
    } catch (err) {
      void showAlert({ title: t('app.renameTabTitle', 'Rename Terminal Tab'), description: err instanceof Error ? err.message : String(err) });
    }
  };

  const handleNativeFolderPick = async () => {
    if (window.takoDesktop?.PickFolder) {
      const picked = await window.takoDesktop.PickFolder();
      if (picked) {
        await handleAddProject(picked);
      }
      return;
    }
    setProjectPickerOpen(true);
  };

  const handleOpenExternal = useCallback(async () => {
    try {
      await api.openExternalTerminal(
        effectiveWorktreePath || activeProject?.display_path,
      );
    } catch (err) {
      void showAlert({
        title: t('app.openExternalFailedTitle', 'Failed to open external terminal'),
        description: err instanceof Error ? err.message : String(err),
      });
    }
  }, [effectiveWorktreePath, activeProject, effectiveWorkspaceCodexAccountId, t]);

  const handleStopDaemon = useCallback(async () => {
    const ok = await showConfirm({
      title: t('app.stopDaemonPortableTitle', 'Stop Tako Daemon?'),
      description: t(
        'app.stopDaemonDesc',
        'Stopping the Go Daemon will terminate ALL background terminal processes. Are you sure you want to stop it?',
      ),
      confirmLabel: t('app.stopDaemonBtn', 'Stop Daemon'),
      danger: true,
    });
    if (!ok) return;
    try {
      await api.stopDaemon();
      qc.invalidateQueries({ queryKey: ['health'] });
    } catch (err) {
      void showAlert({
        title: t('app.stopDaemonPortableTitle', 'Stop Tako Daemon?'),
        description: err instanceof Error ? err.message : String(err),
      });
    }
  }, [qc, t]);

  const detachTabFromUI = useCallback(
    (id: string) => {
      setOpenTabs((prevTabs) => {
        const closingTab = prevTabs.find((t) => t.id === id);
        // A host sleep can close terminals owned by another window. There is
        // no local pane to detach for those terminals.
        if (!closingTab) return prevTabs;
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
    async (id: string, requireSuccess = false): Promise<boolean> => {
      setClosePromptTab(null);
      try {
        await api.killTerminal(id);
      } catch {
        if (requireSuccess) return false;
        // Proceed with UI detach even if process already exited
      }
      detachTabFromUI(id);
      qc.invalidateQueries({ queryKey: ['terminals'] });
      return true;
    },
    [detachTabFromUI, qc],
  );

  const [pinnedClosePromptTab, setPinnedClosePromptTab] = useState<TerminalInfo | null>(null);
  const [dontAskPinnedCloseAgain, setDontAskPinnedCloseAgain] = useState(false);

  const requestCloseTab = useCallback(
    (tab: TerminalInfo, opts?: { forcePinned?: boolean }) => {
      const cfg = loadSettings();
      const isPinned = Boolean(tabMeta[tab.id]?.pinned);
      if (!opts?.forcePinned && isPinned && cfg.confirmClosePinnedTab) {
        setDontAskPinnedCloseAgain(false);
        setPinnedClosePromptTab(tab);
        return;
      }
      const command = (tab.command ?? '').toLowerCase();
      const title = tab.title.toLowerCase();
      const isAgentTab =
        command.includes('codex') ||
        title.includes('codex') ||
        command.includes('agy') ||
        title.includes('agy') ||
        command.includes('antigravity') ||
        title.includes('antigravity');
      const hasUnfinishedWork =
        isAgentTab || tab.activity_state === 'working' || tab.activity_state === 'permission';
      if (tab.status === 'running' && hasUnfinishedWork && cfg.confirmOnCloseRunningTab) {
        setDontAskCloseAgain(false);
        setClosePromptTab(tab);
        return;
      }
      void killAndCloseTab(tab.id);
    },
    [killAndCloseTab, tabMeta],
  );

  const requestCloseOtherTabs = useCallback(
    async (keepTabId: string, side: 'others' | 'left' | 'right' = 'others') => {
      const orderedIds = [...document.querySelectorAll<HTMLElement>('[role="tablist"] [data-tab-id]')].filter((el) => el.checkVisibility()).map((el) => el.dataset.tabId!);
      const anchor = orderedIds.indexOf(keepTabId);
      const initialTargets = workspaceTabs.filter(
        (other) => other.id !== keepTabId && !tabMeta[other.id]?.pinned && (side === 'others' || (side === 'left' ? orderedIds.indexOf(other.id) < anchor : orderedIds.indexOf(other.id) > anchor)),
      );
      if (initialTargets.length === 0) return;
      const targetIds = new Set(initialTargets.map((t) => t.id));
      // Let the tab context menu / mobile sheet unmount before opening the
      // global dialog. Otherwise the overlay can race the menu's dismissal.
      await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
      const ok = await showConfirm({
        title: t('app.closeOtherTabsConfirmTitle', 'Close other tabs?'),
        description: t(
          'app.closeOtherTabsConfirmDesc',
          'The selected tabs will be closed. Pinned tabs will stay open.',
        ),
        confirmLabel: t('app.closeOtherTabsConfirmBtn', 'Close tabs'),
        danger: true,
      });
      if (!ok) return;
      for (const id of targetIds) {
        if (tabMeta[id]?.pinned) continue;
        await killAndCloseTab(id);
      }
    },
    [workspaceTabs, tabMeta, killAndCloseTab, t],
  );

  const moveTabToWindow = async (id: string, target?: string) => {
    const terminal = openTabs.find((tab) => tab.id === id), editor = openEditorTabs.find((tab) => tab.id === id);
    setTabCtxMenu(null); setEditorCtxMenu(null);
    if (!terminal && !editor) return;
    try {
      await transferWorkspaceTab({ terminal, editor }, activeP2PHostId || 'local', target);
      if (terminal) detachTabFromUI(id); else handleCloseEditorTab(id);
    } catch (error) { void showAlert({ title: 'Could not move tab', description: error instanceof Error ? error.message : String(error) }); }
  };
  const moveToPane = (id: string, target: string) => {
    if (!paneTree) return;
    const tree = movePaneTab(paneTree, id, target);
    updateWorkspaceLayout(workspaceKey, (prev) => ({ ...prev, activeTabId: id, splitPaneIds: paneLeaves(tree).map((leaf) => leaf.tabId), paneTree: tree }));
    setTabCtxMenu(null); setEditorCtxMenu(null);
  };
  const closePaneGroup = async (id: string) => {
    const group = paneGroups.find((leaf) => leaf.tabId === id), ids = group?.tabs || [id];
    if (openEditorTabs.some((tab) => ids.includes(tab.id) && tab.isDirty)) { void showAlert({ title: 'Save changes first', description: 'Save the modified files in this pane before closing the group.' }); return; }
    const terms = workspaceTabs.filter((tab) => ids.includes(tab.id));
    if ((terms.some((tab) => tab.status === 'running') || ids.some((tabId) => tabMeta[tabId]?.pinned)) && !await showConfirm({ title: 'Close split pane?', description: `Close all ${ids.length} tabs in this pane and stop its running terminals?`, confirmLabel: 'Close pane', danger: true })) return;
    try {
      for (const term of terms) { if (term.status === 'running') await api.killTerminal(term.id); detachTabFromUI(term.id); }
      for (const tab of openEditorTabs.filter((entry) => ids.includes(entry.id))) handleCloseEditorTab(tab.id);
      void qc.invalidateQueries({ queryKey: ['terminals'] });
    } catch (error) { void showAlert({ title: 'Could not close pane', description: String(error) }); }
  };
  const paneStrip = (id: string) => {
    if (!desktopLayout || visiblePanes.length <= 1) return null;
    const group = paneGroups.find((leaf) => leaf.tabId === id);
    return <PaneGroupStrip workspace={`${activeP2PHostId || 'local'}:${workspaceKey}:${group?.groupId || id}`} tabIds={group?.tabs || [id]} activeId={id} focused={id === activeTabId} terminals={workspaceTabs} editors={workspaceEditorTabs} shellLabels={shellLabels} accounts={accountsQ.data?.items ?? []} projectId={activeProjectId}
      onSelect={handleSelectTab} onClose={(tabId) => { const tab = workspaceTabs.find((item) => item.id === tabId); if (tab) requestCloseTab(tab); else handleCloseEditorTab(tabId); }}
      onNew={(button) => { updateWorkspaceLayout(workspaceKey, (prev) => ({ ...prev, activeTabId: id })); const rect = button.getBoundingClientRect(); launcherState.set({ top: rect.bottom + 5, left: Math.max(8, Math.min(rect.left, innerWidth - 260)) }); }}
      onContext={(tabId, event) => { const tab = workspaceTabs.find((item) => item.id === tabId); if (tab) setTabCtxMenu({ tab, x: Math.max(8, Math.min(event.clientX, innerWidth - 270)), y: Math.max(8, Math.min(event.clientY, innerHeight - 480)) }); else setEditorCtxMenu({ id: tabId, x: Math.max(8, Math.min(event.clientX, innerWidth - 250)), y: Math.max(8, Math.min(event.clientY, innerHeight - 200)) }); }}
      renamingId={renamingTabId} onRename={(tabId) => { const tab = workspaceTabs.find((item) => item.id === tabId); if (tab) handleRenameTab(tab); else setRenamingTabId(tabId); }}
      onCommit={(tabId, title) => { const tab = workspaceTabs.find((item) => item.id === tabId); if (tab) void commitTabTitle(tab, title); else { setRenamingTabId(null); if (title) setOpenEditorTabs((prev) => prev.map((item) => item.id === tabId ? { ...item, title } : item)); } }} onCancel={() => setRenamingTabId(null)}
      onCloseGroup={() => { void closePaneGroup(id); }}
      onRun={(cmd, label) => { updateWorkspaceLayout(workspaceKey, (prev) => ({ ...prev, activeTabId: id })); void handleNewTerminal(cmd, undefined, false, undefined, undefined, undefined, undefined, label); }}
    />;
  };


  // Global keyboard shortcuts with strict pass-through
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key === 'Tab') {
        const ids = [...document.querySelectorAll<HTMLElement>('[role="tablist"] [data-tab-id]')].filter((el) => el.checkVisibility() && (visiblePanes.length <= 1 || el.closest('[data-pane-owner]')?.getAttribute('data-pane-owner') === activeTabId)).map((el) => el.dataset.tabId!);
        if (ids.length) {
          e.preventDefault();
          const i = ids.indexOf(activeTabId || '');
          handleSelectTab(ids[(i + (e.shiftKey ? -1 : 1) + ids.length) % ids.length]);
        }
        return;
      }
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'w') {
        e.preventDefault();
        const tab = workspaceTabs.find((entry) => entry.id === activeTabId);
        if (tab) requestCloseTab(tab);
        else if (activeTabId) handleCloseEditorTab(activeTabId);
        return;
      }
      if (e.ctrlKey && !e.shiftKey && !e.altKey && e.key === ',') {
        e.preventDefault();
        openSettings('general');
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && !e.altKey) {
        const k = e.key.toLowerCase();
        if (k === 'f') {
          e.preventDefault();
          setRightSidebarOpen(true);
          setFocusExplorerSearchNonce((n) => n + 1);
        } else if (k === 'p') {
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
          handleNewTerminal(
            buildAgentLaunchCommand('codex'),
            undefined,
            false,
            undefined,
            undefined,
            undefined,
            undefined,
            'codex',
          );
        } else if (k === 'h') {
          e.preventDefault();
          setRightSidebarOpen(value => !value);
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
        const id = [...document.querySelectorAll<HTMLElement>('[role="tablist"] [data-tab-id]')].filter((el) => el.checkVisibility())[idx]?.dataset.tabId;
        if (id) {
          e.preventDefault();
          handleSelectTab(id);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeProjectId, activeTabId, workspaceTabs, handleNewTerminal, handleSplit, requestCloseTab, handleSelectTab]);

  const healthErr = healthQ.error as { status?: number; code?: string } | null;
  const healthErrStatus = healthErr?.status;
  if (healthQ.isPending && !healthQ.data) {
    return (
      <div className="h-full w-full flex items-center justify-center bg-[#0a0a0a] select-none">
        <TakoLogo className="w-8 h-8 opacity-75 animate-pulse" />
      </div>
    );
  }
  if (healthErrStatus === 401) {
    return (
      <PairingScreen
        onPaired={async () => {
          await healthQ.refetch();
        }}
      />
    );
  }
  if (healthErrStatus === 403) {
    return (
      <div className="h-full flex items-center justify-center bg-[#0a0a0a] p-6 select-none">
        <div className="w-full max-w-sm rounded-2xl tako-dialog p-6 text-center space-y-3">
          <TakoLogo className="w-9 h-9 mx-auto" />
          <h1 className="text-base font-semibold text-[#f5f5f5]">
            {t('app.forbiddenHostTitle', 'Host Not Allowed')}
          </h1>
          <p className="text-xs leading-relaxed text-[#a3a3a3]">
            {t(
              'app.forbiddenHostDesc',
              'Enable LAN Wi-Fi Access in Tako Desktop → Remote on your computer, or connect via Tailscale.',
            )}
          </p>
        </div>
      </div>
    );
  }

  const openTabIdSet = new Set(openTabs.map((t) => t.id));
  const hasNativePicker = true;

  return (
    <div className="h-full flex flex-col bg-[#0a0a0a] text-[#f0f0f0]">
      {/* Unified Top Chrome Bar: Left Sidebar Header | Center Tab Strip + "+ | ▷ Command" | Right Inspector Toggle */}
      <header className="hidden md:flex h-9 shrink-0 items-center bg-[#171717] select-none">
        {/* Left Chrome Zone (matches Left Sidebar width & lifted #2a2a2a surface when open on Desktop) */}
        <div
          style={leftSidebarOpen ? ({ '--left-w': `${leftSidebarWidth + railWidth}px` } as React.CSSProperties) : undefined}
          className={`relative flex items-center justify-between pl-2.5 pr-1.5 h-full shrink-0 shadow-[inset_0_-1px_0_rgba(255,255,255,0.07)] ${
            leftSidebarOpen ? 'md:w-[var(--left-w)] md:bg-[#2a2a2a] md:border-r md:border-white/[0.07]' : ''
          }`}
        >
          <div className="flex items-center">
            <div className="flex items-center gap-1.5 mr-1.5">
              <TakoLogo className="w-4 h-4 shrink-0" />
              <span className="font-semibold tracking-tight text-[#f0f0f0] text-xs leading-6">Tako</span>
            </div>

            {/* Desktop Left Sidebar Collapse Toggle */}
            <TakoTooltip content={t('app.toggleLeftSidebar', 'Toggle Workspaces Sidebar (Ctrl+Shift+B)')}>
              <button
                onClick={() => setLeftSidebarOpen((v) => !v)}
                className="hidden md:inline-flex items-center justify-center px-2 py-1 rounded-[4px] text-[#acacac] hover:bg-[#353535] hover:text-[#f0f0f0] transition-colors cursor-pointer"
              >
                <SidebarToggleIcon side="left" size={16} />
              </button>
            </TakoTooltip>
          </div>

          {leftSidebarOpen && !railPage && (
            <div
              onMouseDown={startResizeLeft}
              onDoubleClick={() => setLeftSidebarWidth(280)}
              title={t('app.resizeHandleTooltip', 'Drag to resize (Double-click to reset)')}
              className={`hidden md:block absolute top-0 -right-1 w-2 h-full cursor-col-resize z-30 transition-colors ${
                resizingSide === 'left' ? 'bg-white/25' : 'hover:bg-white/15'
              }`}
            />
          )}
        </div>

        {/* Desktop tab strip and controls. */}
        <div style={railPage || visiblePanes.length > 1 ? { visibility: 'hidden' } : undefined} className="workspace-tab-bar flex-1 min-w-0 h-full flex items-stretch justify-between overflow-hidden">
          <WorkspaceTabStrip workspace={`${workspaceLayoutsHostId || 'local'}:${workspaceKey}`} activeId={activeTabId} onActivate={handleSelectTab} label={t('app.workspaceTabs', 'Workspace tabs')}>
            {/* Workspace-Scoped Terminal Tabs */}
            {workspaceTabs.map((tab) => {
              const inSplit = visiblePanes.includes(tab.id);
              const isFocused = tab.id === activeTabId;
              const cmdLower = `${tab.shell || ''} ${tab.command || ''}`.trim().toLowerCase();
              const titleLower = tab.title.toLowerCase();
              const provider = resolveTerminalProvider(tab, accountsQ.data?.items);
              const isCodex = provider === 'codex';
              const isAgy = provider === 'antigravity';
              const isPowerShell =
                !isCodex &&
                !isAgy &&
                (cmdLower.includes('powershell') ||
                  cmdLower.includes('pwsh') ||
                  titleLower.includes('powershell') ||
                  titleLower.includes('pwsh'));
              const isCmd =
                !isCodex &&
                !isAgy &&
                !isPowerShell &&
                (cmdLower.includes('cmd.exe') || cmdLower === 'cmd' || titleLower.includes('cmd'));
              const isGitBash =
                !isCodex &&
                !isAgy &&
                !isPowerShell &&
                !isCmd &&
                (cmdLower.includes('bash') || titleLower.includes('bash'));
              const tMeta = tabMeta[tab.id];
              const tabColor = tMeta?.color;
              const isPinned = Boolean(tMeta?.pinned);
              return (
                <div
                  key={tab.id}
                  role="tab"
                  aria-selected={isFocused}
                  tabIndex={0}
                  data-workspace-tab="terminal"
                  data-tab-id={tab.id}
                  data-pinned={isPinned || undefined}
                  onKeyDown={(e) => {
                    if (e.target !== e.currentTarget) return;
                    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); handleSelectTab(tab.id); }
                  }}
                  onAuxClick={(e) => { if (e.button === 1) { e.preventDefault(); requestCloseTab(tab); } }}
                  onClick={() => {
                    if (tabLongPressTriggeredRef.current) {
                      tabLongPressTriggeredRef.current = false;
                      return;
                    }
                    handleSelectTab(tab.id);
                  }}
                  onDoubleClick={() => handleRenameTab(tab)}
                  onTouchStart={() => {
                    tabLongPressTriggeredRef.current = false;
                    if (tabLongPressRef.current) window.clearTimeout(tabLongPressRef.current);
                    tabLongPressRef.current = window.setTimeout(() => {
                      tabLongPressTriggeredRef.current = true;
                      tabLongPressRef.current = null;
                      navigator.vibrate?.(15);
                      setTabSheet(tab);
                    }, 450);
                  }}
                  onTouchMove={() => {
                    if (tabLongPressRef.current) {
                      window.clearTimeout(tabLongPressRef.current);
                      tabLongPressRef.current = null;
                    }
                  }}
                  onTouchEnd={() => {
                    if (tabLongPressRef.current) {
                      window.clearTimeout(tabLongPressRef.current);
                      tabLongPressRef.current = null;
                    }
                  }}
                  onTouchCancel={() => {
                    if (tabLongPressRef.current) {
                      window.clearTimeout(tabLongPressRef.current);
                      tabLongPressRef.current = null;
                    }
                  }}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    if (window.innerWidth < 768) {
                      setTabSheet(tab);
                      return;
                    }
                    setTabCtxSub(null);
                    setTabCtxMenu({
                      tab,
                      x: Math.max(8, Math.min(e.clientX, window.innerWidth - 260)),
                      y: Math.max(8, Math.min(e.clientY, window.innerHeight - 360)),
                    });
                  }}
                  title={
                    tab.account_name
                      ? `${tab.title} · ${tab.account_name}\n${tab.cwd}\n${t('app.doubleClickRenameHint', 'Double-click to rename tab')}`
                      : t('app.renameTabTooltip', '{{title}} ({{cwd}})\nDouble-click to rename tab', {
                          title: tab.title,
                          cwd: tab.cwd,
                        })
                  }
                  className={`workspace-tab group relative flex items-center px-2 text-xs font-normal cursor-pointer select-none ${
                    isFocused
                      ? 'workspace-tab-active text-[#f0f0f0]'
                      : inSplit
                        ? 'text-[#d4d4d4]'
                        : 'text-[#acacac] hover:text-[#f0f0f0]'
                  }`}
                >
                  <span data-tab-drag-icon className="mr-1 inline-flex shrink-0 items-center gap-1">
                    {(() => {
                      if (tab.status !== 'running' || (!isCodex && !isAgy)) return null;
                      return <TerminalTabStatus terminal={tab} />;
                    })()}
                    <span className={`inline-flex shrink-0 ${!isFocused ? 'opacity-70' : ''}`}>
                      {isCodex ? (
                        <OpenAIIcon className="w-3 h-3 text-[#e5e5e5]" />
                      ) : isAgy ? (
                        <AntigravityIcon className="w-3 h-3" />
                      ) : isPowerShell ? (
                        <PowerShellIcon className="w-3 h-3" />
                      ) : isCmd ? (
                        <CmdIcon className="w-3 h-3" />
                      ) : isGitBash ? (
                        <GitBashIcon className="w-3 h-3" />
                      ) : (
                        <TerminalIcon className="w-3 h-3 text-[#acacac]" />
                      )}
                    </span>
                  </span>
                  {renamingTabId === tab.id ? <InlineTitleInput
                    value={terminalWorkspaceTitle(tab.title, tab.cwd)}
                    label={t('app.changeTitle', 'Change Title')}
                    onCommit={(next) => { void commitTabTitle(tab, next); }}
                    onCancel={() => setRenamingTabId(null)}
                  /> : <span data-tab-drag-label className="flex-1 min-w-0 truncate mr-1">{shellLabels.get(tab.id) ?? terminalWorkspaceTitle(tab.title, tab.cwd)}</span>}
                  {tabColor && (
                    <span
                      data-tab-drag-color
                      className="mr-1.5 size-2 rounded-full shrink-0"
                      style={{ backgroundColor: tabColor }}
                    />
                  )}
                  <button
                    type="button"
                    aria-label={`${t('app.closeTab', 'Close Tab')}: ${tab.title}`}
                    onMouseDown={(e) => { e.preventDefault(); e.stopPropagation(); }}
                    onClick={(e) => {
                      e.stopPropagation();
                      requestCloseTab(tab);
                    }}
                    className={`relative z-10 flex items-center justify-center w-4 h-4 rounded-sm shrink-0 cursor-pointer ${
                      isFocused || isPinned
                        ? 'text-[#acacac] hover:text-[#f0f0f0] hover:bg-[#262626]'
                        : 'pointer-events-none opacity-0 text-[#acacac] group-hover:pointer-events-auto group-hover:opacity-100 focus-visible:pointer-events-auto focus-visible:opacity-100 hover:!text-[#f0f0f0] hover:!bg-[#262626]'
                    }`}
                  >
                    {isPinned ? <><Pin className="w-3 h-3 group-hover:hidden" /><X className="w-3 h-3 hidden group-hover:block" /></> : <X className="w-3 h-3" />}
                  </button>
                </div>
              );
            })}

            {/* Editor & Diff Tabs right alongside Terminal Tabs in the unified tab bar */}
            {workspaceEditorTabs.map((etab) => {
              const isFocused = etab.id === activeTabId;
              const inSplit = visiblePanes.includes(etab.id);
              const baseLabel =
                etab.mode === 'chat' || etab.mode === 'browser'
                  ? etab.title || (etab.mode === 'chat' ? 'Chat' : 'Browser')
                  : etab.mode === 'git-graph'
                  ? 'Git Graph'
                  : etab.mode === 'combined-diff'
                    ? etab.diffSource === 'staged'
                      ? 'Staged Changes'
                      : etab.diffSource === 'unstaged'
                        ? 'Unstaged Changes'
                        : etab.diffSource === 'committed'
                          ? 'Committed Changes'
                          : 'All Changes'
                    : splitPathDisplay(etab.filePath).fileName || etab.filePath;
              const label = [baseLabel, etab.commit?.slice(0, 7) || etab.baseRef].filter(Boolean).join(' · ');
              const tabTooltip =
                etab.mode === 'git-graph' || etab.mode === 'combined-diff'
                  ? label
                  : `${etab.filePath}${etab.mode === 'diff' ? ' (Diff)' : ''}`;

              return (
                <div
                  key={etab.id}
                  title={tabTooltip}
                  tabIndex={0}
                  onContextMenu={(event) => { event.preventDefault(); setEditorCtxMenu({ id: etab.id, x: Math.max(8, Math.min(event.clientX, innerWidth - 250)), y: Math.max(8, Math.min(event.clientY, innerHeight - 200)) }); }}
                  onPointerEnter={() => {if(etab.mode!=='git-graph')warmEditorOnIntent(etab.filePath,etab.mode==='diff'||etab.mode==='combined-diff'?etab.mode:'file');}}
                  onFocus={() => {if(etab.mode!=='git-graph')warmEditorOnIntent(etab.filePath,etab.mode==='diff'||etab.mode==='combined-diff'?etab.mode:'file');}}
                  onClick={() => handleSelectTab(etab.id)}
                  onDoubleClick={() => handlePromoteEditorTab(etab.id)}
                  onAuxClick={(e) => {
                    if (e.button === 1) {
                      e.preventDefault();
                      handleCloseEditorTab(etab.id);
                    }
                  }}
                  role="tab"
                  aria-selected={isFocused}
                  data-workspace-tab="editor"
                  data-tab-id={etab.id}
                  className={`workspace-tab group relative flex items-center px-2 text-xs font-normal cursor-pointer select-none ${
                    isFocused
                      ? 'workspace-tab-active text-[#f0f0f0]'
                      : inSplit
                        ? 'text-[#d4d4d4]'
                        : 'text-[#acacac] hover:text-[#f0f0f0]'
                  }`}
                >
                  <span data-tab-drag-icon className={`mr-1.5 inline-flex shrink-0 ${!isFocused ? 'opacity-70' : ''}`}>
                    {etab.mode === 'browser' ? <Globe className="w-3 h-3" /> : etab.mode === 'chat' ? <MessageSquare className="w-3 h-3" /> : etab.mode === 'edit' ? (
                      <FileText className="w-3 h-3 text-sky-400" />
                    ) : etab.mode === 'git-graph' ? (
                      <GitGraph className="w-3 h-3 text-emerald-400" />
                    ) : (
                      <GitCompareArrows className="w-3 h-3 text-amber-400" />
                    )}
                  </span>
                  <span
                    data-tab-drag-label
                    className={`flex-1 min-w-0 truncate mr-1 ${etab.isPreview ? 'italic' : ''}`}
                  >
                    {label}
                  </span>
                  {etab.mode === 'diff' && (
                    <span className="mr-1 rounded bg-white/[0.07] px-1 text-[9px] font-medium text-[#a3a3a3] shrink-0">
                      Diff
                    </span>
                  )}
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      handleCloseEditorTab(etab.id);
                    }}
                    className={`relative z-10 flex items-center justify-center w-4 h-4 rounded-sm shrink-0 cursor-pointer ${
                      isFocused
                        ? 'text-[#acacac] hover:text-[#f0f0f0] hover:bg-[#262626]'
                        : 'text-transparent group-hover:text-[#acacac] hover:!text-[#f0f0f0] hover:!bg-[#262626]'
                    }`}
                  >
                    {etab.isDirty ? (
                      <>
                        <span className="size-1.5 rounded-full bg-amber-400 group-hover:hidden" />
                        <X className="w-3 h-3 hidden group-hover:block" />
                      </>
                    ) : (
                      <X className="w-3 h-3" />
                    )}
                  </button>
                </div>
              );
            })}

            {/* "+" Create Tab Menu flush next to the last tab */}
            <div className="relative flex items-center shrink-0">
              <LauncherStateView state={launcherState}>{(plusMenuPos) => (
              <TakoTooltip content={t('app.newTabMenuTooltip', 'New tab (Codex / Antigravity / Shell)')}>
                <button
                  ref={plusBtnRef}
                  onMouseDown={(e) => e.stopPropagation()}
                  {...onCodeIntent(loadTabLauncherMenu)}
                  {...menuTrigger(() => togglePlusMenu())}
                  aria-label={t('app.newTabMenuTooltip', 'New tab (Codex / Antigravity / Shell)')}
                  className={`workspace-tab-add size-[26px] rounded-md flex items-center justify-center transition-colors cursor-pointer ${
                    plusMenuPos
                      ? 'bg-white/[0.09] text-[#f0f0f0]'
                      : 'text-[#acacac] hover:text-[#f0f0f0] hover:bg-white/[0.04]'
                  }`}
                >
                  <Plus className="w-3.5 h-3.5" />
                </button>
              </TakoTooltip>
              )}</LauncherStateView>
            </div>
          </WorkspaceTabStrip>

          <div className="flex shrink-0 items-center pr-1">
            <QuickCommandsMenu
              key={`${activeP2PHostId || 'local'}:${workspaceKey}`}
              paneActions
              activeProjectId={activeProjectId}
              activeProjectName={activeProject?.name}
              onRunCommand={(cmd, label) => {
                void handleNewTerminal(cmd, undefined, false, undefined, undefined, undefined, undefined, label);
              }}
              onClosePane={visiblePanes.length > 1 && activeTabId ? () => {
                const tab = openTabs.find((entry) => entry.id === activeTabId);
                if (tab) requestCloseTab(tab);
                else handleCloseEditorTab(activeTabId);
              } : undefined}
            />
          </div>
        </div>

        {!rightSidebarOpen && desktopLayout && !railPage && <TakoTooltip content={t('app.openRightInspector', 'Open Right Inspector')}><button type="button" aria-label={t('app.openRightInspector', 'Open Right Inspector')} className="flex h-9 w-9 shrink-0 items-center justify-center text-[#acacac] hover:bg-white/[0.05] hover:text-white" onClick={() => setRightSidebarOpen(true)}><SidebarToggleIcon side="right" size={16} /></button></TakoTooltip>}
        {/* Right Header Section matching Right Inspector Sidebar width so the vertical divider extends cleanly to the top */}
        {rightSidebarOpen && desktopLayout && !railPage && (
          <div
            style={{ width: renderedInspectorWidth + inspectorSideWidth }}
            className="hidden md:flex shrink-0 h-full items-center justify-end gap-0.5 px-2 border-l border-[var(--sidebar-separator)] bg-[#171717] shadow-[inset_0_-1px_0_rgba(255,255,255,0.07)]"
          >
            <TakoTooltip content={t('app.hideRightInspector', 'Hide Right Inspector')}>
              <button
                aria-label={t('app.hideRightInspector', 'Hide Right Inspector')}
                onClick={() => setRightSidebarOpen(false)}
                className="inline-flex items-center justify-center px-1.5 py-1 rounded-[4px] text-[#acacac] hover:text-[#f0f0f0] hover:bg-[#353535] transition-colors cursor-pointer"
              >
                <SidebarToggleIcon side="right" size={16} />
              </button>
            </TakoTooltip>
          </div>
        )}
      </header>

      {/* Shared "+" Tab Launcher Menu (accessible from both Desktop tab strip and Mobile tab bar) */}
      <LauncherStateView state={launcherState}>{(plusMenuPos) => <RetainedOverlay>{plusMenuPos && (
        <Suspense fallback={null}>
          <TabLauncherMenu
            anchorPos={plusMenuPos}
            hostPlatform={healthQ.data?.platform}
            workspaceTabs={workspaceTabs}
            codexAccounts={codexAccounts}
            defaultCodexAccountId={effectiveWorkspaceCodexAccountId}
            activeProjectId={activeProjectId}
            onNewMarkdown={() => {
              if (!effectiveWorktreePath) return;
              const cwd = effectiveWorktreePath, path = `Untitled-${crypto.randomUUID().slice(0, 8)}.md`;
              void api.workspaceWriteFile(cwd, path, '').then(() => handleOpenFileTab(cwd, path, { preview: false })).catch((error) => void showAlert({ title: 'Could not create Markdown', description: String(error) }));
            }}
            onNewChat={() => openWorkspaceSurface('chat')}
            onNewBrowser={() => openWorkspaceSurface('browser')}
            onClose={() => launcherState.set(null)}
            onSelectTab={handleSelectTab}
            onResumeSession={(sid) => setResumeSessionId(sid)}
            onLaunchTerminal={({ command, accountId, inNewSplit, shellOverride, titleOverride }) => {
              handleNewTerminal(
                command,
                accountId,
                inNewSplit ?? false,
                undefined,
                undefined,
                undefined,
                shellOverride,
                titleOverride,
              );
            }}
            onOpenRightPanel={(tab) => {
              if (tab === 'history') {
                if (window.innerWidth < 768) {
                  setMobileRightDrawerOpen(true);
                } else {
                  setRightSidebarOpen(true);
                }
              } else {
                openSettings(tab);
              }
            }}
            onOpenSettings={(tab) => openSettings(tab ?? 'general')}
          />
        </Suspense>
      )}</RetainedOverlay>}</LauncherStateView>

      {/* Mobile remote host banner; desktop uses the bottom status bar. */}
      {isP2PConnected && p2pState.host && (
        <div className="md:hidden shrink-0 flex items-center justify-between gap-3 px-3 py-1 bg-[#141414] border-b border-white/[0.07] text-[11px]">
          <div className="flex items-center gap-1.5 min-w-0">
            <span
              className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                p2pState.routeMode === 'hub' ? 'bg-amber-400' : 'bg-emerald-400'
              }`}
            />
            <span className="text-[#e5e5e5] font-medium truncate">
              {p2pState.routeMode === 'lan' ? 'LAN' : p2pState.routeMode === 'tailscale' ? 'Tailscale' : p2pState.routeMode === 'hub' ? 'Hub Relay' : 'Direct P2P'} · {p2pState.host.name}
            </span>
          </div>
          <button
            type="button"
            onClick={handleSwitchP2PHost}
            className="px-2 py-0.5 rounded bg-white/[0.08] hover:bg-white/[0.14] text-[#f0f0f0] font-medium shrink-0 cursor-pointer"
          >
            Switch PC
          </button>
        </div>
      )}

      {/* Mobile session header: title, workspace context, actions and tab switcher. */}
      {(() => {
        const mobileTabItems: MobileTabItem[] = [
          ...workspaceTabs.map((tab): MobileTabItem => {
            const provider = resolveTerminalProvider(tab, accountsQ.data?.items);
            const isAgent = provider !== null;
            let dotState: MobileTabItem['dotState'] = 'idle';
            let stateWord: string | undefined;
            if (tab.status === 'running' && isAgent) {
              const effState = resolveEffectiveAgentState(tab);
              dotState = effState;
              if (effState === 'permission') {
                stateWord = t('mobileTabs.stateNeedsApproval', 'Needs approval');
              } else if (effState === 'working' || effState === 'monitoring') {
                stateWord = t('mobileTabs.stateWorking', 'Working');
              } else if (effState === 'failed') {
                stateWord = t('mobileTabs.stateFailed', 'Failed');
              }
            }
            const group: MobileTabItem['group'] =
              dotState === 'permission' || dotState === 'failed'
                ? 'needs-you'
                : dotState === 'working' || dotState === 'monitoring'
                  ? 'working'
                  : 'other';
            return {
              id: tab.id,
              kind: 'terminal',
              title: tab.title,
              detail: tab.last_preview?.trim() || undefined,
              terminal: tab,
              provider,
              dotState,
              group,
              stateWord,
            };
          }),
          ...workspaceEditorTabs.map((etab): MobileTabItem => {
            const baseLabel =
              etab.mode === 'git-graph'
                ? 'Git Graph'
                : etab.mode === 'combined-diff'
                  ? etab.diffSource === 'staged'
                    ? 'Staged Changes'
                    : etab.diffSource === 'unstaged'
                      ? 'Unstaged Changes'
                      : etab.diffSource === 'committed'
                        ? 'Committed Changes'
                        : 'All Changes'
                  : splitPathDisplay(etab.filePath).fileName || etab.filePath;
            const label = [baseLabel, etab.commit?.slice(0, 7) || etab.baseRef].filter(Boolean).join(' · ');
            return {
              id: etab.id,
              kind: 'editor',
              title: label,
              detail: etab.filePath,
              editorMode: etab.mode,
              isDirty: etab.isDirty,
              dotState: 'idle',
              group: 'other',
            };
          }),
        ];
        return (
          <MobileSessionTabBar
            items={mobileTabItems}
            activeTabId={activeTabId}
            workspaceName={activeProject?.name}
            branchName={effectiveWorktreeBranch}
            onOpenWorkspaces={() => setMobileDrawerOpen(true)}
            onOpenInspector={() => setMobileRightDrawerOpen(true)}
            onSelectTab={handleSelectTab}
            onOpenTabActions={(item) => {
              if (item.kind === 'terminal' && item.terminal) {
                setTabSheet(item.terminal);
              }
            }}
            onCloseTab={(item) => {
              if (item.kind === 'terminal' && item.terminal) {
                requestCloseTab(item.terminal);
              } else if (item.kind === 'editor') {
                handleCloseEditorTab(item.id);
              }
            }}
            onNewTab={(anchorEl) => {
              if (anchorEl) {
                const rect = anchorEl.getBoundingClientRect();
                launcherState.set(launcherState.get() ? null : { top: rect.bottom + 4, left: Math.max(8, rect.right - 220) });
              } else {
                togglePlusMenu();
              }
            }}
          />
        );
      })()}

      {!activeP2PHostId && <UpdateCard hostPlatform={healthQ.data?.platform} enabled={isAuthed && backgroundReady && visible && checkForUpdates} />}
      {/* Main 3-Column Workbench (Tako Architecture: Left Workspaces Sidebar | Center Terminal Stage | Right Inspector Dock) */}
      <div className="relative flex-1 min-h-0 flex">
        <AppRail active={settingsOpen ? null : railView} terminals={terminalsQ.data?.items ?? []} accounts={accountsQ.data?.items ?? []} scope={activeP2PHostId || 'local'} onWidthChange={setRailWidth} onNavigate={(view) => {
          setSettingsOpen(false);
          if (view === railView && (view === 'workspaces' || view === 'activity')) setLeftSidebarOpen((open) => !open);
          else if (view === 'workspaces' || view === 'activity') setLeftSidebarOpen(true);
          setRailView(view);
        }} onSettings={openSettings} onReveal={() => {
          setSettingsOpen(false);
          setRailView('workspaces'); setLeftSidebarOpen(true);
          requestAnimationFrame(() => document.querySelector<HTMLElement>('[data-active-workspace="true"]')?.scrollIntoView({ block: 'nearest' }));
        }} />
        {settingsOpen && <div className="absolute inset-y-0 right-0 left-0 md:left-[var(--settings-rail-width)] z-40" style={{'--settings-rail-width': `${railWidth}px`} as React.CSSProperties}>
          <Suspense fallback={null}><SettingsModal embedded open initialTab={settingsTab} activeProject={activeProject} onClose={() => setSettingsOpen(false)} onOpenTerminal={(t) => attachTab(t)} onStopDaemon={handleStopDaemon} /></Suspense>
        </div>}
        {/* Column 1: Left Workspaces & Projects Sidebar */}
        {(
          <aside
            style={{ width: leftSidebarWidth, ...(!leftSidebarOpen || railPage ? { display: 'none' } : {}) }}
            className="relative hidden md:flex md:shrink-0 border-r border-white/[0.07] bg-[#2a2a2a] flex-col min-h-0"
          >
            <div
              onMouseDown={startResizeLeft}
              onDoubleClick={() => setLeftSidebarWidth(280)}
              title={t('app.resizeSidebarTooltip', 'Drag to resize (Double-click to reset)')}
              className={`hidden md:block absolute top-0 -right-1 w-2 h-full cursor-col-resize z-30 transition-colors ${
                resizingSide === 'left' ? 'bg-white/25' : 'hover:bg-white/15'
              }`}
            />
            <WorkspaceTreePanel
              activityScope={activeP2PHostId || 'local'}
              activityView={railView === 'activity'}
              onActivityViewChange={(active) => setRailView(active ? 'activity' : 'workspaces')}
              botsSection={<BotsSidebar scope={activeP2PHostId || 'local'} selected={botsOpen ? selectedBot : ''} onCreateIntent={() => void loadBotsPanel()} onOpen={(id) => { setCreateBotRequest(0); setSelectedBot(id); setBotsOpen(true); }} onCreate={() => { if (!botsOpen) setSelectedBot(''); setCreateBotRequest((n) => n + 1); }} />}
              hostPlatform={healthQ.data?.platform}
              projects={projectsQ.data?.items ?? []}
              projectsLoading={projectsQ.isPending || (projectsQ.isFetching && !projectsQ.data)}
              startupWorktreesComplete={startupWorktreesComplete}
              activeProjectId={activeProjectId}
              activeWorktreePath={effectiveWorktreePath}
              activeTerminalId={activeTabId}
              getSleepingPlacement={getSleepingPlacement}
              openTabIds={openTabIdSet}
              terminals={terminalsQ.data?.items ?? []}
              hasNativePicker={hasNativePicker}
              onSelectWorktree={selectWorkspace}
              onRequestCreateWorktree={(pid) => setCreateWTProjectId(pid)}
              onQuickCreateWorkspace={handleQuickCreateWorkspace}
              onAttachTerminal={(t) => attachTab(t)}
              onRequestResume={(sid, sleepingId) => { setResumeSleepingId(sleepingId ?? null); setResumeSleepingScope(activeP2PHostId || 'local'); setResumeSessionId(sid); }}
              onDetachTerminal={detachTabFromUI}
              onAddProject={handleAddProject}
              onNativePickFolder={handleNativeFolderPick}
              onOpenSettings={openSettings}
            />
          </aside>
        )}

        {/* Column 2: Center Terminal & Editor Stage */}
        <main className="relative flex-1 min-w-0 flex flex-col bg-[#0a0a0a]">
          {railView === 'mobile' && <div className="absolute inset-0 z-20"><Suspense fallback={null}><RailMobilePage key={activeP2PHostId || 'local'} onClose={() => setRailView('workspaces')}/></Suspense></div>}
          {(railView === 'artifacts' || railView === 'skills' || railView === 'plugins') && <div className="absolute inset-0 z-20"><RailCatalogPage key={`${activeP2PHostId || 'local'}:${railView}`} kind={railView} cwd={effectiveWorktreePath || ''} scope={activeP2PHostId || 'local'} onClose={() => setRailView('workspaces')} onOpenFile={(cwd, path) => { setRailView('workspaces'); handleOpenFileTab(cwd, path, {preview:false}); }} /></div>}
          {railView === 'tasks' && <div className="absolute inset-0 z-20"><TasksPage key={activeP2PHostId || 'local'} scope={activeP2PHostId || 'local'} projects={projectsQ.data?.items || []} onStart={(task) => {
            setRailView('workspaces');
            if (task.project_id) setActiveProjectId(task.project_id);
            const cwd = task.cwd || projectsQ.data?.items.find((p) => p.id === task.project_id)?.display_path;
            if (cwd) { setActiveWorktreePath(cwd); openWorkspaceSurface('chat', { cwd, projectId: task.project_id, prompt: `${task.title}\n\n${task.description}` }); }
            else void showAlert({ title: 'Choose a project', description: 'Set a project or working folder on this task before starting an agent.' });
          }} onClose={() => setRailView('workspaces')} /></div>}
          {railView === 'automations' && <div className="absolute inset-0 z-20"><AutomationsPage key={activeP2PHostId || 'local'} scope={activeP2PHostId || 'local'} projects={projectsQ.data?.items || []} accounts={accountsQ.data?.items || []} onOpenTerminal={openRunTerminal} onClose={() => setRailView('workspaces')} /></div>}
          {(botsOpen || createBotRequest > 0) && <Suspense fallback={null}><BotsPanel key={activeP2PHostId || 'local'} scope={activeP2PHostId || 'local'} modalOnly={!botsOpen} selectedBot={selectedBot} createRequest={createBotRequest} onEditorClose={() => setCreateBotRequest(0)} onSelected={(id) => { setCreateBotRequest(0); setSelectedBot(id); if (id) setBotsOpen(true); }} accounts={accountsQ.data?.items ?? []} projects={projectsQ.data?.items ?? []} onClose={() => { setCreateBotRequest(0); if (botsOpen) setBotsOpen(false); }} /></Suspense>}
          <div className="flex-1 min-h-0 flex flex-col" style={{ display: botsOpen ? 'none' : 'flex' }}>
          <div className="flex-1 min-h-0 relative">
            {totalWorkspaceTabCount === 0 && (
              <div className="absolute inset-0 z-10">
                <WorkspaceLaunchpad
                  project={activeProject}
                  hostPlatform={healthQ.data?.platform}
                  projectCount={projectsQ.data?.items.length ?? 0}
                  worktreePath={effectiveWorktreePath}
                  worktreeBranch={effectiveWorktreeBranch}
                  workspaceAccountName={
                    codexAccounts.find((a) => a.id === effectiveWorkspaceCodexAccountId)?.display_name
                  }
                  workspaceAgyAccountName={activeAgyAccount?.display_name}
                  onAddProject={handleNativeFolderPick}
                  onNewShell={() => handleNewTerminal()}
                  onStartCodex={() =>
                    handleNewTerminal(buildAgentLaunchCommand('codex'), undefined, false, undefined, undefined, undefined, undefined, 'codex')
                  }
                  onStartAntigravity={() =>
                    handleNewTerminal(buildAgentLaunchCommand('antigravity'), undefined, false, undefined, undefined, undefined, undefined, 'agy')
                  }
                  onCreateWorktree={() => activeProjectId && setCreateWTProjectId(activeProjectId)}
                  onResumeSession={(sid) => setResumeSessionId(sid)}
                  launchingAction={launchingAction}
                />
              </div>
            )}

            {/* Keep all openTabs & openEditorTabs mounted across workspaces so switching worktrees is 0ms instant */}
            <div
              className="workspace-pane-pool"
              style={{ display: totalWorkspaceTabCount > 0 ? 'block' : 'none', top: desktopLayout && visiblePanes.length > 1 ? -36 : 0 }}
            >
              {openTabs.map((tab) => {
                const inCurrentWorkspace = effectiveWorktreePath
                  ? pathsMatch(tab.cwd, effectiveWorktreePath)
                  : activeProjectId
                    ? tab.project_id === activeProjectId
                    : true;
                const isVisible = !railPage && inCurrentWorkspace && visiblePanes.includes(tab.id) && (desktopLayout || tab.id === activeTabId);
                const isFocused = inCurrentWorkspace && tab.id === activeTabId;
                return (
                  <div
                    key={tab.id}
                    data-pane-owner={tab.id}
                    onMouseDown={() =>
                      updateWorkspaceLayout(workspaceKey, (prev) => ({ ...prev, activeTabId: tab.id }))
                    }
                    style={paneStyle(tab.id, isVisible)}
                    className={`flex-1 min-w-0 min-h-0 flex-col bg-[#0a0a0a] ${
                      visiblePanes.length > 1 && isFocused ? 'ring-1 ring-inset ring-white/25' : ''
                    }`}
                  >
                    {paneStrip(tab.id)}
                    <TerminalPaneHeader
                      title={liveTerminalMap.get(tab.id)?.title ?? tab.title}
                      shell={tab.shell}
                      paneTitle={tabMeta[tab.id]?.paneTitle}
                      command={liveTerminalMap.get(tab.id)?.command ?? tab.command}
                      provider={resolveTerminalProvider(liveTerminalMap.get(tab.id) ?? tab, accountsQ.data?.items)}
                      cwd={tab.cwd}
                      focused={isFocused}
                      pinned={Boolean(tabMeta[tab.id]?.pinned)}
                      onRename={(paneTitle) => updateTabMeta(tab.id, { paneTitle: paneTitle || undefined })}
                      onSplit={() => handleSplit('vertical', tab.id)}
                      onClose={() => requestCloseTab(tab)}
                    />
                    <div className="flex-1 min-h-0 overflow-hidden">
                    <DeferredTerminalView
                      terminalId={tab.id}
                      cwd={tab.cwd}
                      accountName={tab.account_name}
                      pid={tab.pid}
                      agentCommand={liveTerminalMap.get(tab.id)?.command ?? tab.command}
                      agentTitle={liveTerminalMap.get(tab.id)?.title ?? tab.title}
                      activityState={liveTerminalMap.get(tab.id)?.activity_state ?? tab.activity_state}
                      active={isVisible}
                      onOpenFile={(c, p, opts) => handleOpenFileTab(c, p, { ...opts, workspaceCwd: effectiveWorktreePath || tab.cwd })}
                      onOpenFolder={cwd => {
                        setTerminalFolderRequest({cwd, workspaceCwd:effectiveWorktreePath, nonce:Date.now()});
                        if (window.matchMedia('(max-width: 767px)').matches) setMobileRightDrawerOpen(true);
                        else setRightSidebarOpen(true);
                      }}
                      onSplit={handleSplit}
                      onRename={() => { void handleRenameTab(tab); }}
                      onStatusChange={(st) => {
                        setOpenTabs((prev) => prev.map((t) => (t.id === tab.id ? { ...t, status: st } : t)));
                      }}
                    />
                    </div>
                  </div>
                );
              })}

              {openEditorTabs.map((etab) => {
                const inCurrentWorkspace = !effectiveWorktreePath || pathsMatch(etab.workspaceCwd || etab.cwd, effectiveWorktreePath);
                const isVisible = !railPage && inCurrentWorkspace && visiblePanes.includes(etab.id) && (desktopLayout || etab.id === activeTabId);
                const isFocused = inCurrentWorkspace && etab.id === activeTabId;
                return (
                  <div
                    key={etab.id}
                    data-pane-owner={etab.id}
                    onMouseDown={() =>
                      updateWorkspaceLayout(workspaceKey, (prev) => ({ ...prev, activeTabId: etab.id }))
                    }
                    style={paneStyle(etab.id, isVisible)}
                    className={`flex-1 min-w-0 min-h-0 flex-col bg-[#141414] ${
                      visiblePanes.length > 1 && isFocused ? 'ring-1 ring-inset ring-white/25' : ''
                    }`}
                  >
                    {paneStrip(etab.id)}
                    <Suspense
                      fallback={
                        <div className="flex-1 flex items-center justify-center text-xs text-[#737373]">
                          Loading...
                        </div>
                      }
                    >
                      {etab.mode === 'chat' ? <NativeChatPane active={isVisible} scope={activeP2PHostId || 'local'} cwd={etab.cwd} projectId={etab.projectId || projectsQ.data?.items.find((p) => pathsMatch(p.display_path, etab.cwd))?.id} projects={projectsQ.data?.items || []} accounts={accountsQ.data?.items || []} botId={etab.botId} initialPrompt={etab.initialPrompt} onBotCreated={(botId) => setOpenEditorTabs((prev) => prev.map((item) => item.id === etab.id ? { ...item, botId, title: 'Chat' } : item))} onOpenTerminal={openRunTerminal} /> : etab.mode === 'browser' ? <BrowserPane url={etab.filePath} onNavigate={(url) => setOpenEditorTabs((prev) => prev.map((item) => item.id === etab.id ? { ...item, filePath: url, title: new URL(url).hostname } : item))} /> : etab.mode === 'edit' ? (
                        <FileViewerPane
                          cwd={etab.cwd}
                          filePath={etab.filePath}
                          active={isVisible && isFocused}
                          revealLine={etab.revealLine}
                          revealColumn={etab.revealColumn}
                          revealNonce={etab.revealNonce}
                          onDirtyChange={(dirty) => handleEditorDirtyChange(etab.id, dirty)}
                          onPromotePermanent={() => handlePromoteEditorTab(etab.id)}
                          onOpenFile={(c, fp) => handleOpenFileTab(c, fp, { preview: false })}
                        />
                      ) : etab.mode === 'diff' ? (
                        <DiffViewerPane
                          cwd={etab.cwd}
                          filePath={etab.filePath}
                          diffSource={etab.diffSource || 'unstaged'}
                          originalPath={etab.originalPath}
                          baseRef={etab.baseRef}
                          commit={etab.commit}
                          baseOID={etab.baseOID}
                          headOID={etab.headOID}
                          active={isVisible && isFocused}
                          onOpenFile={(c, fp) => handleOpenFileTab(c, fp, { preview: false })}
                        />
                      ) : etab.mode === 'git-graph' ? (
                        <GitGraphPane
                          cwd={etab.cwd}
                          onOpenDiff={(c, target, opts) => handleOpenDiffTab(c, target, opts)}
                        />
                      ) : (
                        <CombinedDiffPane
                          cwd={etab.cwd}
                          initialScope={etab.diffSource || 'all'}
                          baseRef={etab.baseRef}
                          commit={etab.commit}
                          baseOID={etab.baseOID}
                          headOID={etab.headOID}
                          onOpenFile={(c, fp) => handleOpenFileTab(c, fp, { preview: false })}
                          onOpenDiff={(c, target) => handleOpenDiffTab(c, target, { preview: false })}
                        />
                      )}
                    </Suspense>
                  </div>
                );
              })}
              {desktopLayout && visiblePanes.length > 1 && !railPage && <PaneDividers dividers={paneLayout.dividers} onResize={(id, ratio) => updateWorkspaceLayout(workspaceKey, (prev) => ({ ...prev, paneTree: paneTree ? resizePaneTree(paneTree, id, ratio) : null }))} />}
            </div>
          </div>
          </div>
        </main>

        {/* Column 3: Tako-Style Right Inspector Sidebar (Agent Session History, Accounts, Mobile Remote) */}
        {desktopLayout && (rightSidebarOpen || inspectorReady) && (
          <aside
            style={{ width: renderedInspectorWidth + inspectorSideWidth, display: rightSidebarOpen ? 'flex' : 'none' }}
            aria-label={t('inspector.workspaceInspector', 'Workspace inspector')}
            aria-hidden={!rightSidebarOpen}
            inert={!rightSidebarOpen}
            className="relative hidden md:flex md:shrink-0 border-l border-[var(--sidebar-separator)] bg-[#171717] flex-col min-h-0"
          >
            <div
              onMouseDown={startResizeRight}
              onDoubleClick={() => changeInspectorWidth(280)}
              role="separator"
              tabIndex={0}
              aria-label={t('inspector.resizeSidebar', 'Resize sidebar')}
              aria-orientation="vertical"
              aria-valuemin={220}
              aria-valuemax={maxInspectorWidth}
              aria-valuenow={Math.round(renderedInspectorWidth)}
              aria-valuetext={`${Math.round(renderedInspectorWidth)}px`}
              onKeyDown={event => {
                const step = event.shiftKey ? 64 : 16;
                const next = event.key === 'ArrowLeft' ? renderedInspectorWidth + step : event.key === 'ArrowRight' ? renderedInspectorWidth - step : event.key === 'Home' ? 220 : event.key === 'End' ? maxInspectorWidth : null;
                if (next !== null) { event.preventDefault(); changeInspectorWidth(next); }
              }}
              title={t('app.resizeSidebarTooltip', 'Drag to resize (Double-click to reset)')}
              className={`hidden md:block absolute top-0 -left-1 w-2 h-full cursor-col-resize z-30 transition-colors ${
                resizingSide === 'right' ? 'bg-white/25' : 'hover:bg-white/15'
              }`}
            />
            <Suspense fallback={<div role="status" className="m-auto text-xs text-[#acacac]">{t('common.loading', 'Loading...')}</div>}>
            <RightInspectorSidebar
              onFixChecks={prompt => openWorkspaceSurface('chat', { prompt })}
              activityBarPosition={inspectorBarPosition}
              onActivityBarPositionChange={position => { setInspectorBarPosition(position); localStorage.setItem('tako_right_inspector_position_v1', position); }}
              visible={rightSidebarOpen}
              activeProjectId={activeProjectId}
              onOpenTerminal={(cwd) => { void handleNewTerminal(undefined, undefined, false, cwd); }}
              onAddProject={handleAddProject}
              onFileOperation={handleWorkspaceFileOperation}
              onBeforeDiscard={handleBeforeGitWorkingTreeChange}
              activeFilePath={openEditorTabs.find(tab => tab.id === activeTabId && pathsMatch(tab.cwd, effectiveWorktreePath || ''))?.filePath}
              activeOpenFile={(() => {
                const active = openEditorTabs.find(tab => tab.id === activeTabId);
                return active && active.mode !== 'chat' && active.mode !== 'browser' ? { cwd: active.cwd, filePath: active.filePath, mode: active.mode, diffSource: active.diffSource, commit: active.commit } : null;
              })()}
              activeWorktreePath={effectiveWorktreePath}
              terminalFolderRequest={terminalFolderRequest}
              workspaceTabs={workspaceTabs}
              focusExplorerSearchNonce={focusExplorerSearchNonce}
              onExplorerSearchFocused={() => setFocusExplorerSearchNonce(0)}
              onSelectTab={handleSelectTab}
              onOpenFile={handleOpenFileTab}
              onOpenDiff={handleOpenDiffTab}
              onOpenGitGraph={handleOpenGitGraphTab}
              onJumpToWorkspace={(projectId, cwd) => {
                if (projectId) setActiveProjectId(projectId);
                if (cwd) setActiveWorktreePath(cwd);
              }}
              onRequestResume={(sid) => setResumeSessionId(sid)}
            />
            </Suspense>
          </aside>
        )}
      </div>

      {/* Mobile Right Slide-Over Inspector Drawer */}
      <RetainedOverlay>{(mobileRightDrawerOpen) && <MobileRightDrawer
        open={mobileRightDrawerOpen}
        onClose={() => setMobileRightDrawerOpen(false)}
        onOpenSettings={() => openSettings('general')}
      >
        <Suspense fallback={<div role="status" className="m-auto text-xs text-[#acacac]">{t('common.loading', 'Loading...')}</div>}>
        <RightInspectorSidebar
          onFixChecks={prompt => { setMobileRightDrawerOpen(false); openWorkspaceSurface('chat', { prompt }); }}
          activeProjectId={activeProjectId}
          activeWorktreePath={effectiveWorktreePath}
          terminalFolderRequest={terminalFolderRequest}
          workspaceTabs={workspaceTabs}
          focusExplorerSearchNonce={focusExplorerSearchNonce}
          onExplorerSearchFocused={() => setFocusExplorerSearchNonce(0)}
          onSelectTab={(id) => {
            handleSelectTab(id);
            setMobileRightDrawerOpen(false);
          }}
          onOpenTerminal={(cwd) => { setMobileRightDrawerOpen(false); void handleNewTerminal(undefined, undefined, false, cwd); }}
          onAddProject={handleAddProject}
          onFileOperation={handleWorkspaceFileOperation}
          onBeforeDiscard={handleBeforeGitWorkingTreeChange}
          activeFilePath={openEditorTabs.find(tab => tab.id === activeTabId && pathsMatch(tab.cwd, effectiveWorktreePath || ''))?.filePath}
          activeOpenFile={(() => {
            const active = openEditorTabs.find(tab => tab.id === activeTabId);
            return active && active.mode !== 'chat' && active.mode !== 'browser' ? { cwd: active.cwd, filePath: active.filePath, mode: active.mode, diffSource: active.diffSource, commit: active.commit } : null;
          })()}
          onOpenFile={(cwd, relPath, opts) => {
            handleOpenFileTab(cwd, relPath, opts);
            setMobileRightDrawerOpen(false);
          }}
          onOpenDiff={(cwd, relPath, mode) => {
            handleOpenDiffTab(cwd, relPath, mode);
            setMobileRightDrawerOpen(false);
          }}
          onOpenGitGraph={(cwd) => {
            handleOpenGitGraphTab(cwd);
            setMobileRightDrawerOpen(false);
          }}
          onJumpToWorkspace={(projectId, cwd) => {
            if (projectId) setActiveProjectId(projectId);
            if (cwd) setActiveWorktreePath(cwd);
            setMobileRightDrawerOpen(false);
          }}
          onRequestResume={(sid) => {
            setMobileRightDrawerOpen(false);
            setResumeSessionId(sid);
          }}
        />
        </Suspense>
      </MobileRightDrawer>}</RetainedOverlay>

      {/* Mobile Left Slide-Over Drawer (Workspaces Sidebar — matches Desktop left sidebar) */}
      <MobileRightDrawer
        preserveContent
        open={mobileDrawerOpen}
        onClose={() => setMobileDrawerOpen(false)}
        side="left"
        surfaceClassName="bg-[#2a2a2a]"
        headerLeft={
          <div className="flex items-center gap-2">
            <TakoLogo className="w-4 h-4 shrink-0" />
            <span className="text-xs font-semibold tracking-tight text-[#f0f0f0]">Tako</span>
          </div>
        }
      >
        <WorkspaceTreePanel
          activityScope={activeP2PHostId || 'local'}
          navigationSection={<div className="flex shrink-0 gap-2 border-b border-white/10 p-2 md:hidden"><button className="rail-button flex-1" onClick={() => { setMobileDrawerOpen(false); setRailView('tasks'); }}>Tasks</button><button className="rail-button flex-1" onClick={() => { setMobileDrawerOpen(false); setRailView('automations'); }}>Automations</button></div>}
          botsSection={<BotsSidebar scope={activeP2PHostId || 'local'} selected={botsOpen ? selectedBot : ''} onCreateIntent={() => void loadBotsPanel()} onOpen={(id) => { setCreateBotRequest(0); setSelectedBot(id); setMobileDrawerOpen(false); setBotsOpen(true); }} onCreate={() => { if (!botsOpen) setSelectedBot(''); setCreateBotRequest((n) => n + 1); setMobileDrawerOpen(false); }} />}
          hostPlatform={healthQ.data?.platform}
          projects={projectsQ.data?.items ?? []}
          projectsLoading={projectsQ.isPending || (projectsQ.isFetching && !projectsQ.data)}
          startupWorktreesComplete={startupWorktreesComplete}
          activeProjectId={activeProjectId}
          activeWorktreePath={effectiveWorktreePath}
          activeTerminalId={activeTabId}
          getSleepingPlacement={getSleepingPlacement}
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
          onAttachTerminal={(t) => {
            attachTab(t);
            setMobileDrawerOpen(false);
          }}
          onRequestResume={(sid, sleepingId) => {
            setMobileDrawerOpen(false);
            setResumeSleepingId(sleepingId ?? null);
            setResumeSleepingScope(activeP2PHostId || 'local');
            setResumeSessionId(sid);
          }}
          onDetachTerminal={detachTabFromUI}
          onAddProject={handleAddProject}
          onNativePickFolder={handleNativeFolderPick}
          onOpenSettings={(tab) => {
            setMobileDrawerOpen(false);
            openSettings(tab);
          }}
        />
      </MobileRightDrawer>

      {/* Compact Bottom Status Bar (Desktop) */}
      <footer className="hidden md:flex min-h-6 flex-wrap gap-x-3 gap-y-1 py-0.5 shrink-0 items-center justify-between px-3 border-t border-white/[0.07] bg-[#171717] text-[11px] text-[#acacac] select-none">
        <div className="flex items-center gap-3 min-w-0">
          <span className="flex items-center gap-1.5 shrink-0">
            <span className={`w-1.5 h-1.5 rounded-full ${healthQ.isSuccess ? 'bg-emerald-400' : 'bg-red-500'}`} />
            tako {healthQ.data ? `v${healthQ.data.version}` : 'offline'}
          </span>
          {(() => {
            const activeTab = activeTabId ? workspaceTabs.find((t) => t.id === activeTabId) : undefined;
            const activeWorktrees = activeWorktreesQ.data?.items ?? [];
            const pathMatchesActiveProject = Boolean(
              activeProject &&
                effectiveWorktreePath &&
                (pathsMatch(effectiveWorktreePath, activeProject.display_path) ||
                  activeWorktrees.some((w) => pathsMatch(w.path, effectiveWorktreePath))),
            );
            const isStandaloneSession = Boolean(
              (activeTab && !activeTab.project_id) ||
                (effectiveWorktreePath && !pathMatchesActiveProject),
            );
            if (isStandaloneSession) {
              const standalonePath = activeTab?.cwd || effectiveWorktreePath || '';
              if (!standalonePath) return null;
              return (
                <span className="text-[#c4c4c4] font-mono text-[10.5px] truncate" title={standalonePath}>
                  {standalonePath}
                </span>
              );
            }
            return (
              <>
                {activeProject && (
                  <span
                    className="text-[#c4c4c4] font-medium truncate"
                    title={effectiveWorktreePath || activeProject.display_path}
                  >
                    {activeProject.name}
                  </span>
                )}
                {effectiveWorktreeBranch && (
                  <span className="flex items-center gap-1 text-[#a3a3a3] font-mono shrink-0">
                    <GitBranch className="w-3 h-3 text-[#737373]" /> {effectiveWorktreeBranch}
                    {(activeWorktreeObj?.dirty_count ?? 0) > 0 ? ` (+${activeWorktreeObj?.dirty_count})` : ''}
                  </span>
                )}
              </>
            );
          })()}
        </div>
        <div className="flex flex-wrap items-center justify-end gap-x-2.5 gap-y-1 min-w-0 max-w-full ml-auto">
          {isP2PConnected && p2pState.host && (
            <button
              type="button"
              aria-label="Switch PC"
              title={`${p2pState.routeMode === 'lan' ? 'LAN' : p2pState.routeMode === 'tailscale' ? 'Tailscale' : p2pState.routeMode === 'hub' ? 'Hub Relay' : 'Direct P2P'} · ${p2pState.host.name}`}
              onClick={handleSwitchP2PHost}
              className="inline-flex min-w-0 max-w-64 items-center gap-1.5 rounded px-1.5 py-0.5 hover:bg-white/[0.06] hover:text-[#f0f0f0] focus-visible:outline-2 focus-visible:outline-white cursor-pointer"
            >
              <span className={`size-1.5 shrink-0 rounded-full ${p2pState.routeMode === 'hub' ? 'bg-amber-400' : 'bg-emerald-400'}`} />
              <span className="truncate">{p2pState.host.name}</span>
              <span className="shrink-0 text-[#737373]">·</span>
              <span className="shrink-0">Switch PC</span>
            </button>
          )}
          {(() => {
            const activeTab = activeTabId ? workspaceTabs.find((t) => t.id === activeTabId) : undefined;
            const provider = resolveTerminalProvider(activeTab, accountsQ.data?.items);
            const isActiveAgyTab = provider === 'antigravity';
            const isActiveCodexTab = provider === 'codex';
            const activeCodexAccId =
              (isActiveCodexTab ? activeTab?.account_id : undefined) ||
              effectiveWorkspaceCodexAccountId ||
              codexAccounts.find((a) => a.is_global_default)?.id ||
              codexAccounts[0]?.id;
            const activeCodexLabel =
              (isActiveCodexTab ? activeTab?.account_name : undefined) ||
              codexAccounts.find((a) => a.id === activeCodexAccId)?.display_name ||
              '';
            const activeAgyLabel =
              (isActiveAgyTab ? activeTab?.account_name : undefined) ||
              activeAgyAccount?.display_name ||
              '';
            const activeAgyAccId =
              (isActiveAgyTab ? activeTab?.account_id : undefined) || activeAgyAccount?.id;
            const activeQuota = usageQ.data?.codex_accounts?.find((q) => q.account_id === activeCodexAccId);
            const agyQuota =
              (activeAgyAccId
                ? usageQ.data?.antigravity_accounts?.find((q) => q.account_id === activeAgyAccId)
                : undefined) ?? usageQ.data?.antigravity;
            const mode = usagePercentMode;
            const c5h = activeQuota?.session_window;
            const c7d = activeQuota?.weekly_window;
            const hasQuota = Boolean(c5h || c7d || agyQuota);
            const usageSummaryTip =
              usageQ.data?.summary && usageQ.data.summary.total_tokens > 0
                ? ` · ${formatCompactTokens(usageQ.data.summary.total_tokens)} (${formatUSD(usageQ.data.summary.estimated_cost_usd)})`
                : '';
            return (
              <>
                {hasQuota && (
                  <>
                    <button
                      onClick={() => openSettings('usage')}
                      title={`${t('app.openUsageTooltip', 'Click to open Usage, Rate Limits & Token Analytics')}${usageSummaryTip}`}
                      className="flex flex-wrap items-center gap-x-2 gap-y-1 min-w-0 max-w-full px-1.5 py-0.5 rounded hover:bg-white/[0.06] hover:text-[#f0f0f0] transition-colors cursor-pointer font-mono"
                    >
                      {(c5h || c7d) && (
                        <span className="flex items-center gap-1.5">
                          <OpenAIIcon className="w-3 h-3 text-[#d4d4d4]" />
                          {c5h && (
                            <span className="flex items-center gap-1">
                              <span className="text-[10px] text-[#737373]">5h</span>
                              <span className="w-5 h-1 rounded-full bg-white/[0.1] overflow-hidden inline-block">
                                <span
                                  className="block h-full bg-[#e5e5e5]"
                                  style={{ width: `${mode === 'remaining' ? c5h.remaining_percent : c5h.used_percent}%` }}
                                />
                              </span>
                              <span className="text-[#e5e5e5]">
                                {Math.round(mode === 'remaining' ? c5h.remaining_percent : c5h.used_percent)}%
                              </span>
                            </span>
                          )}
                          {c7d && (
                            <span className="flex items-center gap-1">
                              <span className="text-[10px] text-[#737373]">7d</span>
                              <span className="w-5 h-1 rounded-full bg-white/[0.1] overflow-hidden inline-block">
                                <span
                                  className="block h-full bg-[#e5e5e5]"
                                  style={{ width: `${mode === 'remaining' ? c7d.remaining_percent : c7d.used_percent}%` }}
                                />
                              </span>
                              <span className="text-[#e5e5e5]">
                                {Math.round(mode === 'remaining' ? c7d.remaining_percent : c7d.used_percent)}%
                              </span>
                            </span>
                          )}
                        </span>
                      )}
                      {agyQuota && (
                        <span className="flex items-center min-w-0">
                          {(c5h || c7d) && (
                            <span className="h-2.5 w-px shrink-0 bg-white/[0.18] ml-0.5 mr-2.5" aria-hidden="true" />
                          )}
                          <AntigravityStatusUsage quota={agyQuota} mode={mode} />
                        </span>
                      )}
                    </button>
                    <span className="h-3.5 w-px shrink-0 bg-white/[0.28] mx-0.5" aria-hidden="true" />
                  </>
                )}
                <button
                  onClick={() => openSettings('accounts')}
                  title={t('app.activeTabAccountTooltip', 'Active terminal account — click to manage accounts')}
                  className="flex items-center gap-2 px-1.5 py-0.5 rounded hover:bg-white/[0.06] text-[#c4c4c4] hover:text-[#f0f0f0] transition-colors cursor-pointer"
                >
                  {isActiveAgyTab ? (
                    <span className="flex items-center gap-1.5 max-w-52">
                      <AntigravityIcon className="w-3 h-3 shrink-0" />
                      <span className="truncate">{activeAgyLabel || 'AGY Active'}</span>
                    </span>
                  ) : isActiveCodexTab ? (
                    <span className="flex items-center gap-1.5 max-w-52">
                      <OpenAIIcon className="w-3 h-3 text-[#d4d4d4] shrink-0" />
                      <span className="truncate">{activeCodexLabel || 'Default'}</span>
                    </span>
                  ) : (
                    <>
                      {activeCodexLabel && (
                        <span className="flex items-center gap-1.5 max-w-40">
                          <OpenAIIcon className="w-3 h-3 text-[#d4d4d4] shrink-0" />
                          <span className="truncate">{activeCodexLabel}</span>
                        </span>
                      )}
                      {activeCodexLabel && activeAgyLabel && (
                        <span className="text-white/[0.14]">·</span>
                      )}
                      {activeAgyLabel && (
                        <span className="flex items-center gap-1.5 max-w-40">
                          <AntigravityIcon className="w-3 h-3 shrink-0" />
                          <span className="truncate">{activeAgyLabel}</span>
                        </span>
                      )}
                      {!activeCodexLabel && !activeAgyLabel && (
                        <span className="flex items-center gap-1.5">
                          <OpenAIIcon className="w-3 h-3 text-[#d4d4d4] shrink-0" />
                          <span>Default</span>
                        </span>
                      )}
                    </>
                  )}
                </button>
              </>
            );
          })()}
        </div>
      </footer>

      {/* Command Palette (Ctrl+Shift+P) */}
      <RetainedOverlay>{paletteOpen && (
        <Suspense fallback={null}>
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
            onStartCodex={(accId) =>
              handleNewTerminal(
                buildAgentLaunchCommand('codex'),
                accId,
                false,
                undefined,
                undefined,
                undefined,
                undefined,
                'codex',
              )
            }
            onSplit={handleSplit}
            onOpenExternal={handleOpenExternal}
            onSwitchSidebar={(t) => {
              if (t === 'projects') {
                setLeftSidebarOpen(true);
              } else if (t === 'history') {
                setRightSidebarOpen(true);
              } else {
                openSettings(t);
              }
            }}
            onOpenSettings={() => openSettings('general')}
            onStopDaemon={handleStopDaemon}
          />
        </Suspense>
      )}</RetainedOverlay>

      <RetainedOverlay>{editorCtxMenu && <MenuSurface role="menu" aria-label="Tab actions" onPointerDown={(event) => event.stopPropagation()} className="fixed z-[96] w-60 rounded-xl p-1.5 tako-menu text-xs text-[#e5e5e5]" style={{ left: editorCtxMenu.x, top: editorCtxMenu.y }} onClose={()=>setEditorCtxMenu(null)} point={{x:editorCtxMenu.x,y:editorCtxMenu.y}} sideOffset={0}>
        <MoveTabMenuItems onMove={(windowId) => { void moveTabToWindow(editorCtxMenu.id, windowId); }} />
        {paneGroups.filter((group) => group.tabId !== editorCtxMenu.id && !group.tabs?.includes(editorCtxMenu.id)).map((group,index) => <button key={group.groupId || group.tabId} role="menuitem" className="tab-transfer-item" onClick={() => moveToPane(editorCtxMenu.id,group.tabId)}><Columns2 size={14} />Move to pane {index+1}</button>)}
        <button role="menuitem" className="tab-transfer-item" onClick={() => { focusOrSplitTab(editorCtxMenu.id, true); setEditorCtxMenu(null); }}><Columns2 size={14} />Move to split right</button>
        <button role="menuitem" className="tab-transfer-item" onClick={() => { handleCloseEditorTab(editorCtxMenu.id); setEditorCtxMenu(null); }}><X size={14} />Close tab</button>
      </MenuSurface>}</RetainedOverlay>
      {/* Terminal Tab Right-Click Context Menu */}
      <RetainedOverlay>{tabCtxMenu && (() => {
        const ctxTab = tabCtxMenu.tab;
        const ctxMeta = tabMeta[ctxTab.id];
        const ctxPinned = Boolean(ctxMeta?.pinned);
        const ctxColor = ctxMeta?.color;
        const closeableOthers = workspaceTabs.filter((other) => other.id !== ctxTab.id && !tabMeta[other.id]?.pinned);
        const isCurrentlySplit = visiblePanes.length > 1;
        return (
          <MenuSurface style={{ position: 'fixed', left: tabCtxMenu.x, top: tabCtxMenu.y }} onMouseDown={(e) => e.stopPropagation()} className="z-[96] w-64 rounded-[12px] p-1.5 tako-menu text-[13px] text-[#e5e5e5] space-y-0.5 select-none" onClose={()=>setTabCtxMenu(null)} point={{x:tabCtxMenu.x,y:tabCtxMenu.y}} sideOffset={0}>
            <MoveTabMenuItems onMove={(windowId) => { void moveTabToWindow(ctxTab.id, windowId); }} />
            <div className="-mx-1.5 my-1 h-px bg-white/[0.08]" />
            {paneGroups.filter((group) => group.tabId !== ctxTab.id && !group.tabs?.includes(ctxTab.id)).map((group,index) => <button key={group.groupId || group.tabId} type="button" className="tab-transfer-item" onClick={() => moveToPane(ctxTab.id,group.tabId)}><Columns2 size={14} />Move to pane {index+1}</button>)}
            {/* Move Tab to Split > */}
            <div className="relative" onMouseEnter={() => setTabCtxSub('move-split')}>
              <MenuSub><MenuSubTrigger asChild><button
                type="button"
                onClick={() => setTabCtxSub((s) => (s === 'move-split' ? null : 'move-split'))}
                className="w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg hover:bg-white/[0.08] text-left cursor-pointer"
              >
                <span className="flex items-center gap-2.5">
                  <Columns2 className="w-3.5 h-3.5 text-[#acacac]" />
                  <span>{t('app.moveTabToSplit', 'Move Tab to Split')}</span>
                </span>
                <ChevronRight className="w-3.5 h-3.5 text-[#737373]" />
              </button></MenuSubTrigger>
              <MenuSubContent className="w-48 rounded-[10px] p-1.5 tako-menu space-y-0.5" sideOffset={4}>
                  <button
                    type="button"
                    {...menuTrigger(() => {
                      updateWorkspaceLayout(workspaceKey, (prev) => {
                        const panes = prev.splitPaneIds.filter((id) => wsTabIdSet.has(id) && id !== ctxTab.id);
                        const nextPanes = [ctxTab.id, ...panes.slice(0, 1)];
                        return { ...prev, activeTabId: ctxTab.id, splitPaneIds: nextPanes, splitDir: 'vertical' };
                      });
                      setTabCtxMenu(null);
                    })}
                    className="w-full text-left px-2.5 py-1.5 rounded-lg hover:bg-white/[0.08] cursor-pointer"
                  >
                    {t('app.moveToLeftPane', 'Move to Left Pane')}
                  </button>
                  <button
                    type="button"
                    {...menuTrigger(() => {
                      updateWorkspaceLayout(workspaceKey, (prev) => {
                        const panes = prev.splitPaneIds.filter((id) => wsTabIdSet.has(id) && id !== ctxTab.id);
                        const base = panes[0] ?? workspaceTabs.find((x) => x.id !== ctxTab.id)?.id;
                        const nextPanes = base ? [base, ctxTab.id] : [ctxTab.id];
                        return { ...prev, activeTabId: ctxTab.id, splitPaneIds: nextPanes, splitDir: 'vertical' };
                      });
                      setTabCtxMenu(null);
                    })}
                    className="w-full text-left px-2.5 py-1.5 rounded-lg hover:bg-white/[0.08] cursor-pointer"
                  >
                    {t('app.moveToRightPane', 'Move to Right Pane')}
                  </button>
                  <button
                    type="button"
                    {...menuTrigger(() => {
                      updateWorkspaceLayout(workspaceKey, (prev) => {
                        const panes = prev.splitPaneIds.filter((id) => wsTabIdSet.has(id) && id !== ctxTab.id);
                        const base = panes[0] ?? workspaceTabs.find((x) => x.id !== ctxTab.id)?.id;
                        const nextPanes = base ? [base, ctxTab.id] : [ctxTab.id];
                        return { ...prev, activeTabId: ctxTab.id, splitPaneIds: nextPanes, splitDir: 'horizontal' };
                      });
                      setTabCtxMenu(null);
                    })}
                    className="w-full text-left px-2.5 py-1.5 rounded-lg hover:bg-white/[0.08] cursor-pointer"
                  >
                    {t('app.moveToBottomPane', 'Move to Bottom Pane')}
                  </button>
                  {isCurrentlySplit && (
                    <button
                      type="button"
                      onClick={() => {
                        updateWorkspaceLayout(workspaceKey, (prev) => ({
                          ...prev,
                          activeTabId: ctxTab.id,
                          splitPaneIds: [ctxTab.id],
                        }));
                        setTabCtxMenu(null);
                      }}
                      className="w-full text-left px-2.5 py-1.5 rounded-lg hover:bg-white/[0.08] cursor-pointer"
                    >
                      {t('app.unsplitSinglePane', 'Unsplit (Single Pane)')}
                    </button>
                  )}
                </MenuSubContent></MenuSub>
            </div>

            {/* Split terminal > */}
            <div className="relative" onMouseEnter={() => setTabCtxSub('split-term')}>
              <MenuSub><MenuSubTrigger asChild><button
                type="button"
                onClick={() => setTabCtxSub((s) => (s === 'split-term' ? null : 'split-term'))}
                className="w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg hover:bg-white/[0.08] text-left cursor-pointer"
              >
                <span className="flex items-center gap-2.5">
                  <SquareTerminal className="w-3.5 h-3.5 text-[#acacac]" />
                  <span>{t('app.splitTerminal', 'Split terminal')}</span>
                </span>
                <ChevronRight className="w-3.5 h-3.5 text-[#737373]" />
              </button></MenuSubTrigger>
              <MenuSubContent className="w-48 rounded-[10px] p-1.5 tako-menu space-y-0.5" sideOffset={4}>
                  <button
                    type="button"
                    onClick={() => {
                      setTabCtxMenu(null);
                      handleSelectTab(ctxTab.id);
                      handleSplit('vertical');
                    }}
                    className="w-full text-left px-2.5 py-1.5 rounded-lg hover:bg-white/[0.08] cursor-pointer"
                  >
                    {t('app.splitVerticalShort', 'Split Right')}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setTabCtxMenu(null);
                      handleSelectTab(ctxTab.id);
                      handleSplit('horizontal');
                    }}
                    className="w-full text-left px-2.5 py-1.5 rounded-lg hover:bg-white/[0.08] cursor-pointer"
                  >
                    {t('app.splitHorizontalShort', 'Split Down')}
                  </button>
                </MenuSubContent></MenuSub>
            </div>

            <div className="-mx-1.5 my-1 h-px bg-white/[0.08]" />

            {/* Pin Tab / Copy Tab ID */}
            <button
              type="button"
              onMouseEnter={() => setTabCtxSub(null)}
              {...menuTrigger(() => {
                updateTabMeta(ctxTab.id, { pinned: !ctxPinned });
                setTabCtxMenu(null);
              })}
              className="w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg hover:bg-white/[0.08] text-left cursor-pointer"
            >
              <Pin className="w-3.5 h-3.5 text-[#acacac]" />
              <span>{ctxPinned ? t('app.unpinTab', 'Unpin Tab') : t('app.pinTab', 'Pin Tab')}</span>
            </button>
            <button
              type="button"
              onMouseEnter={() => setTabCtxSub(null)}
              onClick={() => {
                void navigator.clipboard?.writeText(ctxTab.id);
                setTabCtxMenu(null);
              }}
              className="w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg hover:bg-white/[0.08] text-left cursor-pointer"
            >
              <Copy className="w-3.5 h-3.5 text-[#acacac]" />
              <span>{t('app.copyTabId', 'Copy Tab ID')}</span>
            </button>

            <div className="-mx-1.5 my-1 h-px bg-white/[0.08]" />

            {/* Close / Close Others */}
            <button
              type="button"
              onMouseEnter={() => setTabCtxSub(null)}
              onClick={() => {
                setTabCtxMenu(null);
                void requestCloseTab(ctxTab);
              }}
              className="w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg hover:bg-white/[0.08] text-left cursor-pointer"
            >
              <span className="flex items-center gap-2.5">
                <X className="w-3.5 h-3.5 text-[#acacac]" />
                <span>{t('common.close', 'Close')}</span>
              </span>
              <span className="text-[11px] text-[#737373] font-mono">Ctrl+W</span>
            </button>
            {closeableOthers.length > 0 && (
              <button
                type="button"
                onMouseEnter={() => setTabCtxSub(null)}
                onClick={() => {
                  setTabCtxMenu(null);
                  void requestCloseOtherTabs(ctxTab.id);
                }}
                className="w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg hover:bg-white/[0.08] text-left cursor-pointer"
              >
                <XSquare className="w-3.5 h-3.5 text-[#acacac]" />
                <span>{t('app.closeOtherTabs', 'Close Others')}</span>
              </button>
            )}
            {(['left', 'right'] as const).map((side) => <button
              key={side}
              type="button"
              onMouseEnter={() => setTabCtxSub(null)}
              onClick={() => { setTabCtxMenu(null); void requestCloseOtherTabs(ctxTab.id, side); }}
              className="w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg hover:bg-white/[0.08] text-left cursor-pointer"
            >
              <XSquare className="w-3.5 h-3.5 text-[#acacac]" />
              <span>{side === 'left' ? t('app.closeTabsToLeft', 'Close Tabs to the Left') : t('app.closeTabsToRight', 'Close Tabs to the Right')}</span>
            </button>)}

            <div className="-mx-1.5 my-1 h-px bg-white/[0.08]" />

            {/* Change Title */}
            <button
              type="button"
              onMouseEnter={() => setTabCtxSub(null)}
              onClick={() => {
                setTabCtxMenu(null);
                void handleRenameTab(ctxTab);
              }}
              className="w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg hover:bg-white/[0.08] text-left cursor-pointer"
            >
              <Pencil className="w-3.5 h-3.5 text-[#acacac]" />
              <span>{t('app.changeTitle', 'Change Title')}</span>
            </button>

            {/* Tab Color Palette */}
            <div className="px-2.5 pt-1.5 pb-1" onMouseEnter={() => setTabCtxSub(null)}>
              <div className="text-[11px] font-medium text-[#acacac] mb-2">
                {t('app.tabColor', 'Tab Color')}
              </div>
              <div className="flex items-center justify-between gap-1.5">
                <button
                  type="button"
                  title={t('app.clearTabColor', 'No color')}
                  onClick={() => {
                    updateTabMeta(ctxTab.id, { color: undefined });
                    setTabCtxMenu(null);
                  }}
                  className={`w-5 h-5 rounded-full flex items-center justify-center border transition-transform hover:scale-110 cursor-pointer ${
                    !ctxColor ? 'border-[#f0f0f0] text-[#e5e5e5]' : 'border-white/25 text-[#71717a]'
                  }`}
                >
                  <Ban className="w-3 h-3" />
                </button>
                {TAB_COLOR_PALETTE.map((hex) => (
                  <button
                    key={hex}
                    type="button"
                    title={hex}
                    onClick={() => {
                      updateTabMeta(ctxTab.id, { color: hex });
                      setTabCtxMenu(null);
                    }}
                    style={{ backgroundColor: hex }}
                    className={`w-5 h-5 rounded-full transition-transform hover:scale-110 cursor-pointer ${
                      ctxColor === hex ? 'ring-2 ring-white ring-offset-1 ring-offset-[#1c1c1c]' : ''
                    }`}
                  />
                ))}
              </div>
            </div>
          </MenuSurface>
        );
      })()}</RetainedOverlay>

      {/* Mobile Tab Action Bottom Sheet (triggered via long-press on a tab) */}
      <RetainedOverlay>{(() => {
        if (!tabSheet) {
          return <RetainedOverlay>{(false) && <AnimatedBottomSheet open={false} onClose={() => setTabSheet(null)}><></></AnimatedBottomSheet>}</RetainedOverlay>;
        }
        const sheetTab = tabSheet;
        const sheetMeta = tabMeta[sheetTab.id];
        const sheetPinned = Boolean(sheetMeta?.pinned);
        const sheetColor = sheetMeta?.color;
        const closeableOthers = workspaceTabs.filter((other) => other.id !== sheetTab.id && !tabMeta[other.id]?.pinned);
        return (
          <RetainedOverlay>{(Boolean(tabSheet)) && <AnimatedBottomSheet open={Boolean(tabSheet)} onClose={() => setTabSheet(null)} zIndexClass="z-[98] md:hidden">
            <div className="px-4 pb-[max(1rem,env(safe-area-inset-bottom))] text-sm text-[#e5e5e5] select-none">
              <div className="flex items-start justify-between gap-3 pb-3 border-b border-white/[0.08]">
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5 font-semibold text-[#f0f0f0]">
                    {sheetColor && (
                      <span className="w-2.5 h-2.5 rounded-full shrink-0" style={{ backgroundColor: sheetColor }} />
                    )}
                    <span className="truncate">{sheetTab.title}</span>
                  </div>
                  {sheetTab.account_name && (
                    <div className="mt-1 flex items-center gap-1.5 text-xs text-[#acacac]">
                      {resolveTerminalProvider(sheetTab, accountsQ.data?.items) === 'antigravity' ? (
                        <AntigravityIcon className="w-3 h-3 shrink-0" />
                      ) : (
                        <OpenAIIcon className="w-3 h-3 text-[#d4d4d4] shrink-0" />
                      )}
                      <span className="truncate">{sheetTab.account_name}</span>
                    </div>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => setTabSheet(null)}
                  className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-white/[0.06] text-[#d4d4d4] hover:text-[#f0f0f0] active:bg-white/[0.12] transition-colors cursor-pointer"
                >
                  <X className="size-4" />
                </button>
              </div>

              {/* Tab Color Palette */}
              <div className="py-3 border-b border-white/[0.08]">
                <div className="text-xs font-medium text-[#acacac] mb-2.5">
                  {t('app.tabColor', 'Tab Color')}
                </div>
                <div className="flex items-center justify-between gap-1.5">
                  <button
                    type="button"
                    title={t('app.clearTabColor', 'No color')}
                    onClick={() => {
                      updateTabMeta(sheetTab.id, { color: undefined });
                      setTabSheet(null);
                    }}
                    className={`w-6 h-6 rounded-full flex items-center justify-center border ${
                      !sheetColor ? 'border-[#f0f0f0] text-[#d4d4d4]' : 'border-white/25 text-[#737373]'
                    }`}
                  >
                    <Ban className="w-3.5 h-3.5" />
                  </button>
                  {TAB_COLOR_PALETTE.map((hex) => (
                    <button
                      key={hex}
                      type="button"
                      onClick={() => {
                        updateTabMeta(sheetTab.id, { color: hex });
                        setTabSheet(null);
                      }}
                      style={{ backgroundColor: hex }}
                      className={`w-6 h-6 rounded-full ${
                        sheetColor === hex ? 'ring-2 ring-white ring-offset-2 ring-offset-[#1c1c1c]' : ''
                      }`}
                    />
                  ))}
                </div>
              </div>

              {/* Touch-friendly Actions */}
              <div className="pt-1.5 space-y-0.5">
                <button
                  type="button"
                  onClick={() => {
                    updateTabMeta(sheetTab.id, { pinned: !sheetPinned });
                    setTabSheet(null);
                  }}
                  className="w-full min-h-[44px] flex items-center gap-3 px-2 rounded-xl active:bg-white/[0.08] text-left"
                >
                  <Pin className="w-4 h-4 text-[#acacac]" />
                  <span>{sheetPinned ? t('app.unpinTab', 'Unpin Tab') : t('app.pinTab', 'Pin Tab')}</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setTabSheet(null);
                    void handleRenameTab(sheetTab);
                  }}
                  className="w-full min-h-[44px] flex items-center gap-3 px-2 rounded-xl active:bg-white/[0.08] text-left"
                >
                  <Pencil className="w-4 h-4 text-[#acacac]" />
                  <span>{t('app.changeTitle', 'Change Title')}</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    void navigator.clipboard?.writeText(sheetTab.id);
                    setTabSheet(null);
                  }}
                  className="w-full min-h-[44px] flex items-center gap-3 px-2 rounded-xl active:bg-white/[0.08] text-left"
                >
                  <Copy className="w-4 h-4 text-[#acacac]" />
                  <span>{t('app.copyTabId', 'Copy Tab ID')}</span>
                </button>
                <div className="my-1 h-px bg-white/[0.08]" />
                <button
                  type="button"
                  onClick={() => {
                    setTabSheet(null);
                    void requestCloseTab(sheetTab);
                  }}
                  className="w-full min-h-[44px] flex items-center gap-3 px-2 rounded-xl active:bg-white/[0.08] text-rose-400 text-left"
                >
                  <X className="w-4 h-4" />
                  <span>{t('common.close', 'Close')}</span>
                </button>
                {closeableOthers.length > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      setTabSheet(null);
                      void requestCloseOtherTabs(sheetTab.id);
                    }}
                    className="w-full min-h-[44px] flex items-center gap-3 px-2 rounded-xl active:bg-white/[0.08] text-rose-400 text-left"
                  >
                    <XSquare className="w-4 h-4" />
                    <span>{t('app.closeOtherTabs', 'Close Others')}</span>
                  </button>
                )}
              </div>
            </div>
          </AnimatedBottomSheet>}</RetainedOverlay>
        );
      })()}</RetainedOverlay>

      {/* Tako-Style New Workspace (Git Worktree) Composer Modal */}
      <RetainedOverlay>{createWTProjectId && (
        <Suspense fallback={null}>
          <CreateWorktreeModal
            projectId={createWTProjectId}
            projects={projectsQ.data?.items ?? []}
            accounts={accountsQ.data?.items ?? []}
            onClose={() => setCreateWTProjectId(null)}
            onCreated={handleWorkspaceCreated}
          />
        </Suspense>
      )}</RetainedOverlay>

      {/* Initialize the picker once startup settles; retain its closed instance. */}
      <RetainedOverlay>{(resumePickerReady || resumeSessionId) && (
        <Suspense fallback={null}>
          <ResumeAccountModal
            sessionId={resumeSessionId}
            workspaceProjectId={activeProjectId}
            onClose={() => { setResumeSessionId(null); setResumeSleepingId(null); setResumeSleepingScope(null); }}
            onResumed={(t) => {
              wakeWorktree(t.cwd);
              void api.wakeWorkspace(t.cwd).then(() => qc.invalidateQueries({queryKey:['workspace-sleep-states']})).catch(() => {});
              const scope = activeP2PHostId || 'local';
              const record = resumeSleepingId && resumeSleepingScope === scope ? qc.getQueryData<{items:Record<string, import('./api/client').SleepingAgentRecord>}>(['sleeping-agents', scope])?.items[resumeSleepingId] : undefined;
              const peerIds = new Set(record?.panePeers || []);
              const layout = workspaceLayouts[normalizePathKey(t.cwd)];
              const oldTree = layout && bindPaneTabs(reconcilePaneTree(layout.paneTree, layout.splitPaneIds, layout.activeTabId, layout.splitDir), openTabs.filter(tab => pathsMatch(tab.cwd, t.cwd)).map(tab => tab.id));
              const peer = paneLeaves(oldTree).find(leaf => leaf.tabs?.some(id => peerIds.has(id)) || peerIds.has(leaf.tabId));
              const currentlyOpen = [...openTabs.filter(tab => pathsMatch(tab.cwd, t.cwd)).map(tab => tab.id), ...openEditorTabs.filter(tab => pathsMatch(tab.workspaceCwd || tab.cwd, t.cwd)).map(tab => tab.id)];
              const restoredSnapshot = record?.paneTree && resumeSleepingId ? restoreSleepingPaneTree(record.paneTree, resumeSleepingId, t.id, currentlyOpen) : null;
              attachTab(t, Boolean(record?.wasSplit && !peer && oldTree));
              if (restoredSnapshot) updateWorkspaceLayout(normalizePathKey(t.cwd), prev => ({ ...prev, activeTabId: t.id, splitPaneIds: paneLeaves(restoredSnapshot).map(leaf => leaf.tabId), paneTree: restoredSnapshot }));
              else if (peer && oldTree) updateWorkspaceLayout(normalizePathKey(t.cwd), prev => {
                const restored = activatePaneTab(oldTree, t.id, peer.tabId);
                return restored ? { ...prev, activeTabId: t.id, splitPaneIds: paneLeaves(restored).map(leaf => leaf.tabId), paneTree: restored } : prev;
              });
              if (resumeSleepingId && resumeSleepingScope === scope) {
                const records = qc.getQueryData<{items:Record<string, import('./api/client').SleepingAgentRecord>}>(['sleeping-agents', scope])?.items ?? {};
                const patch: Record<string, import('./api/client').SleepingAgentRecord | null> = { [resumeSleepingId]: null };
                for (const [id, other] of Object.entries(records)) {
                  if (id === resumeSleepingId || !pathsMatch(other.cwd, t.cwd) || !other.paneTree) continue;
                  const tree = parsePaneTree(other.paneTree);
                  if (tree && paneLeaves(tree).some(leaf => leaf.tabId === resumeSleepingId || leaf.tabs?.includes(resumeSleepingId))) patch[id] = { ...other, paneTree: replacePaneTabId(tree, resumeSleepingId, t.id), panePeers: other.panePeers?.map(peerId => peerId === resumeSleepingId ? t.id : peerId) };
                }
                void api.patchSleepingAgents(patch).then(() => qc.invalidateQueries({queryKey:['sleeping-agents']})).catch(() => {
                  void showAlert({title:'Session resumed',description:'Could not update the saved pane record. It will remain available until the host can be reached.'});
                });
              }
            }}
          />
        </Suspense>
      )}</RetainedOverlay>

      {/* Instant In-App Folder Picker Modal (works on Desktop Browser & Mobile Remote!) */}
      <RetainedOverlay>{projectPickerOpen && (
        <Suspense fallback={null}>
          <FolderPickerModal
            open={projectPickerOpen}
            title={t('app.selectProjectFolderTitle', 'Select Project / Git Repository Folder')}
            onClose={() => setProjectPickerOpen(false)}
            onSelect={(picked) => {
              void handleAddProject(picked);
            }}
          />
        </Suspense>
      )}</RetainedOverlay>

      {/* Global In-App Confirm / Prompt / Alert Dialog Host */}
      <AppDialogHost />

      {/* Pinned Tab Close Guard Dialog */}
      <RetainedOverlay>{pinnedClosePromptTab && (
        <ModalSurface role="dialog" aria-modal="true" aria-label={t('app.closePinnedTabTitle', 'Close pinned tab?')} className="fixed inset-0 z-[200] flex items-center justify-center tako-backdrop p-4" onClose={() => setPinnedClosePromptTab(null)} onKeyDown={(e) => {
            if (e.key === 'Escape') setPinnedClosePromptTab(null);
          }}>
          <div
            className="w-full max-w-[380px] rounded-[10px] tako-dialog p-5 space-y-3.5"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="space-y-1">
              <h3 className="text-[13.5px] font-semibold text-[#f0f0f0]">
                {t('app.closePinnedTabTitle', 'Close pinned tab?')}
              </h3>
              <p className="text-xs text-[#acacac]">
                {t('app.closePinnedTabDesc', 'This tab is pinned. Are you sure you want to close it?')}
              </p>
            </div>
            {pinnedClosePromptTab.title && (
              <p className="truncate text-xs font-medium text-[#f0f0f0]" title={pinnedClosePromptTab.title}>
                {pinnedClosePromptTab.title}
              </p>
            )}
            <label className="flex items-center gap-2 text-xs text-[#acacac] hover:text-[#d4d4d4] cursor-pointer select-none">
              <input
                type="checkbox"
                checked={dontAskPinnedCloseAgain}
                onChange={(e) => setDontAskPinnedCloseAgain(e.target.checked)}
                className="w-3.5 h-3.5 rounded border-white/20 bg-transparent accent-[#a34848] cursor-pointer"
              />
              <span>{t('app.dontAskPinnedAgain', "Don't ask again for pinned tabs")}</span>
            </label>
            <div className="flex items-center justify-end gap-2 pt-0.5">
              <button
                type="button"
                onClick={() => setPinnedClosePromptTab(null)}
                className="px-3 py-1.5 rounded-lg text-xs font-medium bg-[#171717] hover:bg-white/[0.06] border border-white/[0.12] text-[#e5e5e5] transition-colors cursor-pointer"
              >
                {t('common.cancel', 'Cancel')}
              </button>
              <button
                type="button"
                autoFocus
                onClick={() => {
                  const target = pinnedClosePromptTab;
                  setPinnedClosePromptTab(null);
                  if (dontAskPinnedCloseAgain) {
                    saveSettings({ confirmClosePinnedTab: false });
                  }
                  requestCloseTab(target, { forcePinned: true });
                }}
                className="px-3 py-1.5 rounded-lg text-xs font-medium bg-[#9e4b4b] hover:bg-[#b25555] text-white transition-colors cursor-pointer"
              >
                {t('common.close', 'Close')}
              </button>
            </div>
          </div>
        </ModalSurface>
      )}</RetainedOverlay>

      {/* Stop Running Agent / Command Close Confirmation Dialog */}
      <RetainedOverlay>{closePromptTab && (() => {
        const cmdLower = (closePromptTab.command ?? '').toLowerCase();
        const titleLower = closePromptTab.title.toLowerCase();
        const isAgentTab =
          cmdLower.includes('codex') ||
          titleLower.includes('codex') ||
          cmdLower.includes('agy') ||
          titleLower.includes('agy') ||
          titleLower.includes('antigravity');
        const wsLabel = activeProject?.name || activeWorktreeBranch || '';
        const dialogTitle = isAgentTab
          ? wsLabel
            ? t('app.stopAgentInWorkspaceTitle', 'Stop the agent in “{{name}}”?', { name: wsLabel })
            : t('app.stopThisAgentTitle', 'Stop this agent?')
          : t('app.stopRunningCommandTitle', 'Stop the running command?');

        const optOutCheckbox = (
          <label className="flex items-center gap-2 text-xs text-[#acacac] hover:text-[#d4d4d4] cursor-pointer select-none">
            <input
              type="checkbox"
              checked={dontAskCloseAgain}
              onChange={(e) => setDontAskCloseAgain(e.target.checked)}
              className="w-3.5 h-3.5 rounded border-white/20 bg-transparent accent-[#a34848] cursor-pointer"
            />
            <span>{t('app.dontAskAgain', "Don't ask again")}</span>
          </label>
        );

        return (
          <ModalSurface role="dialog" aria-modal="true" aria-label={dialogTitle} className="fixed inset-0 z-[200] flex items-center justify-center tako-backdrop p-4" onClose={() => setClosePromptTab(null)} onKeyDown={(e) => {
              if (e.key === 'Escape') setClosePromptTab(null);
            }}>
            <div
              className="w-full max-w-[400px] rounded-[12px] tako-dialog p-5 space-y-4"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="space-y-1.5">
                <h3 className="text-[15px] font-semibold tracking-tight text-[#f0f0f0] break-words">
                  {dialogTitle}
                </h3>
                {isAgentTab && (
                  <p className="text-[13px] text-[#acacac]">
                    {t('app.agentWorkStopsDesc', 'Its current work stops and won’t resume.')}
                  </p>
                )}
              </div>

              {isAgentTab && optOutCheckbox}

              <div className="flex items-center justify-between gap-3 pt-1">
                {isAgentTab ? <div /> : optOutCheckbox}

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    autoFocus
                    onClick={() => setClosePromptTab(null)}
                    className="px-3.5 py-1.5 rounded-lg text-xs font-medium bg-[#171717] hover:bg-white/[0.06] border border-white/[0.15] text-[#f0f0f0] focus:outline-none focus-visible:ring-2 focus-visible:ring-white/30 transition-colors cursor-pointer"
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
                    className="px-3.5 py-1.5 rounded-lg text-xs font-medium bg-[#9e4b4b] hover:bg-[#b25555] text-white transition-colors cursor-pointer"
                  >
                    {isAgentTab
                      ? t('app.stopAgentBtn', 'Stop agent')
                      : t('app.stopAndClose', 'Stop and close')}
                  </button>
                </div>
              </div>
            </div>
          </ModalSurface>
        );
      })()}</RetainedOverlay>
    </div>
  );
}
