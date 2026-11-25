import React, { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, Project, TerminalInfo, Worktree } from '../api/client';
import { pathsMatch } from '../utils/workspaceNames';
import {
  ChevronDown,
  ChevronRight,
  Folder,
  FolderOpen,
  GitBranch,
  Pin,
  Plus,
  Search,
  Settings,
  Smartphone,
  Sparkles,
  Terminal as TerminalIcon,
  Trash2,
  Users,
} from 'lucide-react';

interface WorkspaceTreePanelProps {
  projects: Project[];
  activeProjectId?: string;
  activeWorktreePath?: string;
  openTabIds: Set<string>;
  terminals: TerminalInfo[];
  hasNativePicker: boolean;
  onSelectWorktree: (projectId: string, worktreePath: string, branch?: string) => void;
  onRequestCreateWorktree: (projectId: string) => void;
  onQuickCreateWorkspace: (projectId: string) => Promise<void>;
  onQuickStartCodex: (projectId: string, cwd: string, branch?: string) => void;
  onQuickStartShell: (projectId: string, cwd: string, branch?: string) => void;
  onAttachTerminal: (term: TerminalInfo) => void;
  onKillTerminal: (id: string) => void;
  onAddProject: (path: string) => Promise<void>;
  onNativePickFolder: () => Promise<void>;
  onOpenSettings: (tab?: 'general' | 'terminal' | 'accounts' | 'remote' | 'shortcuts' | 'daemon') => void;
}

