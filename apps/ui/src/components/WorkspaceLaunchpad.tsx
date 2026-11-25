import React from 'react';
import { useQuery } from '@tanstack/react-query';
import { api, Project } from '../api/client';
import { GitBranch, Play, Sparkles, Terminal as TerminalIcon, Clock } from 'lucide-react';

interface WorkspaceLaunchpadProps {
  project?: Project;
  worktreePath?: string;
  worktreeBranch?: string;
  workspaceAccountName?: string;
  onNewShell: () => void;
  onStartCodex: () => void;
  onCreateWorktree: () => void;
  onResumeSession: (sessionId: string) => void;
}

export const WorkspaceLaunchpad: React.FC<WorkspaceLaunchpadProps> = ({
  project,
  worktreePath,
  worktreeBranch,
  workspaceAccountName,
  onNewShell,
  onStartCodex,
  onCreateWorktree,
  onResumeSession,
}) => {
  const recentQ = useQuery({
    queryKey: ['sessions-launchpad', project?.id],
    queryFn: () => api.listSessions({ project_id: project?.id }),
  });

  const recent = (recentQ.data?.items ?? []).slice(0, 5);
  const effectivePath = worktreePath || project?.display_path;
  const effectiveBranch = worktreeBranch || project?.git_branch;

  return (
    <div className="h-full overflow-y-auto flex items-center justify-center p-5 md:p-10 bg-zinc-950">
      <div className="w-full max-w-2xl space-y-6">
        <div className="space-y-1.5">
          <div className="flex items-center gap-2 flex-wrap">
            <h2 className="text-lg font-semibold text-zinc-100">{project ? project.name : 'Tako Workspace'}</h2>
            {effectiveBranch && (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-mono bg-violet-500/15 text-violet-300 border border-violet-500/30">
                <GitBranch className="w-3 h-3" /> {effectiveBranch}
              </span>
            )}
            {workspaceAccountName && (
              <span className="px-2 py-0.5 rounded-full text-xs bg-sky-500/15 text-sky-300 border border-sky-500/30">
                Acc: {workspaceAccountName}
              </span>
            )}
          </div>
          {effectivePath && <div className="text-xs font-mono text-zinc-500 truncate">{effectivePath}</div>}
        </div>

        {/* 3 Quick Action Cards */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <button
            onClick={onStartCodex}
            className="text-left p-4 rounded-xl border border-emerald-500/30 bg-emerald-950/20 hover:bg-emerald-950/35 hover:border-emerald-500/60 transition-all space-y-2 cursor-pointer"
          >
            <Sparkles className="w-5 h-5 text-emerald-400" />
            <div className="text-sm font-semibold text-zinc-100">Start Codex CLI</div>
            <div className="text-[11px] text-zinc-400">Chạy Codex nguyên bản với CODEX_HOME cách ly.</div>
          </button>

          <button
            onClick={onNewShell}
            className="text-left p-4 rounded-xl border border-zinc-800 bg-zinc-900/60 hover:bg-zinc-900 hover:border-zinc-700 transition-all space-y-2 cursor-pointer"
          >
            <TerminalIcon className="w-5 h-5 text-sky-400" />
            <div className="text-sm font-semibold text-zinc-100">Mở Shell Native</div>
            <div className="text-[11px] text-zinc-400">PowerShell / CMD thật qua ConPTY + Job Object.</div>
          </button>

          <button
            onClick={onCreateWorktree}
            disabled={!project}
            className="text-left p-4 rounded-xl border border-zinc-800 bg-zinc-900/60 hover:bg-zinc-900 hover:border-violet-500/50 disabled:opacity-40 transition-all space-y-2 cursor-pointer"
          >
            <GitBranch className="w-5 h-5 text-violet-400" />
            <div className="text-sm font-semibold text-zinc-100">Tạo Git Worktree</div>
            <div className="text-[11px] text-zinc-400">Tách nhánh độc lập để chạy nhiều agent song song.</div>
          </button>
        </div>

        {/* Recent Native Sessions for 1-click Resume */}
        {recent.length > 0 && (
          <div className="space-y-2">
            <div className="text-xs font-medium text-zinc-400 flex items-center gap-1.5">
              <Clock className="w-3.5 h-3.5" /> Phiên làm việc gần đây
            </div>
            <div className="divide-y divide-zinc-800/80 rounded-xl border border-zinc-800 bg-zinc-900/40 overflow-hidden">
              {recent.map((s) => (
                <div
                  key={s.id}
                  className="flex items-center justify-between gap-3 px-3.5 py-2.5 hover:bg-zinc-900/80 transition-colors"
                >
                  <div className="min-w-0">
                    <div className="text-xs font-medium text-zinc-200 truncate">{s.title}</div>
                    <div className="flex items-center gap-2 mt-0.5 text-[10px] text-zinc-500">
                      <span className="uppercase font-mono">{s.provider}</span>
                      {s.last_account && <span className="text-sky-400">Last: {s.last_account.display_name}</span>}
                      <span>{s.turn_count} turns</span>
                    </div>
                  </div>
                  <button
                    onClick={() => onResumeSession(s.id)}
                    className="shrink-0 px-2.5 py-1 rounded-md bg-emerald-600/90 hover:bg-emerald-500 text-white text-[11px] font-medium flex items-center gap-1 cursor-pointer"
                  >
                    <Play className="w-3 h-3" /> Resume...
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
