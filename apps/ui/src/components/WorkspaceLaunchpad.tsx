import React from 'react';
import { useQuery } from '@tanstack/react-query';
import { api, Project } from '../api/client';
import { Clock, GitBranch, Play, Terminal as TerminalIcon } from 'lucide-react';
import { OpenAIIcon, ProviderIcon } from './ProviderIcons';
import { TakoLogo } from './TakoLogo';
import { useTranslation } from '../i18n';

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
  const { t } = useTranslation();
  const recentQ = useQuery({
    queryKey: ['sessions', 'launchpad', project?.id],
    queryFn: () => api.listSessions({ project_id: project?.id }),
    staleTime: 0,
    refetchOnMount: 'always',
  });

  const recent = (recentQ.data?.items ?? []).slice(0, 5);
  const effectivePath = worktreePath || project?.display_path;
  const effectiveBranch = worktreeBranch || project?.git_branch;

  return (
    <div className="h-full overflow-y-auto flex items-center justify-center p-6 md:p-10 bg-[#0a0a0c]">
      <div className="w-full max-w-2xl space-y-6">
        {/* Clean Minimal Workspace Identity */}
        <div className="flex items-center gap-3.5">
          <TakoLogo className="w-9 h-9" />
          <div className="space-y-1 min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <h2 className="text-base font-semibold text-[#f0f0f0] tracking-tight">
                {project ? project.name : 'Tako Workspace'}
              </h2>
              {effectiveBranch && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-xs font-mono bg-white/[0.05] text-[#c4c4c4] border border-white/[0.08]">
                  <GitBranch className="w-3 h-3 text-[#8a8a90]" /> {effectiveBranch}
                </span>
              )}
              {workspaceAccountName && (
                <span className="px-2 py-0.5 rounded-md text-xs bg-white/[0.04] text-[#9e9e9e] border border-white/[0.07]">
                  {workspaceAccountName}
                </span>
              )}
            </div>
            {effectivePath && <div className="text-xs font-mono text-[#737373] truncate">{effectivePath}</div>}
          </div>
        </div>

        {/* 3 Restrained Monochrome Action Cards */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <button
            onClick={onStartCodex}
            className="group text-left p-4 rounded-xl border border-white/[0.1] bg-[#161619] hover:bg-[#1e1e22] hover:border-white/[0.18] transition-all space-y-2 cursor-pointer"
          >
            <div className="flex items-center justify-between">
              <OpenAIIcon className="w-4 h-4 text-[#f0f0f0]" />
              <kbd className="text-[10px] font-mono text-[#737373] group-hover:text-[#a3a3a3]">^⇧K</kbd>
            </div>
            <div className="text-xs font-semibold text-[#f0f0f0]">
              {t('app.startCodexCli', 'Start Codex CLI')}
            </div>
            <div className="text-[11px] text-[#8a8a90] leading-relaxed">
              {t('launchpad.startCodexDesc', 'Run native AI coding agent with an isolated CODEX_HOME.')}
            </div>
          </button>

          <button
            onClick={onNewShell}
            className="group text-left p-4 rounded-xl border border-white/[0.07] bg-[#131316] hover:bg-[#1b1b1f] hover:border-white/[0.14] transition-all space-y-2 cursor-pointer"
          >
            <div className="flex items-center justify-between">
              <TerminalIcon className="w-4 h-4 text-[#b8b8b8]" />
              <kbd className="text-[10px] font-mono text-[#737373] group-hover:text-[#a3a3a3]">^⇧T</kbd>
            </div>
            <div className="text-xs font-semibold text-[#f0f0f0]">
              {t('launchpad.blankShell', 'Blank Shell')}
            </div>
            <div className="text-[11px] text-[#8a8a90] leading-relaxed">
              {t('launchpad.blankShellDesc', 'Open a native PowerShell or CMD terminal over Windows ConPTY.')}
            </div>
          </button>

          <button
            onClick={onCreateWorktree}
            disabled={!project}
            className="group text-left p-4 rounded-xl border border-white/[0.07] bg-[#131316] hover:bg-[#1b1b1f] hover:border-white/[0.14] disabled:opacity-40 transition-all space-y-2 cursor-pointer"
          >
            <div className="flex items-center justify-between">
              <GitBranch className="w-4 h-4 text-[#b8b8b8]" />
              <kbd className="text-[10px] font-mono text-[#737373] group-hover:text-[#a3a3a3]">^⇧N</kbd>
            </div>
            <div className="text-xs font-semibold text-[#f0f0f0]">
              {t('launchpad.newWorkspace', 'New Workspace')}
            </div>
            <div className="text-[11px] text-[#8a8a90] leading-relaxed">
              {t('launchpad.newWorkspaceDesc', 'Branch off an isolated Git Worktree to work in parallel.')}
            </div>
          </button>
        </div>

        {/* Recent Native Sessions for 1-click Resume */}
        {recent.length > 0 && (
          <div className="space-y-2">
            <div className="text-xs font-medium text-[#8a8a90] flex items-center gap-1.5">
              <Clock className="w-3.5 h-3.5 text-[#737373]" />{' '}
              {t('launchpad.recentSessions', 'Recent Sessions')}
            </div>
            <div className="divide-y divide-white/[0.06] rounded-xl border border-white/[0.07] bg-[#131316] overflow-hidden">
              {recent.map((s) => (
                <div
                  key={s.id}
                  className="flex items-center justify-between gap-3 px-3.5 py-2.5 hover:bg-white/[0.03] transition-colors"
                >
                  <div className="min-w-0">
                    <div className="text-xs font-medium text-[#e5e5e5] truncate">{s.title}</div>
                    <div className="flex items-center gap-2 mt-0.5 text-[10px] text-[#737373]">
                      <ProviderIcon provider={s.provider} className="w-3 h-3 text-[#d4d4d8]" />
                      <span className="uppercase font-mono">{s.provider}</span>
                      {s.last_account && (
                        <>
                          <span>·</span>
                          <span className="text-[#9e9e9e]">{s.last_account.display_name}</span>
                        </>
                      )}
                      <span>·</span>
                      <span>{t('launchpad.turns', '{{count}} turns', { count: s.turn_count })}</span>
                    </div>
                  </div>
                  <button
                    onClick={() => onResumeSession(s.id)}
                    className="shrink-0 px-2.5 py-1 rounded-md bg-white/[0.08] hover:bg-white/[0.14] text-[#f0f0f0] text-[11px] font-medium flex items-center gap-1 transition-colors cursor-pointer"
                  >
                    <Play className="w-2.5 h-2.5" /> {t('launchpad.resume', 'Resume')}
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