const ProjectWorkspacesGroup: React.FC<{
  project: Project;
  isActiveProject: boolean;
  activeWorktreePath?: string;
  filterQuery: string;
  terminals: TerminalInfo[];
  onSelectWorktree: (projectId: string, wtPath: string, branch?: string) => void;
  onRequestCreateWorktree: (projectId: string) => void;
  onQuickCreateWorkspace: (projectId: string) => Promise<void>;
  onQuickStartCodex: (projectId: string, cwd: string, branch?: string) => void;
  onQuickStartShell: (projectId: string, cwd: string, branch?: string) => void;
}> = ({
  project,
  isActiveProject,
  activeWorktreePath,
  filterQuery,
  terminals,
  onSelectWorktree,
  onRequestCreateWorktree,
  onQuickCreateWorkspace,
  onQuickStartCodex,
  onQuickStartShell,
}) => {
  const qc = useQueryClient();
  const [expanded, setExpanded] = useState(true);
  const [quickBusy, setQuickBusy] = useState(false);

  const wtQ = useQuery({
    queryKey: ['worktrees', project.id],
    queryFn: () => api.listWorktrees(project.id),
  });

  const rawWorktrees = wtQ.data?.items ?? [];
  const q = filterQuery.trim().toLowerCase();
  const projectMatches = !q || project.name.toLowerCase().includes(q);
  const worktrees = !q || projectMatches
    ? rawWorktrees
    : rawWorktrees.filter(
        (wt) =>
          (wt.branch && wt.branch.toLowerCase().includes(q)) ||
          (wt.name && wt.name.toLowerCase().includes(q)),
      );

  if (q && !projectMatches && worktrees.length === 0) {
    return null;
  }

  const handleRemoveWT = async (e: React.MouseEvent, wt: Worktree) => {
    e.stopPropagation();
    const wtRunning = terminals.filter((t) => t.status === 'running' && pathsMatch(t.cwd, wt.path));
    const msg =
      wtRunning.length > 0
        ? `Workspace "${wt.branch || wt.name}" đang có ${wtRunning.length} terminal đang chạy. Xóa worktree và đóng các terminal này?`
        : `Xóa Workspace (Worktree) nhánh "${wt.branch || wt.name}" tại ${wt.path}?`;
    if (!confirm(msg)) return;
    try {
      for (const t of wtRunning) {
        await api.killTerminal(t.id).catch(() => {});
      }
      await api.removeWorktree(project.id, wt.path, false);
      qc.invalidateQueries({ queryKey: ['worktrees', project.id] });
      qc.invalidateQueries({ queryKey: ['terminals'] });
      if (pathsMatch(activeWorktreePath, wt.path)) {
        onSelectWorktree(project.id, project.display_path, project.git_branch);
      }
    } catch (err: any) {
      if (err.code === 'WORKTREE_DIRTY') {
        if (confirm('Worktree có file chưa commit. Bạn có chắc muốn Force Remove?')) {
          await api.removeWorktree(project.id, wt.path, true);
          qc.invalidateQueries({ queryKey: ['worktrees', project.id] });
          if (pathsMatch(activeWorktreePath, wt.path)) {
            onSelectWorktree(project.id, project.display_path, project.git_branch);
          }
        }
      } else {
        alert(err.message);
      }
    }
  };

  return (
    <div className="space-y-1">
      {/* Orca-Style Minimal Project Section Header */}
      <div
        onClick={() => setExpanded((v) => !v)}
        className="group flex items-center justify-between gap-1.5 px-2 py-1 rounded-md cursor-pointer text-zinc-400 hover:text-zinc-200 hover:bg-zinc-900/60 transition-colors"
      >
        <div className="flex items-center gap-1.5 min-w-0">
          <Folder className={`w-3.5 h-3.5 shrink-0 ${isActiveProject ? 'text-zinc-200' : 'text-zinc-500'}`} />
          <span className={`font-medium truncate text-xs ${isActiveProject ? 'text-zinc-100' : 'text-zinc-300'}`}>
            {project.name}
          </span>
        </div>

        <div className="flex items-center gap-0.5 shrink-0">
          <button
            onClick={async (e) => {
              e.stopPropagation();
              if (e.shiftKey) {
                setQuickBusy(true);
                try {
                  await onQuickCreateWorkspace(project.id);
                } finally {
                  setQuickBusy(false);
                }
              } else {
                onRequestCreateWorktree(project.id);
              }
            }}
            disabled={quickBusy}
            title="New Workspace in this Project (Shift+Click để tạo nhanh 1-click kèm Codex)"
            className="opacity-0 group-hover:opacity-100 p-1 rounded hover:bg-zinc-800 text-zinc-400 hover:text-zinc-100 transition-opacity cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
          </button>
          <span className="p-0.5 text-zinc-500">
            {expanded ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
          </span>
        </div>
      </div>

      {/* Orca-Style 3-Line Workspace Cards */}
      {expanded && (
        <div className="space-y-1.5 pl-1 pr-0.5">
          {worktrees.map((wt) => {
            const isSelected =
              isActiveProject &&
              (pathsMatch(wt.path, activeWorktreePath) || (!activeWorktreePath && wt.is_main));
            const wtTerminals = terminals.filter((t) => pathsMatch(t.cwd, wt.path));
            const runningTerms = wtTerminals.filter((t) => t.status === 'running');
            const latestTerm = runningTerms[runningTerms.length - 1] ?? wtTerminals[wtTerminals.length - 1];
            const isCodexActive = runningTerms.some(
              (t) => t.command?.includes('codex') || t.title.toLowerCase().includes('codex'),
            );

            return (
              <div
                key={wt.path}
                onClick={() => onSelectWorktree(project.id, wt.path, wt.branch)}
                className={`group relative flex flex-col gap-1 px-2.5 py-2 rounded-lg cursor-pointer transition-all border ${
                  isSelected
                    ? 'bg-zinc-800/85 border-zinc-700/90 text-zinc-100 shadow-sm'
                    : 'bg-zinc-900/35 border-zinc-800/40 text-zinc-300 hover:bg-zinc-900/80 hover:border-zinc-800'
                }`}
              >
                {/* Line 1: Status Dot + Workspace Name + "primary" badge + hover actions */}
                <div className="flex items-center justify-between gap-1.5">
                  <div className="flex items-center gap-2 min-w-0">
                    <span
                      className={`w-2 h-2 rounded-full shrink-0 ${
                        runningTerms.length > 0
                          ? isCodexActive
                            ? 'bg-emerald-400 shadow-[0_0_6px_rgba(52,211,153,0.6)]'
                            : 'bg-sky-400'
                          : isSelected
                            ? 'bg-emerald-500/70'
                            : 'bg-zinc-700'
                      }`}
                    />
                    <span className="truncate font-semibold text-xs text-zinc-100">
                      {wt.is_main ? project.name : wt.name || wt.branch}
                    </span>
                    {wt.is_main && (
                      <span className="text-[10px] px-1.5 py-0.2 rounded bg-zinc-800 text-zinc-400 border border-zinc-700/60 font-normal">
                        primary
                      </span>
                    )}
                    {wt.dirty_count > 0 && (
                      <span
                        title={`${wt.dirty_count} uncommitted changes`}
                        className="text-[10px] px-1 py-0.2 rounded bg-amber-500/15 text-amber-300 font-mono"
                      >
                        •{wt.dirty_count}
                      </span>
                    )}
                  </div>

                  {/* Hover Action Buttons */}
                  <div className="flex items-center gap-0.5 shrink-0">
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        onQuickStartCodex(project.id, wt.path, wt.branch);
                      }}
                      title="Start Codex CLI in this workspace"
                      className="opacity-0 group-hover:opacity-100 p-1 rounded hover:bg-zinc-700/80 text-emerald-400 transition-opacity cursor-pointer"
                    >
                      <Sparkles className="w-3 h-3" />
                    </button>
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        onQuickStartShell(project.id, wt.path, wt.branch);
                      }}
                      title="Open Shell tab in this workspace"
                      className="opacity-0 group-hover:opacity-100 p-1 rounded hover:bg-zinc-700/80 text-zinc-400 hover:text-zinc-200 transition-opacity cursor-pointer"
                    >
                      <TerminalIcon className="w-3 h-3" />
                    </button>
                    {wt.is_main ? (
                      <Pin className="w-3 h-3 text-zinc-600 ml-0.5 rotate-45" />
                    ) : (
                      <button
                        onClick={(e) => handleRemoveWT(e, wt)}
                        title="Remove Worktree"
                        className="opacity-0 group-hover:opacity-100 p-1 rounded hover:bg-zinc-700/80 text-zinc-500 hover:text-red-400 transition-opacity cursor-pointer"
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>
                    )}
                  </div>
                </div>

                {/* Line 2: Git Branch Subtitle */}
                <div className="flex items-center justify-between gap-2 pl-4 text-[11px] text-zinc-500 font-mono">
                  <span className="truncate">{wt.branch || 'main'}</span>
                  {runningTerms.length > 1 && (
                    <span className="text-[10px] text-zinc-400 font-sans">{runningTerms.length} tabs</span>
                  )}
                </div>

                {/* Line 3: Active Agent / Terminal Session Preview (like Orca's bottom card line) */}
                {latestTerm && (
                  <div className="flex items-center justify-between gap-2 pl-4 pt-0.5 text-[11px]">
                    <div className="flex items-center gap-1.5 min-w-0 text-zinc-400">
                      {isCodexActive ? (
                        <Sparkles className="w-3 h-3 text-emerald-400 shrink-0" />
                      ) : (
                        <TerminalIcon className="w-3 h-3 text-sky-400 shrink-0" />
                      )}
                      <span className="truncate">{latestTerm.title}</span>
                    </div>
                    <span className="text-[10px] text-zinc-500 shrink-0">
                      {latestTerm.status === 'running' ? 'now' : 'exited'}
                    </span>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};

export const WorkspaceTreePanel: React.FC<WorkspaceTreePanelProps> = ({
  projects,
  activeProjectId,
  activeWorktreePath,
  openTabIds,
  terminals,
  hasNativePicker,
  onSelectWorktree,
  onRequestCreateWorktree,
  onQuickCreateWorkspace,
  onQuickStartCodex,
  onQuickStartShell,
  onAttachTerminal,
  onKillTerminal,
  onAddProject,
  onNativePickFolder,
  onOpenSettings,
}) => {
  const [adding, setAdding] = useState(false);
  const [newPath, setNewPath] = useState('');
  const [searchQuery, setSearchQuery] = useState('');

  // Background terminals that are still running in daemon but detached from UI tabs
  const detachedRunningTerminals = terminals.filter(
    (t) => t.status === 'running' && !openTabIds.has(t.id),
  );

  return (
    <div className="flex flex-col h-full text-xs select-none bg-[#111113]">
      {/* Orca-Style Search Input + Projects Header */}
      <div className="shrink-0 p-2.5 space-y-2.5 border-b border-zinc-800/60">
        <div className="relative">
          <Search className="w-3.5 h-3.5 text-zinc-500 absolute left-2.5 top-2" />
          <input
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search"
            className="w-full pl-8 pr-2.5 py-1.5 rounded-lg bg-zinc-900/90 border border-zinc-800/80 text-xs text-zinc-200 placeholder:text-zinc-500 focus:outline-none focus:border-zinc-700"
          />
        </div>

        <div className="flex items-center justify-between px-1 pt-0.5">
          <span className="text-[11px] font-medium text-zinc-400 flex items-center gap-1">
            <ChevronDown className="w-3 h-3 text-zinc-500" />
            Projects
          </span>
          <div className="flex items-center gap-1">
            {hasNativePicker && (
              <button
                onClick={onNativePickFolder}
                title="Chọn thư mục Project bằng Windows Dialog"
                className="p-1 rounded hover:bg-zinc-800 text-zinc-400 hover:text-zinc-200 cursor-pointer"
              >
                <FolderOpen className="w-3.5 h-3.5" />
              </button>
            )}
            <button
              onClick={() => setAdding((v) => !v)}
              title="Add Project Repository"
              className="p-1 rounded hover:bg-zinc-800 text-zinc-400 hover:text-zinc-200 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
            </button>
            {activeProjectId && (
              <button
                onClick={() => onRequestCreateWorktree(activeProjectId)}
                title="New Workspace / Git Worktree (Ctrl+Shift+N)"
                className="ml-0.5 px-2 py-0.5 rounded-md bg-emerald-600/15 hover:bg-emerald-600/25 border border-emerald-500/30 text-emerald-300 text-[11px] font-medium flex items-center gap-1 cursor-pointer"
              >
                <GitBranch className="w-3 h-3" /> New WS
              </button>
            )}
          </div>
        </div>

        {adding && (
          <div className="flex gap-1 pt-0.5">
            <input
              value={newPath}
              onChange={(e) => setNewPath(e.target.value)}
              placeholder="C:\Projects\MyRepo"
              autoFocus
              className="flex-1 px-2.5 py-1.5 rounded-lg bg-zinc-950 border border-zinc-800 font-mono text-[11px] text-zinc-200 focus:outline-none focus:border-emerald-500"
            />
            <button
              onClick={async () => {
                if (!newPath.trim()) return;
                await onAddProject(newPath.trim());
                setNewPath('');
                setAdding(false);
              }}
              className="px-2.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-medium cursor-pointer"
            >
              OK
            </button>
          </div>
        )}
      </div>

      {/* Project -> Worktree Workspace List */}
      <div className="flex-1 min-h-0 overflow-y-auto p-2 space-y-3">
        {projects.map((p) => (
          <ProjectWorkspacesGroup
            key={p.id}
            project={p}
            isActiveProject={p.id === activeProjectId}
            activeWorktreePath={activeWorktreePath}
            filterQuery={searchQuery}
            terminals={terminals}
            onSelectWorktree={onSelectWorktree}
            onRequestCreateWorktree={onRequestCreateWorktree}
            onQuickCreateWorkspace={onQuickCreateWorkspace}
            onQuickStartCodex={onQuickStartCodex}
            onQuickStartShell={onQuickStartShell}
          />
        ))}
      </div>

      {/* Detached Background Terminals */}
      {detachedRunningTerminals.length > 0 && (
        <div className="shrink-0 border-t border-zinc-800 bg-zinc-950/80 p-2.5 space-y-1.5 max-h-40 overflow-y-auto">
          <div className="flex items-center justify-between px-1">
            <span className="text-[10px] font-semibold uppercase tracking-wider text-amber-400 flex items-center gap-1.5">
              <TerminalIcon className="w-3 h-3" />
              Đang chạy ẩn ({detachedRunningTerminals.length})
            </span>
          </div>
          {detachedRunningTerminals.map((t) => (
            <div
              key={t.id}
              onClick={() => onAttachTerminal(t)}
              className="group flex items-center justify-between gap-1.5 px-2 py-1.5 rounded-md bg-zinc-900/80 hover:bg-zinc-800 border border-zinc-800 cursor-pointer"
            >
              <div className="min-w-0">
                <div className="flex items-center gap-1.5">
                  <span className="w-1.5 h-1.5 rounded-full bg-amber-400 shrink-0" />
                  <span className="truncate font-medium text-zinc-200">{t.title}</span>
                </div>
                <div className="text-[10px] font-mono text-zinc-500 truncate pl-3">{t.cwd}</div>
              </div>
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  if (confirm(`Dừng tiến trình "${t.title}"?`)) onKillTerminal(t.id);
                }}
                title="Kill terminal"
                className="opacity-0 group-hover:opacity-100 p-1 text-zinc-500 hover:text-red-400 cursor-pointer"
              >
                <Trash2 className="w-3 h-3" />
              </button>
            </div>
          ))}
        </div>
      )}
      {/* Orca-Style Bottom Sidebar Toolbar: Settings, Accounts, Mobile Remote, Shortcuts */}
      <div className="shrink-0 h-9 px-2.5 border-t border-zinc-800/80 bg-[#0d0d0f]/80 flex items-center justify-between text-zinc-400">
        <button
          onClick={() => onOpenSettings('general')}
          title="Cài đặt (Settings — Ctrl+,)"
          className="flex items-center gap-1.5 px-2 py-1 rounded-md hover:bg-zinc-800/80 hover:text-zinc-100 transition-colors cursor-pointer"
        >
          <Settings className="w-3.5 h-3.5" />
          <span className="text-[11px] font-medium">Settings</span>
        </button>

        <div className="flex items-center gap-0.5">
          <button
            onClick={() => onOpenSettings('accounts')}
            title="Quản lý Accounts & Providers (CODEX_HOME / AGY)"
            className="p-1.5 rounded-md hover:bg-zinc-800/80 hover:text-zinc-100 transition-colors cursor-pointer"
          >
            <Users className="w-3.5 h-3.5" />
          </button>
          <button
            onClick={() => onOpenSettings('remote')}
            title="Mobile Remote Pairing"
            className="p-1.5 rounded-md hover:bg-zinc-800/80 hover:text-zinc-100 transition-colors cursor-pointer"
          >
            <Smartphone className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>
    </div>
  );
};
