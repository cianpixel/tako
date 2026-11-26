import React, { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api, Project } from '../api/client';
import {
  Check,
  Clock,
  Copy,
  Play,
  Search,
  Terminal as TerminalIcon,
  X,
} from 'lucide-react';
import { AntigravityIcon, CmdIcon, OpenAIIcon, PowerShellIcon, ProviderIcon } from './ProviderIcons';
import { TakoLogo } from './TakoLogo';
import { useTranslation } from '../i18n';
import { DefaultShellType, loadSettings, TakoSettings } from '../utils/settings';

function GitBranchIcon({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={className}
    >
      <path d="M15 6a9 9 0 0 0-9 9V3" />
      <circle cx="18" cy="6" r="3" />
      <circle cx="6" cy="18" r="3" />
    </svg>
  );
}

interface WorkspaceLaunchpadProps {
  project?: Project;
  worktreePath?: string;
  worktreeBranch?: string;
  workspaceAccountName?: string;
  onNewShell: () => void;
  onStartCodex: () => void;
  onStartAntigravity: () => void;
  onCreateWorktree: () => void;
  onResumeSession: (sessionId: string) => void;
}

function formatRelativeShort(iso?: string): string {
  if (!iso) return '';
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return '';
  const sec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (sec < 60) return 'just now';
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h ago`;
  const d = Math.floor(hr / 24);
  return `${d}d ago`;
}

export const WorkspaceLaunchpad: React.FC<WorkspaceLaunchpadProps> = ({
  project,
  worktreePath,
  worktreeBranch,
  workspaceAccountName,
  onNewShell,
  onStartCodex,
  onStartAntigravity,
  onCreateWorktree,
  onResumeSession,
}) => {
  const { t } = useTranslation();
  const [sessionFilter, setSessionFilter] = useState('');
  const [pathCopied, setPathCopied] = useState(false);
  const [defaultShell, setDefaultShell] = useState<DefaultShellType>(() => loadSettings().defaultShell);

  useEffect(() => {
    const onUpdate = (e: Event) => {
      const detail = (e as CustomEvent<TakoSettings>).detail;
      if (detail?.defaultShell) setDefaultShell(detail.defaultShell);
    };
    window.addEventListener('tako:settings-updated', onUpdate);
    return () => window.removeEventListener('tako:settings-updated', onUpdate);
  }, []);

  const effectivePath = worktreePath || project?.display_path;
  const effectiveBranch = worktreeBranch || project?.git_branch;

  const recentQ = useQuery({
    queryKey: ['sessions', 'launchpad', project?.id],
    queryFn: () => api.listSessions({ project_id: project?.id }),
    staleTime: 0,
    refetchOnMount: 'always',
  });

  const allRecent = recentQ.data?.items ?? [];
  const recent = useMemo(() => {
    const q = sessionFilter.trim().toLowerCase();
    const list = q
      ? allRecent.filter(
          (s) =>
            s.title.toLowerCase().includes(q) ||
            s.provider.toLowerCase().includes(q) ||
            (s.model ?? '').toLowerCase().includes(q),
        )
      : allRecent;
    return list.slice(0, 5);
  }, [allRecent, sessionFilter]);

  return (
    <div className="h-full overflow-y-auto flex items-center justify-center p-6 md:p-10 bg-[#0a0a0c] select-none">
      <div className="w-full max-w-[700px] space-y-6">
        {/* Workspace Identity Header */}
        <div className="flex items-center gap-3.5">
          <TakoLogo className="w-9 h-9 shrink-0" />
          <div className="space-y-1 min-w-0 flex-1">
            <div className="flex items-center gap-2 flex-wrap">
              <h2 className="text-base font-semibold text-[#f0f0f0] tracking-tight truncate">
                {project ? project.name : 'Tako Workspace'}
              </h2>
              {effectiveBranch && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-xs font-mono bg-white/[0.05] text-[#d4d4d8] border border-white/[0.08]">
                  <GitBranchIcon className="w-3 h-3 text-[#acacac]" />
                  <span>{effectiveBranch}</span>
                </span>
              )}
              {workspaceAccountName && (
                <span className="px-2 py-0.5 rounded-md text-xs bg-white/[0.04] text-[#acacac] border border-white/[0.07]">
                  {workspaceAccountName}
                </span>
              )}
            </div>
            {effectivePath && (
              <button
                type="button"
                onClick={() => {
                  navigator.clipboard.writeText(effectivePath).catch(() => {});
                  setPathCopied(true);
                  setTimeout(() => setPathCopied(false), 1200);
                }}
                title={t('inspector.copyPath', 'Copy path')}
                className="inline-flex items-center gap-1.5 max-w-full text-xs font-mono text-[#73737a] hover:text-[#acacac] transition-colors cursor-pointer"
              >
                <span className="truncate">{effectivePath}</span>
                {pathCopied ? (
                  <Check className="w-3 h-3 shrink-0 text-[#81b88b]" />
                ) : (
                  <Copy className="w-3 h-3 shrink-0 opacity-60" />
                )}
              </button>
            )}
          </div>
        </div>

        {/* 2x2 Restrained Monochrome Action Cards (Codex + Antigravity + Terminal + New Workspace) */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <button
            type="button"
            onClick={onStartCodex}
            className="group text-left p-4 rounded-xl border border-white/[0.1] bg-[#161619] hover:bg-[#1e1e22] hover:border-white/[0.18] transition-all space-y-2 cursor-pointer"
          >
            <div className="flex items-center justify-between">
              <OpenAIIcon className="w-4 h-4 text-[#f0f0f0]" />
              <kbd className="text-[10px] font-mono text-[#73737a] group-hover:text-[#acacac]">⌃⇧K</kbd>
            </div>
            <div className="text-xs font-semibold text-[#f0f0f0]">
              {t('app.startCodexCli', 'Start Codex CLI')}
            </div>
            <div className="text-[11px] text-[#8a8a90] leading-relaxed">
              {t('launchpad.startCodexDesc', 'Run native OpenAI Codex agent with an isolated CODEX_HOME.')}
            </div>
          </button>

          <button
            type="button"
            onClick={onStartAntigravity}
            className="group text-left p-4 rounded-xl border border-white/[0.1] bg-[#161619] hover:bg-[#1e1e22] hover:border-white/[0.18] transition-all space-y-2 cursor-pointer"
          >
            <div className="flex items-center justify-between">
              <AntigravityIcon className="w-4 h-4" />
              <kbd className="text-[10px] font-mono text-[#73737a] group-hover:text-[#acacac]">AGY</kbd>
            </div>
            <div className="text-xs font-semibold text-[#f0f0f0]">
              {t('launchpad.startAntigravity', 'Start Antigravity CLI')}
            </div>
            <div className="text-[11px] text-[#8a8a90] leading-relaxed">
              {t('launchpad.startAntigravityDesc', 'Launch Antigravity AI coding agent directly in this workspace.')}
            </div>
          </button>

          <button
            type="button"
            onClick={onNewShell}
            className="group text-left p-4 rounded-xl border border-white/[0.07] bg-[#131316] hover:bg-[#1b1b1f] hover:border-white/[0.14] transition-all space-y-2 cursor-pointer"
          >
            <div className="flex items-center justify-between">
              {defaultShell === 'cmd' ? (
                <CmdIcon className="w-4 h-4" />
              ) : defaultShell === 'powershell' || defaultShell === 'pwsh' ? (
                <PowerShellIcon className="w-4 h-4" />
              ) : (
                <TerminalIcon className="w-4 h-4 text-[#b8b8b8]" />
              )}
              <kbd className="text-[10px] font-mono text-[#73737a] group-hover:text-[#acacac]">⌃⇧T</kbd>
            </div>
            <div className="text-xs font-semibold text-[#f0f0f0]">
              {t('launchpad.blankShell', 'Blank Shell')}
            </div>
            <div className="text-[11px] text-[#8a8a90] leading-relaxed">
              {t('launchpad.blankShellDesc', 'Open a native PowerShell or CMD terminal over Windows ConPTY.')}
            </div>
          </button>

          <button
            type="button"
            onClick={onCreateWorktree}
            disabled={!project}
            className="group text-left p-4 rounded-xl border border-white/[0.07] bg-[#131316] hover:bg-[#1b1b1f] hover:border-white/[0.14] disabled:opacity-40 transition-all space-y-2 cursor-pointer"
          >
            <div className="flex items-center justify-between">
              <GitBranchIcon className="w-4 h-4 text-[#b8b8b8]" />
              <kbd className="text-[10px] font-mono text-[#73737a] group-hover:text-[#acacac]">⌃⇧N</kbd>
            </div>
            <div className="text-xs font-semibold text-[#f0f0f0]">
              {t('launchpad.newWorkspace', 'New Workspace')}
            </div>
            <div className="text-[11px] text-[#8a8a90] leading-relaxed">
              {t('launchpad.newWorkspaceDesc', 'Branch off an isolated Git Worktree to work in parallel.')}
            </div>
          </button>
        </div>

        {/* Recent Sessions for 1-click Resume */}
        {allRecent.length > 0 && (
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <div className="text-xs font-medium text-[#acacac] flex items-center gap-1.5">
                <Clock className="w-3.5 h-3.5 text-[#73737a]" />
                <span>{t('launchpad.recentSessions', 'Recent Sessions')}</span>
              </div>
              {allRecent.length > 2 && (
                <div className="flex h-6 w-48 items-center gap-1.5 rounded-md border border-white/[0.08] bg-[#131316] px-2">
                  <Search className="w-3 h-3 text-[#73737a] shrink-0" />
                  <input
                    value={sessionFilter}
                    onChange={(e) => setSessionFilter(e.target.value)}
                    placeholder={t('history.searchPlaceholder', 'Search sessions')}
                    className="min-w-0 flex-1 bg-transparent text-[11px] text-[#f0f0f0] placeholder:text-[#73737a] outline-none"
                  />
                  {sessionFilter && (
                    <button
                      type="button"
                      onClick={() => setSessionFilter('')}
                      className="text-[#73737a] hover:text-[#f0f0f0] cursor-pointer"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  )}
                </div>
              )}
            </div>

            <div className="divide-y divide-white/[0.06] rounded-xl border border-white/[0.07] bg-[#131316] overflow-hidden">
              {recent.map((s) => {
                const providerLabel = s.provider === 'antigravity' ? 'Antigravity' : 'Codex';
                return (
                  <div
                    key={s.id}
                    onClick={() => onResumeSession(s.id)}
                    className="flex items-center justify-between gap-3 px-3.5 py-2.5 hover:bg-white/[0.04] transition-colors cursor-pointer"
                  >
                    <div className="min-w-0">
                      <div className="text-xs font-normal text-[#f0f0f0] truncate">{s.title}</div>
                      <div className="flex items-center gap-1.5 mt-0.5 text-[11px] text-[#8a8a90]">
                        <ProviderIcon provider={s.provider} className="w-3 h-3 text-[#d4d4d8] shrink-0" />
                        <span>{providerLabel}</span>
                        <span>·</span>
                        <span className="tabular-nums">{s.turn_count} msgs</span>
                        {s.last_active_at && (
                          <>
                            <span>·</span>
                            <span className="tabular-nums">{formatRelativeShort(s.last_active_at)}</span>
                          </>
                        )}
                        {s.last_account && (
                          <>
                            <span>·</span>
                            <span className="text-[#acacac] truncate">{s.last_account.display_name}</span>
                          </>
                        )}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onResumeSession(s.id);
                      }}
                      className="shrink-0 px-2.5 py-1 rounded-md bg-white/[0.08] hover:bg-white/[0.14] text-[#f0f0f0] text-[11px] font-medium flex items-center gap-1 transition-colors cursor-pointer"
                    >
                      <Play className="w-2.5 h-2.5" /> {t('launchpad.resume', 'Resume')}
                    </button>
                  </div>
                );
              })}
              {recent.length === 0 && (
                <div className="px-3.5 py-4 text-center text-xs text-[#73737a]">
                  {t('launchpad.noResults', 'No matching sessions.')}
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
