import React, { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, Project, TerminalInfo, Worktree } from '../api/client';
import {
  ChevronDown,
  ChevronRight,
  Folder,
  FolderOpen,
  GitBranch,
  Plus,
  Sparkles,
  Terminal as TerminalIcon,
  Trash2,
} from 'lucide-react';

interface WorkspaceTreePanelProps {
  projects: Project[];
  activeProjectId?: string;
  activeWorktreePath?: string;
  terminals: TerminalInfo[];
  hasNativePicker: boolean;
  onSelectWorktree: (projectId: string, worktreePath: string, branch?: string) => void;
  onRequestCreateWorktree: (projectId: string) => void;
  onQuickStartCodex: (projectId: string, cwd: string) => void;
  onAttachTerminal: (term: TerminalInfo) => void;
  onKillTerminal: (id: string) => void;
  onAddProject: (path: string) => Promise<void>;
  onNativePickFolder: () => Promise<void>;
}

const ProjectWorktreesNode: React.FC<{
  project: Project;
  isActiveProject: boolean;
  activeWorktreePath?: string;
  terminals: TerminalInfo[];
  onSelectWorktree: (projectId: string, wtPath: string, branch?: string) => void;
  onRequestCreateWorktree: (projectId: string) => void;
  onQuickStartCodex: (projectId: string, cwd: string) => void;
}> = ({
  project,
  isActiveProject,
  activeWorktreePath,
  terminals,
  onSelectWorktree,
  onRequestCreateWorktree,
  onQuickStartCodex,
}) => {
  const qc = useQueryClient();
  const [expanded, setExpanded] = useState(isActiveProject);
  const wtQ = useQuery({
    queryKey: ['worktrees', project.id],
    queryFn: () => api.listWorktrees(project.id),
    enabled: expanded || isActiveProject,
  });

  const runningInProject = terminals.filter((t) => t.status === 'running' && t.project_id === project.id).length;

  const handleRemoveWT = async (e: React.MouseEvent, wt: Worktree) => {
    e.stopPropagation();
    if (!confirm(`Xóa worktree nhánh "${wt.branch}" tại ${wt.path}?`)) return;
    try {
      await api.removeWorktree(project.id, wt.path, false);
      qc.invalidateQueries({ queryKey: ['worktrees', project.id] });
    } catch (err: any) {
      if (err.code === 'WORKTREE_DIRTY') {
        if (confirm('Worktree có file chưa commit. Bạn có chắc muốn Force Remove?')) {
          await api.removeWorktree(project.id, wt.path, true);
          qc.invalidateQueries({ queryKey: ['worktrees', project.id] });
        }
      } else {
        alert(err.message);
      }
    }
  };

  return (
    <div className="space-y-0.5">
      <div
        onClick={() => {
          setExpanded((v) => !v);
          onSelectWorktree(project.id, project.display_path, project.git_branch);
        }}
        className={`group flex items-center justify-between gap-1.5 px-2 py-1.5 rounded-lg cursor-pointer transition-colors ${
          isActiveProject ? 'bg-zinc-800/80 text-zinc-100' : 'text-zinc-400 hover:bg-zinc-900 hover:text-zinc-200'
        }`}
      >
        <div className="flex items-center gap-1.5 min-w-0">
          {expanded ? <ChevronDown className="w-3.5 h-3.5 shrink-0 text-zinc-500" /> : <ChevronRight className="w-3.5 h-3.5 shrink-0 text-zinc-500" />}
          <Folder className={`w-3.5 h-3.5 shrink-0 ${isActiveProject ? 'text-emerald-400' : 'text-zinc-500'}`} />
          <span className="font-medium truncate">{project.name}</span>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          {runningInProject > 0 && (
            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full bg-emerald-500/15 text-emerald-300 text-[10px] font-medium">
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
              {runningInProject}
            </span>
          )}
          <button
            onClick={(e) => {
              e.stopPropagation();
              onRequestCreateWorktree(project.id);
            }}
            title="Tạo Git Worktree mới"
            className="opacity-0 group-hover:opacity-100 p-1 rounded hover:bg-zinc-700 text-zinc-400 hover:text-emerald-300 transition-opacity cursor-pointer"
          >
            <Plus className="w-3 h-3" />
          </button>
        </div>
      </div>

      {expanded && (
        <div className="pl-5 space-y-0.5">
          {(wtQ.data?.items ?? []).map((wt) => {
            const isSelected =
              isActiveProject &&
              ((activeWorktreePath && wt.path.toLowerCase() === activeWorktreePath.toLowerCase()) ||
                (!activeWorktreePath && wt.is_main));
            const wtTerms = terminals.filter(
              (t) => t.status === 'running' && t.cwd.toLowerCase() === wt.path.toLowerCase(),
            ).length;

            return (
              <div
                key={wt.path}
                onClick={() => onSelectWorktree(project.id, wt.path, wt.branch)}
                className={`group flex items-center justify-between gap-1.5 px-2 py-1 rounded-md cursor-pointer text-[11px] border ${
                  isSelected
                    ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-200'
                    : 'border-transparent text-zinc-400 hover:bg-zinc-900 hover:text-zinc-200'
                }`}
              >
                <div className="flex items-center gap-1.5 min-w-0">
                  <GitBranch className={`w-3 h-3 shrink-0 ${wt.is_main ? 'text-sky-400' : 'text-violet-400'}`} />
                  <span className="truncate font-mono">{wt.branch || wt.name}</span>
                  {wt.is_main && <span className="text-[9px] px-1 rounded bg-zinc-800 text-zinc-400">main</span>}
                  {wt.dirty_count > 0 && (
                    <span className="text-[9px] px-1 rounded bg-amber-500/15 text-amber-300">+{wt.dirty_count}</span>
                  )}
                </div>

                <div className="flex items-center gap-0.5 shrink-0">
                  {wtTerms > 0 && <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 mr-1" title={`${wtTerms} terminal đang chạy`} />}
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      onQuickStartCodex(project.id, wt.path);
                    }}
                    title="Start Codex trong worktree này"
                    className="opacity-0 group-hover:opacity-100 p-0.5 rounded hover:bg-zinc-700 text-emerald-400 cursor-pointer"
                  >
                    <Sparkles className="w-3 h-3" />
                  </button>
                  {!wt.is_main && (
                    <button
                      onClick={(e) => handleRemoveWT(e, wt)}
                      title="Xóa Worktree"
                      className="opacity-0 group-hover:opacity-100 p-0.5 rounded hover:bg-zinc-700 text-zinc-500 hover:text-red-400 cursor-pointer"
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  )}
                </div>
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
  terminals,
  hasNativePicker,
  onSelectWorktree,
  onRequestCreateWorktree,
  onQuickStartCodex,
  onAttachTerminal,
  onKillTerminal,
  onAddProject,
  onNativePickFolder,
}) => {
  const [adding, setAdding] = useState(false);
  const [newPath, setNewPath] = useState('');

  const runningTerminals = terminals.filter((t) => t.status === 'running');

  return (
    <div className="flex flex-col h-full text-xs">
      {/* Workspaces & Worktrees Section */}
      <div className="flex-1 min-h-0 overflow-y-auto p-2.5 space-y-2">
        <div className="flex items-center justify-between px-1">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-zinc-400">Workspaces &amp; Worktrees</span>
          <div className="flex items-center gap-1.5">
            {hasNativePicker && (
              <button
                onClick={onNativePickFolder}
                title="Chọn thư mục bằng Windows Dialog"
                className="text-sky-400 hover:text-sky-300 flex items-center gap-0.5 cursor-pointer"
              >
                <FolderOpen className="w-3.5 h-3.5" />
              </button>
            )}
            <button
              onClick={() => setAdding((v) => !v)}
              title="Thêm Project"
              className="text-emerald-400 hover:text-emerald-300 flex items-center gap-0.5 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" /> Thêm
            </button>
          </div>
        </div>

        {adding && (
          <div className="flex gap-1 px-1">
            <input
              value={newPath}
              onChange={(e) => setNewPath(e.target.value)}
              placeholder="C:\Projects\MyApp"
              className="flex-1 px-2 py-1 rounded bg-zinc-950 border border-zinc-800 font-mono text-[11px] text-zinc-200"
            />
            <button
              onClick={async () => {
                if (!newPath.trim()) return;
                await onAddProject(newPath.trim());
                setNewPath('');
                setAdding(false);
              }}
              className="px-2 py-1 rounded bg-emerald-600 text-white cursor-pointer"
            >
              OK
            </button>
          </div>
        )}

        <div className="space-y-1">
          {projects.map((p) => (
            <ProjectWorktreesNode
              key={p.id}
              project={p}
              isActiveProject={p.id === activeProjectId}
              activeWorktreePath={activeWorktreePath}
              terminals={terminals}
              onSelectWorktree={onSelectWorktree}
              onRequestCreateWorktree={onRequestCreateWorktree}
              onQuickStartCodex={onQuickStartCodex}
            />
          ))}
        </div>
      </div>

      {/* Running Background Terminals (1-click Re-attach!) */}
      <div className="shrink-0 border-t border-zinc-800 bg-zinc-950/60 p-2.5 space-y-1.5 max-h-52 overflow-y-auto">
        <div className="flex items-center justify-between px-1">
          <span className="text-[10px] font-semibold uppercase tracking-wider text-zinc-400 flex items-center gap-1.5">
            <TerminalIcon className="w-3 h-3 text-emerald-400" />
            Running Terminals ({runningTerminals.length})
          </span>
        </div>
        {runningTerminals.length === 0 ? (
          <div className="text-[11px] text-zinc-500 px-1 py-1">Chưa có terminal nào đang chạy.</div>
        ) : (
          runningTerminals.map((t) => (
            <div
              key={t.id}
              onClick={() => onAttachTerminal(t)}
              className="group flex items-center justify-between gap-1.5 px-2 py-1.5 rounded-md bg-zinc-900/70 hover:bg-zinc-800 border border-zinc-800/80 cursor-pointer"
            >
              <div className="min-w-0">
                <div className="flex items-center gap-1.5">
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 shrink-0" />
                  <span className="truncate font-medium text-zinc-200">{t.title}</span>
                  {t.account_name && (
                    <span className="text-[9px] px-1 rounded bg-sky-500/15 text-sky-300 shrink-0">{t.account_name}</span>
                  )}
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
          ))
        )}
      </div>
    </div>
  );
};
