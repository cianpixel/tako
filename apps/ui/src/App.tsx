import React, { useCallback, useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, TerminalInfo } from './api/client';
import { TerminalView } from './components/TerminalView';
import { HistoryPanel } from './components/HistoryPanel';
import { AccountsPanel } from './components/AccountsPanel';
import { RemotePanel } from './components/RemotePanel';
import { ResumeAccountModal } from './components/ResumeAccountModal';
import { CommandPalette } from './components/CommandPalette';
import { WorkspaceTreePanel } from './components/WorkspaceTreePanel';
import { CreateWorktreeModal } from './components/CreateWorktreeModal';
import { WorkspaceLaunchpad } from './components/WorkspaceLaunchpad';
import { useGlobalEvents } from './hooks/useGlobalEvents';
import {
  ChevronDown,
  Columns2,
  Command,
  ExternalLink,
  Folder,
  GitBranch,
  History,
  Menu,
  Plus,
  Rows2,
  Smartphone,
  Sparkles,
  Terminal as TerminalIcon,
  Users,
  X,
} from 'lucide-react';

type SidebarTab = 'projects' | 'history' | 'accounts' | 'remote';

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
  const [sidebarTab, setSidebarTab] = useState<SidebarTab>('projects');
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [mobileDrawerOpen, setMobileDrawerOpen] = useState(false);
  const [pairCodeInput, setPairCodeInput] = useState('');
  const [pairDeviceName, setPairDeviceName] = useState(() => (/iPhone|iPad|Android/i.test(navigator.userAgent) ? 'My Phone' : 'Remote Browser'));
  const [pairErr, setPairErr] = useState<string | null>(null);
  const [pairBusy, setPairBusy] = useState(false);
  const [activeProjectId, setActiveProjectId] = useState<string | undefined>(() => localStorage.getItem('tako_active_project') || undefined);
  const [activeWorktreePath, setActiveWorktreePath] = useState<string | undefined>(undefined);
  const [activeWorktreeBranch, setActiveWorktreeBranch] = useState<string | undefined>(undefined);
  const [createWTProjectId, setCreateWTProjectId] = useState<string | null>(null);
  const [openTabs, setOpenTabs] = useState<TerminalInfo[]>([]);
  const [activeTabId, setActiveTabId] = useState<string | null>(null);
  const [splitPaneIds, setSplitPaneIds] = useState<string[]>([]);
  const [splitDir, setSplitDir] = useState<'vertical' | 'horizontal'>('vertical');
  const [resumeSessionId, setResumeSessionId] = useState<string | null>(null);
  const [closePromptTab, setClosePromptTab] = useState<TerminalInfo | null>(null);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [codexMenuOpen, setCodexMenuOpen] = useState(false);
  const didInitialRestoreRef = React.useRef(false);

  const healthQ = useQuery({ queryKey: ['health'], queryFn: api.health, refetchInterval: 15000 });
  const projectsQ = useQuery({ queryKey: ['projects'], queryFn: api.listProjects });
  const accountsQ = useQuery({ queryKey: ['accounts'], queryFn: api.listAccounts });
  const terminalsQ = useQuery({ queryKey: ['terminals'], queryFn: api.listTerminals });

  useGlobalEvents(healthQ.isSuccess);

  useEffect(() => {
    if (activeProjectId) {
      localStorage.setItem('tako_active_project', activeProjectId);
    }
  }, [activeProjectId]);

  // Restore running daemon terminals once on initial load (closing desktop/browser never kills them)
  useEffect(() => {
    if (!didInitialRestoreRef.current && terminalsQ.data?.items) {
      didInitialRestoreRef.current = true;
      if (openTabs.length === 0 && terminalsQ.data.items.length > 0) {
        const running = terminalsQ.data.items.filter((t) => t.status === 'running');
        if (running.length > 0) {
          setOpenTabs(running);
          setActiveTabId(running[0].id);
          setSplitPaneIds([running[0].id]);
        }
      }
    }
  }, [terminalsQ.data, openTabs.length]);

  useEffect(() => {
    if (!activeProjectId && projectsQ.data?.items.length) {
      setActiveProjectId(projectsQ.data.items[0].id);
    }
  }, [projectsQ.data, activeProjectId]);

  const activeProject = projectsQ.data?.items.find((p) => p.id === activeProjectId);
  const codexAccounts = accountsQ.data?.items.filter((a) => a.provider === 'codex') ?? [];

  const attachTab = useCallback((term: TerminalInfo, inNewSplit = false) => {
    setOpenTabs((prev) => (prev.some((t) => t.id === term.id) ? prev : [...prev, term]));
    setActiveTabId(term.id);
    setSplitPaneIds((prev) => {
      if (inNewSplit && prev.length < 4 && !prev.includes(term.id)) {
        return [...prev, term.id];
      }
      if (prev.includes(term.id)) return prev;
      if (prev.length === 0) return [term.id];
      // Replace the currently focused pane or single pane
      const next = [...prev];
      const idx = activeTabId ? next.indexOf(activeTabId) : 0;
      next[idx >= 0 ? idx : 0] = term.id;
      return next;
    });
    qc.invalidateQueries({ queryKey: ['terminals'] });
  }, [activeTabId, qc]);

  const handleNewTerminal = useCallback(async (command?: string, accountId?: string, inNewSplit = false, cwdOverride?: string, projectOverride?: string) => {
    const term = await api.createTerminal({
      project_id: projectOverride ?? activeProjectId,
      account_id: accountId,
      command,
      cwd: cwdOverride ?? activeWorktreePath,
      title: command ? 'codex' : undefined,
    });
    attachTab(term, inNewSplit);
    setMobileDrawerOpen(false);
  }, [activeProjectId, activeWorktreePath, attachTab]);

  const handleSplit = useCallback(async (dir: 'vertical' | 'horizontal') => {
    setSplitDir(dir);
    if (splitPaneIds.length >= 4) return;
    await handleNewTerminal(undefined, undefined, true);
  }, [splitPaneIds.length, handleNewTerminal]);

  const handleSelectTab = (tabId: string) => {
    setActiveTabId(tabId);
    setSplitPaneIds((prev) => {
      if (prev.includes(tabId)) return prev;
      if (prev.length <= 1) return [tabId];
      const next = [...prev];
      const idx = activeTabId ? next.indexOf(activeTabId) : 0;
      next[idx >= 0 ? idx : 0] = tabId;
      return next;
    });
  };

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
    setActiveProjectId(prj.id);
    setActiveWorktreePath(prj.display_path);
    setActiveWorktreeBranch(prj.git_branch);
    qc.invalidateQueries({ queryKey: ['projects'] });
  };

  const handleRenameTab = async (tab: TerminalInfo) => {
    const next = prompt('Đổi tên tab terminal:', tab.title);
    if (!next || !next.trim() || next.trim() === tab.title) return;
    const updated = await api.renameTerminal(tab.id, next.trim());
    setOpenTabs((prev) => prev.map((t) => (t.id === tab.id ? { ...t, title: updated.title } : t)));
  };

  const handleNativeFolderPick = async () => {
    const picked = await window.go?.main?.App?.PickFolder?.();
    if (picked) {
      await handleAddProject(picked);
    }
  };

  const handleOpenExternal = useCallback(async () => {
    await api.openExternalTerminal(activeProject?.display_path, activeProject?.default_codex_account_id ?? undefined);
  }, [activeProject]);

  const handleStopDaemon = useCallback(async () => {
    if (!confirm('Dừng Go Daemon sẽ kết thúc TOÀN BỘ terminal đang chạy nền. Bạn có chắc chắn muốn dừng?')) return;
    await api.stopDaemon();
    qc.invalidateQueries({ queryKey: ['health'] });
  }, [qc]);

  const detachTabFromUI = useCallback((id: string) => {
    setOpenTabs((prevTabs) => {
      const nextTabs = prevTabs.filter((t) => t.id !== id);
      const fallbackId = nextTabs[nextTabs.length - 1]?.id ?? null;

      setSplitPaneIds((prevPanes) => {
        const validIds = new Set(nextTabs.map((t) => t.id));
        const filtered = prevPanes.filter((pid) => pid !== id && validIds.has(pid));
        if (filtered.length === 0 && fallbackId) {
          return [fallbackId];
        }
        return filtered;
      });

      setActiveTabId((prevActive) => {
        if (!fallbackId) return null;
        if (!prevActive || prevActive === id || !nextTabs.some((t) => t.id === prevActive)) {
          return fallbackId;
        }
        return prevActive;
      });

      return nextTabs;
    });
    setClosePromptTab(null);
  }, []);

  const requestCloseTab = useCallback((tab: TerminalInfo) => {
    if (tab.status === 'running') {
      setClosePromptTab(tab);
      return;
    }
    detachTabFromUI(tab.id);
  }, [detachTabFromUI]);

  const killAndCloseTab = useCallback(async (id: string) => {
    setClosePromptTab(null);
    try {
      await api.killTerminal(id);
    } catch {
      // Proceed with UI detach even if process already exited
    }
    detachTabFromUI(id);
    qc.invalidateQueries({ queryKey: ['terminals'] });
  }, [detachTabFromUI, qc]);

  // Global keyboard shortcuts with strict pass-through (never intercept Ctrl+C, Ctrl+R, Tab, Esc, etc.)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.ctrlKey && e.shiftKey && !e.altKey) {
        const k = e.key.toLowerCase();
        if (k === 'p') {
          e.preventDefault();
          setPaletteOpen((v) => !v);
        } else if (k === 't') {
          e.preventDefault();
          handleNewTerminal();
        } else if (k === 'k') {
          e.preventDefault();
          handleNewTerminal('codex');
        } else if (k === 'h') {
          e.preventDefault();
          setSidebarOpen(true);
          setSidebarTab('history');
        } else if (k === 'w' && activeTabId) {
          e.preventDefault();
          const tab = openTabs.find((t) => t.id === activeTabId);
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
        if (openTabs[idx]) {
          e.preventDefault();
          handleSelectTab(openTabs[idx].id);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeTabId, openTabs, handleNewTerminal, handleSplit, requestCloseTab]);

  const handleCompletePair = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pairCodeInput.trim()) return;
    setPairBusy(true);
    setPairErr(null);
    try {
      await api.completePairing(pairCodeInput.trim(), pairDeviceName.trim() || 'Mobile Device');
      window.location.reload();
    } catch (err: any) {
      setPairErr(err.message || 'Pairing thất bại');
    } finally {
      setPairBusy(false);
    }
  };

  const unauthorized = (healthQ.error as any)?.status === 401;
  if (unauthorized) {
    return (
      <div className="h-full flex items-center justify-center bg-zinc-950 p-6">
        <div className="w-full max-w-md rounded-xl border border-zinc-800 bg-zinc-900 p-6 space-y-5">
          <div className="text-center space-y-1">
            <h1 className="text-lg font-semibold text-zinc-100">Kết nối tới Tako Daemon</h1>
            <p className="text-xs text-zinc-400">
              Nhập mã Pairing 6 số từ máy tính (Mobile Remote), hoặc chạy <code className="text-emerald-400">tako ui</code> nếu đang mở cục bộ.
            </p>
          </div>

          <form onSubmit={handleCompletePair} className="space-y-3">
            <div>
              <label className="block text-xs text-zinc-400 mb-1">Mã Pairing 6 số</label>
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
              <label className="block text-xs text-zinc-400 mb-1">Tên thiết bị</label>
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
              {pairBusy ? 'Đang ghép nối...' : 'Ghép nối & Mở Terminal'}
            </button>
          </form>

          <div className="pt-3 border-t border-zinc-800 text-center space-y-1.5">
            <div className="text-[11px] text-zinc-500">Đang ở trên máy tính chạy daemon?</div>
            <pre className="p-2 rounded-lg bg-zinc-950 border border-zinc-800 text-emerald-400 font-mono text-xs">tako ui</pre>
          </div>
        </div>
      </div>
    );
  }

  const openTabIdSet = new Set(openTabs.map((t) => t.id));
  const validSplitPanes = splitPaneIds.filter((id) => openTabIdSet.has(id));
  const fallbackTabId =
    activeTabId && openTabIdSet.has(activeTabId)
      ? activeTabId
      : openTabs[openTabs.length - 1]?.id ?? null;
  const visiblePanes =
    validSplitPanes.length > 0 ? validSplitPanes : fallbackTabId ? [fallbackTabId] : [];
  const hasNativePicker = !!window.go?.main?.App?.PickFolder;

  return (
    <div className="h-full flex flex-col bg-zinc-950 text-zinc-100">
      {/* Top Bar */}
      <header className="h-11 shrink-0 flex items-center justify-between px-2.5 md:px-3 border-b border-zinc-800 bg-zinc-900/80 gap-2 overflow-hidden">
        <div className="flex items-center gap-1.5 md:gap-2 min-w-0 flex-1">
          <button
            onClick={() => setMobileDrawerOpen(true)}
            title="Menu (Workspaces, History, Accounts, Remote)"
            className="md:hidden p-1.5 -ml-1 rounded-md text-zinc-300 hover:bg-zinc-800 shrink-0"
          >
            <Menu className="w-4 h-4" />
          </button>
          <span className="font-bold tracking-tight text-emerald-400 text-sm shrink-0">TAKO</span>
          <span className="text-zinc-700 shrink-0">/</span>
          <select
            value={activeProjectId ?? ''}
            onChange={(e) => setActiveProjectId(e.target.value || undefined)}
            className="bg-zinc-950 border border-zinc-800 rounded-md px-2 py-1 text-xs text-zinc-200 min-w-0 flex-1 max-w-44 truncate"
          >
            <option value="">(Project)</option>
            {projectsQ.data?.items.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>

          {activeProject && (
            <div className="hidden md:flex items-center gap-1.5 text-xs shrink-0">
              <span className="text-zinc-500">WS Acc:</span>
              <select
                value={activeProject.default_codex_account_id ?? ''}
                onChange={(e) => handleWorkspaceDefaultAccountChange(e.target.value)}
                title="Account Codex mặc định cho Workspace này (áp dụng cho terminal mới)"
                className="bg-zinc-950 border border-violet-500/40 rounded-md px-2 py-1 text-xs text-violet-200"
              >
                <option value="">(Theo mặc định chung)</option>
                {codexAccounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.display_name}
                  </option>
                ))}
              </select>
            </div>
          )}
        </div>

        <div className="flex items-center gap-1 md:gap-1.5 shrink-0">
          <button
            onClick={() => setPaletteOpen(true)}
            title="Command Palette (Ctrl+Shift+P)"
            className="hidden md:flex items-center gap-1 px-2 py-1 rounded-md text-xs bg-zinc-950 border border-zinc-800 text-zinc-400 hover:text-zinc-200 cursor-pointer"
          >
            <Command className="w-3 h-3" /> <span className="text-[10px]">Ctrl+Shift+P</span>
          </button>

          <button
            onClick={() => handleSplit('vertical')}
            title="Split dọc (Ctrl+Shift+\)"
            className="hidden md:inline-flex p-1.5 rounded-md text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 cursor-pointer"
          >
            <Columns2 className="w-3.5 h-3.5" />
          </button>
          <button
            onClick={() => handleSplit('horizontal')}
            title="Split ngang (Ctrl+Shift+-)"
            className="hidden md:inline-flex p-1.5 rounded-md text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 cursor-pointer"
          >
            <Rows2 className="w-3.5 h-3.5" />
          </button>
          <button
            onClick={handleOpenExternal}
            title="Mở trong Windows Terminal bên ngoài"
            className="hidden md:inline-flex p-1.5 rounded-md text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 cursor-pointer"
          >
            <ExternalLink className="w-3.5 h-3.5" />
          </button>

          <button
            onClick={() => handleNewTerminal()}
            className="px-2 md:px-2.5 py-1 rounded-md text-xs bg-zinc-800 hover:bg-zinc-700 text-zinc-200 flex items-center gap-1 whitespace-nowrap cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" /> <span className="hidden sm:inline">Shell</span>
          </button>

          {/* Start Codex Split Button (Default WS Account + Dropdown for any Account) */}
          <div className="relative flex items-center shrink-0">
            <button
              onClick={() => handleNewTerminal('codex')}
              className="px-2 md:px-2.5 py-1 rounded-l-md text-xs bg-emerald-600 hover:bg-emerald-500 text-white font-medium flex items-center gap-1 whitespace-nowrap cursor-pointer"
            >
              <Sparkles className="w-3.5 h-3.5" /> <span className="hidden sm:inline">Start</span> Codex
            </button>
            <button
              onClick={() => setCodexMenuOpen((v) => !v)}
              className="px-1.5 py-1 rounded-r-md text-xs bg-emerald-700 hover:bg-emerald-600 text-white border-l border-emerald-500/40 cursor-pointer"
              title="Chọn Codex account cụ thể"
            >
              <ChevronDown className="w-3.5 h-3.5" />
            </button>
            {codexMenuOpen && (
              <div
                className="absolute right-0 top-9 z-40 w-56 rounded-lg border border-zinc-800 bg-zinc-900 shadow-xl p-1 text-xs"
                onMouseLeave={() => setCodexMenuOpen(false)}
              >
                <div className="px-2 py-1 text-[10px] text-zinc-500 uppercase">Chạy Codex với Account</div>
                {codexAccounts.map((acc) => (
                  <button
                    key={acc.id}
                    onClick={() => {
                      setCodexMenuOpen(false);
                      handleNewTerminal('codex', acc.id);
                    }}
                    className="w-full text-left px-2 py-1.5 rounded hover:bg-zinc-800 flex items-center justify-between cursor-pointer"
                  >
                    <span className="truncate">{acc.display_name}</span>
                    {activeProject?.default_codex_account_id === acc.id && (
                      <span className="text-[9px] px-1 rounded bg-violet-500/20 text-violet-300">WS</span>
                    )}
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      </header>

      {/* Main Content */}
      <div className="flex-1 min-h-0 flex">
        {/* Activity Rail (Desktop only; mobile uses Bottom Navigation Bar for full terminal width) */}
        <aside className="hidden md:flex w-11 shrink-0 border-r border-zinc-800 bg-zinc-950 flex-col items-center py-2 gap-2">
          <button
            onClick={() => {
              if (sidebarTab === 'projects' && sidebarOpen) setSidebarOpen(false);
              else {
                setSidebarTab('projects');
                setSidebarOpen(true);
              }
            }}
            title="Projects & Terminals"
            className={`p-2 rounded-lg cursor-pointer ${sidebarOpen && sidebarTab === 'projects' ? 'bg-zinc-800 text-emerald-400' : 'text-zinc-500 hover:text-zinc-200'}`}
          >
            <Folder className="w-4 h-4" />
          </button>
          <button
            onClick={() => {
              if (sidebarTab === 'history' && sidebarOpen) setSidebarOpen(false);
              else {
                setSidebarTab('history');
                setSidebarOpen(true);
              }
            }}
            title="Native History (Ctrl+Shift+H)"
            className={`p-2 rounded-lg cursor-pointer ${sidebarOpen && sidebarTab === 'history' ? 'bg-zinc-800 text-emerald-400' : 'text-zinc-500 hover:text-zinc-200'}`}
          >
            <History className="w-4 h-4" />
          </button>
          <button
            onClick={() => {
              if (sidebarTab === 'accounts' && sidebarOpen) setSidebarOpen(false);
              else {
                setSidebarTab('accounts');
                setSidebarOpen(true);
              }
            }}
            title="Accounts"
            className={`p-2 rounded-lg cursor-pointer ${sidebarOpen && sidebarTab === 'accounts' ? 'bg-zinc-800 text-emerald-400' : 'text-zinc-500 hover:text-zinc-200'}`}
          >
            <Users className="w-4 h-4" />
          </button>
          <button
            onClick={() => {
              if (sidebarTab === 'remote' && sidebarOpen) setSidebarOpen(false);
              else {
                setSidebarTab('remote');
                setSidebarOpen(true);
              }
            }}
            title="Mobile Remote & Pairing"
            className={`p-2 rounded-lg cursor-pointer ${sidebarOpen && sidebarTab === 'remote' ? 'bg-zinc-800 text-emerald-400' : 'text-zinc-500 hover:text-zinc-200'}`}
          >
            <Smartphone className="w-4 h-4" />
          </button>
        </aside>

        {/* Left Sidebar (Desktop only; mobile uses slide-over Drawer so terminal layout never shifts) */}
        {sidebarOpen && (
          <div className="hidden md:flex md:w-72 md:shrink-0 border-r border-zinc-800 bg-zinc-900/40 flex-col min-h-0">
            {sidebarTab === 'history' && (
              <HistoryPanel activeProjectId={activeProjectId} onRequestResume={(sid) => setResumeSessionId(sid)} />
            )}
            {sidebarTab === 'accounts' && <AccountsPanel onOpenTerminal={(t) => attachTab(t)} />}
            {sidebarTab === 'remote' && <RemotePanel />}
            {sidebarTab === 'projects' && (
              <WorkspaceTreePanel
                projects={projectsQ.data?.items ?? []}
                activeProjectId={activeProjectId}
                activeWorktreePath={activeWorktreePath}
                terminals={terminalsQ.data?.items ?? []}
                hasNativePicker={hasNativePicker}
                onSelectWorktree={(pid, wtPath, branch) => {
                  setActiveProjectId(pid);
                  setActiveWorktreePath(wtPath);
                  setActiveWorktreeBranch(branch);
                }}
                onRequestCreateWorktree={(pid) => setCreateWTProjectId(pid)}
                onQuickStartCodex={(pid, cwd) => handleNewTerminal('codex', undefined, false, cwd, pid)}
                onAttachTerminal={(t) => attachTab(t)}
                onKillTerminal={killAndCloseTab}
                onAddProject={handleAddProject}
                onNativePickFolder={handleNativeFolderPick}
              />
            )}
          </div>
        )}

        {/* Center Terminal Stage (Always 100% height on Mobile, no Bottom Nav mount/unmount race) */}
        <main className="flex-1 min-w-0 flex flex-col bg-zinc-950">
          {/* Tab Bar */}
          <div className="h-9 shrink-0 flex items-center gap-1 px-2 border-b border-zinc-800 bg-zinc-900/50 overflow-x-auto">
            {openTabs.map((tab) => {
              const inSplit = visiblePanes.includes(tab.id);
              return (
                <div
                  key={tab.id}
                  onClick={() => handleSelectTab(tab.id)}
                  onDoubleClick={() => handleRenameTab(tab)}
                  title="Double-click để đổi tên tab"
                  className={`group flex items-center gap-1.5 px-2.5 py-1 rounded-t-md text-xs cursor-pointer border-b-2 shrink-0 ${
                    tab.id === activeTabId
                      ? 'bg-zinc-950 text-zinc-100 border-emerald-500'
                      : inSplit
                        ? 'bg-zinc-900/70 text-zinc-200 border-sky-500/50'
                        : 'text-zinc-400 hover:text-zinc-200 border-transparent'
                  }`}
                >
                  <TerminalIcon className="w-3 h-3 text-emerald-400" />
                  <span className="max-w-36 truncate">{tab.title}</span>
                  {tab.account_name && (
                    <span className="px-1 py-0.2 rounded bg-sky-500/15 text-sky-300 text-[10px]">{tab.account_name}</span>
                  )}
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      requestCloseTab(tab);
                    }}
                    className="p-0.5 rounded hover:bg-zinc-800 text-zinc-500 hover:text-zinc-200"
                  >
                    <X className="w-3 h-3" />
                  </button>
                </div>
              );
            })}
            <button
              onClick={() => handleNewTerminal()}
              title="New Shell Terminal (Ctrl+Shift+T)"
              className="p-1 text-zinc-500 hover:text-zinc-200 rounded cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
            </button>
          </div>

          {/* Terminal Canvas / Split Pane Container / Workspace Launchpad */}
          <div className="flex-1 min-h-0 relative">
            {openTabs.length === 0 ? (
              <WorkspaceLaunchpad
                project={activeProject}
                worktreePath={activeWorktreePath}
                worktreeBranch={activeWorktreeBranch}
                workspaceAccountName={codexAccounts.find((a) => a.id === activeProject?.default_codex_account_id)?.display_name}
                onNewShell={() => handleNewTerminal()}
                onStartCodex={() => handleNewTerminal('codex')}
                onCreateWorktree={() => activeProjectId && setCreateWTProjectId(activeProjectId)}
                onResumeSession={(sid) => setResumeSessionId(sid)}
              />
            ) : (
              <div
                className={`h-full w-full flex ${splitDir === 'vertical' ? 'flex-row' : 'flex-col'} gap-px bg-zinc-800`}
              >
                {openTabs.map((tab) => {
                  const isVisible = visiblePanes.includes(tab.id);
                  const isFocused = tab.id === activeTabId;
                  return (
                    <div
                      key={tab.id}
                      onMouseDown={() => setActiveTabId(tab.id)}
                      style={{ display: isVisible ? 'flex' : 'none' }}
                      className={`flex-1 min-w-0 min-h-0 flex-col bg-zinc-950 ${
                        visiblePanes.length > 1 && isFocused ? 'ring-1 ring-inset ring-emerald-500/60' : ''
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
            )}
          </div>
        </main>
      </div>

      {/* Mobile Slide-Over Drawer (replaces Bottom Nav so keyboard toggle never shifts layout) */}
      {mobileDrawerOpen && (
        <div className="md:hidden fixed inset-0 z-50 flex bg-black/70 backdrop-blur-xs" onClick={() => setMobileDrawerOpen(false)}>
          <div
            className="w-[85vw] max-w-xs h-full bg-zinc-900 border-r border-zinc-800 flex flex-col shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between px-3 py-2.5 border-b border-zinc-800">
              <div className="flex gap-1 text-[11px]">
                {(
                  [
                    { id: 'projects', label: 'Projects' },
                    { id: 'history', label: 'History' },
                    { id: 'accounts', label: 'Acc' },
                    { id: 'remote', label: 'Remote' },
                  ] as { id: SidebarTab; label: string }[]
                ).map((t) => (
                  <button
                    key={t.id}
                    onClick={() => setSidebarTab(t.id)}
                    className={`px-2 py-1 rounded-md font-medium ${
                      sidebarTab === t.id ? 'bg-emerald-600 text-white' : 'text-zinc-400'
                    }`}
                  >
                    {t.label}
                  </button>
                ))}
              </div>
              <button onClick={() => setMobileDrawerOpen(false)} className="p-1 text-zinc-400">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="flex-1 min-h-0">
              {sidebarTab === 'projects' && (
                <WorkspaceTreePanel
                  projects={projectsQ.data?.items ?? []}
                  activeProjectId={activeProjectId}
                  activeWorktreePath={activeWorktreePath}
                  terminals={terminalsQ.data?.items ?? []}
                  hasNativePicker={hasNativePicker}
                  onSelectWorktree={(pid, wtPath, branch) => {
                    setActiveProjectId(pid);
                    setActiveWorktreePath(wtPath);
                    setActiveWorktreeBranch(branch);
                  }}
                  onRequestCreateWorktree={(pid) => {
                    setMobileDrawerOpen(false);
                    setCreateWTProjectId(pid);
                  }}
                  onQuickStartCodex={(pid, cwd) => handleNewTerminal('codex', undefined, false, cwd, pid)}
                  onAttachTerminal={(t) => {
                    attachTab(t);
                    setMobileDrawerOpen(false);
                  }}
                  onKillTerminal={killAndCloseTab}
                  onAddProject={handleAddProject}
                  onNativePickFolder={handleNativeFolderPick}
                />
              )}
              {sidebarTab === 'history' && (
                <HistoryPanel
                  activeProjectId={activeProjectId}
                  onRequestResume={(sid) => {
                    setMobileDrawerOpen(false);
                    setResumeSessionId(sid);
                  }}
                />
              )}
              {sidebarTab === 'accounts' && (
                <AccountsPanel
                  onOpenTerminal={(t) => {
                    attachTab(t);
                    setMobileDrawerOpen(false);
                  }}
                />
              )}
              {sidebarTab === 'remote' && <RemotePanel />}
            </div>
          </div>
        </div>
      )}

      {/* Bottom Status Bar (Desktop) */}
      <footer className="hidden md:flex h-6 shrink-0 items-center justify-between px-3 border-t border-zinc-800 bg-zinc-900 text-[11px] text-zinc-400">
        <div className="flex items-center gap-3">
          <span className="flex items-center gap-1.5">
            <span className={`w-2 h-2 rounded-full ${healthQ.isSuccess ? 'bg-emerald-400' : 'bg-red-500'}`} />
            Daemon {healthQ.data ? `v${healthQ.data.version}` : 'Offline'}
          </span>
          {activeProject && (
            <span className="hidden sm:inline font-mono text-zinc-500 truncate max-w-md">{activeProject.display_path}</span>
          )}
          {activeProject?.git_branch && (
            <span className="flex items-center gap-1 text-zinc-300">
              <GitBranch className="w-3 h-3" /> {activeProject.git_branch}
              {activeProject.git_dirty ? '*' : ''}
            </span>
          )}
        </div>
        <div className="flex items-center gap-3">
          {visiblePanes.length > 1 && (
            <button
              onClick={() => activeTabId && setSplitPaneIds([activeTabId])}
              className="text-sky-400 hover:text-sky-300 cursor-pointer"
            >
              Unsplit ({visiblePanes.length} panes)
            </button>
          )}
          <span>Terminals: {openTabs.length}</span>
        </div>
      </footer>

      {/* Command Palette (Ctrl+Shift+P) */}
      <CommandPalette
        open={paletteOpen}
        onClose={() => setPaletteOpen(false)}
        projects={projectsQ.data?.items ?? []}
        accounts={accountsQ.data?.items ?? []}
        onSelectProject={(id) => setActiveProjectId(id)}
        onNewShell={() => handleNewTerminal()}
        onStartCodex={(accId) => handleNewTerminal('codex', accId)}
        onSplit={handleSplit}
        onOpenExternal={handleOpenExternal}
        onSwitchSidebar={(t) => {
          setSidebarOpen(true);
          setSidebarTab(t);
        }}
        onStopDaemon={handleStopDaemon}
      />

      {/* Create Git Worktree Modal */}
      <CreateWorktreeModal
        projectId={createWTProjectId}
        projectName={projectsQ.data?.items.find((p) => p.id === createWTProjectId)?.name}
        onClose={() => setCreateWTProjectId(null)}
        onCreated={(wt, launchCodex) => {
          if (createWTProjectId) {
            setActiveProjectId(createWTProjectId);
            setActiveWorktreePath(wt.path);
            setActiveWorktreeBranch(wt.branch);
            if (launchCodex) {
              handleNewTerminal('codex', undefined, false, wt.path, createWTProjectId);
            }
          }
        }}
      />

      {/* Resume Account Picker Modal */}
      <ResumeAccountModal
        sessionId={resumeSessionId}
        workspaceProjectId={activeProjectId}
        onClose={() => setResumeSessionId(null)}
        onResumed={(t) => attachTab(t)}
      />

      {/* Close Running Terminal Prompt (Detach vs Kill) */}
      {closePromptTab && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
          <div className="w-full max-w-sm rounded-xl border border-zinc-800 bg-zinc-900 p-5 space-y-4">
            <h3 className="text-sm font-semibold text-zinc-100">Đóng tab "{closePromptTab.title}"?</h3>
            <p className="text-xs text-zinc-400">
              Tiến trình terminal vẫn đang chạy trên Go daemon. Bạn muốn chỉ ẩn tab hay dừng hẳn tiến trình?
            </p>
            <div className="flex flex-col gap-2">
              <button
                onClick={() => detachTabFromUI(closePromptTab.id)}
                className="w-full py-2 rounded-lg text-xs bg-zinc-800 hover:bg-zinc-700 text-zinc-100 font-medium cursor-pointer"
              >
                Đóng tab (Giữ tiến trình chạy nền)
              </button>
              <button
                onClick={() => killAndCloseTab(closePromptTab.id)}
                className="w-full py-2 rounded-lg text-xs bg-red-600 hover:bg-red-500 text-white font-medium cursor-pointer"
              >
                Dừng hẳn tiến trình (Kill Job Object)
              </button>
              <button
                onClick={() => setClosePromptTab(null)}
                className="w-full py-1.5 rounded-lg text-xs text-zinc-400 hover:text-zinc-200 cursor-pointer"
              >
                Hủy
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
