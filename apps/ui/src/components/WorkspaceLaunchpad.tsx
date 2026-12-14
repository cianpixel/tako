import {useSessionListOptions} from '../hooks/useSessionListOptions';
import React, { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api, Project } from '../api/client';
import {
  Check,
  Clock,
  Copy,
  FolderPlus,
  Loader2,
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
  hostPlatform?: string;
  projectCount?: number;
  worktreePath?: string;
  worktreeBranch?: string;
  workspaceAccountName?: string;
  workspaceAgyAccountName?: string;
  onAddProject?: () => void;
  onNewShell: () => void;
  onStartCodex: () => void;
  onStartAntigravity: () => void;
  onCreateWorktree: () => void;
  onResumeSession: (sessionId: string) => void;
  launchingAction?: 'codex' | 'antigravity' | 'shell' | null;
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
  hostPlatform,
  projectCount = 0,
  worktreePath,
  worktreeBranch,
  workspaceAccountName,
  workspaceAgyAccountName,
  onAddProject,
  onNewShell,
  onStartCodex,
  onStartAntigravity,
  onCreateWorktree,
  onResumeSession,
  launchingAction = null,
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

  const recentQ = useQuery(useSessionListOptions({project_id:project?.id},Boolean(project)));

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

  // Clean Empty State when no project / workspace is selected
  if (!project) {
    const hasProjects = projectCount > 0;
    const shortcutRows: { label: string; keys: string[] }[] = [
      { label: t('launchpad.hintCommandPalette', 'Command palette'), keys: ['Ctrl', '⇧', 'P'] },
      { label: t('launchpad.hintCreateWorkspace', 'Create workspace'), keys: ['Ctrl', '⇧', 'N'] },
      { label: t('launchpad.hintToggleSidebar', 'Toggle sidebar'), keys: ['Ctrl', '⇧', 'B'] },
      { label: t('launchpad.hintOpenSettings', 'Open settings'), keys: ['Ctrl', ','] },
    ];
    return (
      <div className="h-full overflow-y-auto flex flex-col items-center p-4 sm:p-6 md:p-10 pb-[max(1.75rem,env(safe-area-inset-bottom))] bg-[#0a0a0a] select-none">
        <div className="w-full max-w-[420px] my-auto flex flex-col items-center text-center space-y-6">
          {/* Large App Mark + Bold Wordmark */}
          <div className="flex flex-col items-center space-y-3">
            <div className="flex size-16 items-center justify-center rounded-2xl border border-white/[0.1] bg-[#15151a] shadow-[0_12px_32px_rgba(0,0,0,0.45)]">
              <TakoLogo className="w-10 h-10" />
            </div>
            <h2 className="text-[26px] font-bold tracking-[0.06em] text-[#f0f0f0] leading-none">
              TAKO
            </h2>
          </div>

          <p className="text-[13px] text-[#acacac]">
            {hasProjects
              ? t('launchpad.selectWorkspaceBegin', 'Select a workspace from the sidebar to begin.')
              : t('launchpad.addProjectBegin', 'Add a project or drop a folder onto the sidebar to begin.')}
          </p>

          {/* Action Buttons Row */}
          <div className="flex items-center justify-center gap-2.5 flex-wrap">
            {onAddProject && (
              <button
                type="button"
                onClick={onAddProject}
                className="inline-flex h-9 items-center gap-2 rounded-lg border border-white/[0.11] bg-[#18181d] hover:bg-[#222228] hover:border-white/[0.18] px-4 text-[13px] font-medium text-[#f0f0f0] transition-colors cursor-pointer"
              >
                <FolderPlus className="w-4 h-4 text-[#d4d4d4]" />
                <span>{t('sidebar.addProject', 'Add project')}</span>
              </button>
            )}
            <button
              type="button"
              disabled={!hasProjects}
              onClick={onCreateWorktree}
              className="inline-flex h-9 items-center gap-2 rounded-lg border border-white/[0.11] bg-[#18181d] hover:bg-[#222228] hover:border-white/[0.18] disabled:opacity-40 disabled:cursor-not-allowed px-4 text-[13px] font-medium text-[#f0f0f0] transition-colors cursor-pointer"
            >
              <GitBranchIcon className="w-4 h-4 text-[#d4d4d4]" />
              <span>{t('launchpad.createWorkspaceBtn', 'Create workspace')}</span>
            </button>
          </div>

          {/* 2-Column Keyboard Shortcuts Table */}
          <div className="w-full max-w-[300px] pt-2 space-y-2.5">
            {shortcutRows.map((row) => (
              <div
                key={row.label}
                className="flex items-center justify-between gap-4 text-[12.5px]"
              >
                <span className="text-[#acacac]">{row.label}</span>
                <span className="inline-flex items-center gap-1 shrink-0">
                  {row.keys.map((k, idx) => (
                    <React.Fragment key={`${row.label}-${idx}`}>
                      {idx > 0 && <span className="text-[11px] text-[#525252]">+</span>}
                      <kbd className="inline-flex min-w-[22px] h-[22px] items-center justify-center rounded-md border border-white/[0.1] bg-[#16161b] px-1.5 font-sans text-[11px] font-medium text-[#d4d4d4]">
                        {k}
                      </kbd>
                    </React.Fragment>
                  ))}
                </span>
              </div>
            ))}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="h-full overflow-y-auto flex flex-col items-center px-4 pt-4 pb-[max(1.75rem,env(safe-area-inset-bottom))] sm:p-6 md:p-10 bg-[#0a0a0a] select-none">
      <div className="w-full max-w-[700px] my-auto space-y-5 sm:space-y-6">
        {/* Workspace Identity Header */}
        <div className="flex items-center gap-3 sm:gap-3.5">
          <TakoLogo className="w-8 h-8 sm:w-9 sm:h-9 shrink-0" />
          <div className="space-y-1 min-w-0 flex-1">
            <div className="flex items-center gap-1.5 sm:gap-2 flex-wrap">
              <h2 className="text-[15px] sm:text-base font-semibold text-[#f0f0f0] tracking-tight truncate">
                {project ? project.name : 'Tako Workspace'}
              </h2>
              {effectiveBranch && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] sm:text-xs font-mono bg-white/[0.05] text-[#d4d4d4] border border-white/[0.08] max-w-[160px] sm:max-w-none">
                  <GitBranchIcon className="w-3 h-3 text-[#acacac] shrink-0" />
                  <span className="truncate">{effectiveBranch}</span>
                </span>
              )}
              {workspaceAccountName && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] sm:text-xs bg-white/[0.04] text-[#acacac] border border-white/[0.07] max-w-[160px] sm:max-w-none">
                  <OpenAIIcon className="w-3 h-3 text-[#d4d4d4] shrink-0" />
                  <span className="truncate">{workspaceAccountName}</span>
                </span>
              )}
              {workspaceAgyAccountName && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] sm:text-xs bg-white/[0.04] text-[#acacac] border border-white/[0.07] max-w-[160px] sm:max-w-none">
                  <AntigravityIcon className="w-3 h-3 shrink-0" />
                  <span className="truncate">{workspaceAgyAccountName}</span>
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
                className="inline-flex items-center gap-1.5 max-w-full text-[11.5px] sm:text-xs font-mono text-[#737373] hover:text-[#acacac] transition-colors cursor-pointer"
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
        <div className="grid grid-cols-2 gap-2.5 sm:gap-3">
          <button
            type="button"
            disabled={Boolean(launchingAction)}
            onClick={onStartCodex}
            className="group text-left p-3 sm:p-4 rounded-xl border border-white/[0.1] bg-[#171717] hover:bg-[#222222] active:bg-[#222222] hover:border-white/[0.18] disabled:opacity-60 disabled:pointer-events-none transition-all space-y-1.5 sm:space-y-2 cursor-pointer"
          >
            <div className="flex items-center justify-between">
              {launchingAction === 'codex' ? (
                <Loader2 className="w-4 h-4 animate-spin text-[#f0f0f0]" />
              ) : (
                <OpenAIIcon className="w-4 h-4 text-[#f0f0f0]" />
              )}
              <kbd className="hidden sm:inline text-[10px] font-mono text-[#737373] group-hover:text-[#acacac]">⌃⇧K</kbd>
            </div>
            <div className="text-[12.5px] sm:text-xs font-semibold text-[#f0f0f0] leading-snug">
              {t('app.startCodexCli', 'Start Codex CLI')}
            </div>
            <div className="text-[11px] text-[#acacac] leading-snug sm:leading-relaxed line-clamp-2">
              {t('launchpad.startCodexDesc', 'Run native OpenAI Codex agent with an isolated CODEX_HOME.')}
            </div>
          </button>

          <button
            type="button"
            disabled={Boolean(launchingAction)}
            onClick={onStartAntigravity}
            className="group text-left p-3 sm:p-4 rounded-xl border border-white/[0.1] bg-[#171717] hover:bg-[#222222] active:bg-[#222222] hover:border-white/[0.18] disabled:opacity-60 disabled:pointer-events-none transition-all space-y-1.5 sm:space-y-2 cursor-pointer"
          >
            <div className="flex items-center justify-between">
              {launchingAction === 'antigravity' ? (
                <Loader2 className="w-4 h-4 animate-spin text-[#f0f0f0]" />
              ) : (
                <AntigravityIcon className="w-4 h-4" />
              )}
              <kbd className="hidden sm:inline text-[10px] font-mono text-[#737373] group-hover:text-[#acacac]">AGY</kbd>
            </div>
            <div className="text-[12.5px] sm:text-xs font-semibold text-[#f0f0f0] leading-snug">
              {t('launchpad.startAntigravity', 'Start Antigravity CLI')}
            </div>
            <div className="text-[11px] text-[#acacac] leading-snug sm:leading-relaxed line-clamp-2">
              {t('launchpad.startAntigravityDesc', 'Launch Antigravity AI coding agent directly in this workspace.')}
            </div>
          </button>

          <button
            type="button"
            disabled={Boolean(launchingAction)}
            onClick={onNewShell}
            className="group text-left p-3 sm:p-4 rounded-xl border border-white/[0.07] bg-[#171717] hover:bg-[#1b1b1f] active:bg-[#222222] hover:border-white/[0.14] disabled:opacity-60 disabled:pointer-events-none transition-all space-y-1.5 sm:space-y-2 cursor-pointer"
          >
            <div className="flex items-center justify-between">
              {launchingAction === 'shell' ? (
                <Loader2 className="w-4 h-4 animate-spin text-[#f0f0f0]" />
              ) : hostPlatform === 'windows' && defaultShell === 'cmd' ? (
                <CmdIcon className="w-4 h-4" />
              ) : hostPlatform === 'windows' && (defaultShell === 'powershell' || defaultShell === 'pwsh') ? (
                <PowerShellIcon className="w-4 h-4" />
              ) : (
                <TerminalIcon className="w-4 h-4 text-[#b8b8b8]" />
              )}
              <kbd className="hidden sm:inline text-[10px] font-mono text-[#737373] group-hover:text-[#acacac]">⌃⇧T</kbd>
            </div>
            <div className="text-[12.5px] sm:text-xs font-semibold text-[#f0f0f0] leading-snug">
              {t('launchpad.blankShell', 'Blank Shell')}
            </div>
            <div className="text-[11px] text-[#acacac] leading-snug sm:leading-relaxed line-clamp-2">
              {t('launchpad.blankShellDesc', 'Open a terminal using the default shell on this machine.')}
            </div>
          </button>

          <button
            type="button"
            onClick={onCreateWorktree}
            disabled={!project}
            className="group text-left p-3 sm:p-4 rounded-xl border border-white/[0.07] bg-[#171717] hover:bg-[#1b1b1f] active:bg-[#222222] hover:border-white/[0.14] disabled:opacity-40 transition-all space-y-1.5 sm:space-y-2 cursor-pointer"
          >
            <div className="flex items-center justify-between">
              <GitBranchIcon className="w-4 h-4 text-[#b8b8b8]" />
              <kbd className="hidden sm:inline text-[10px] font-mono text-[#737373] group-hover:text-[#acacac]">⌃⇧N</kbd>
            </div>
            <div className="text-[12.5px] sm:text-xs font-semibold text-[#f0f0f0] leading-snug">
              {t('launchpad.newWorkspace', 'New Workspace')}
            </div>
            <div className="text-[11px] text-[#acacac] leading-snug sm:leading-relaxed line-clamp-2">
              {t('launchpad.newWorkspaceDesc', 'Branch off an isolated Git Worktree to work in parallel.')}
            </div>
          </button>
        </div>

        {/* Recent Sessions for 1-click Resume */}
        {allRecent.length > 0 && (
          <div className="space-y-2">
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
              <div className="text-xs font-medium text-[#acacac] flex items-center gap-1.5 whitespace-nowrap">
                <Clock className="w-3.5 h-3.5 text-[#737373] shrink-0" />
                <span>{t('launchpad.recentSessions', 'Recent Sessions')}</span>
              </div>
              {allRecent.length > 2 && (
                <div className="flex h-8 sm:h-6 w-full sm:w-48 items-center gap-1.5 rounded-lg sm:rounded-md border border-white/[0.08] bg-[#171717] px-2.5 sm:px-2">
                  <Search className="w-3.5 h-3.5 sm:w-3 sm:h-3 text-[#737373] shrink-0" />
                  <input
                    value={sessionFilter}
                    onChange={(e) => setSessionFilter(e.target.value)}
                    placeholder={t('history.searchPlaceholder', 'Search sessions')}
                    className="min-w-0 flex-1 bg-transparent text-[13px] sm:text-[11px] text-[#f0f0f0] placeholder:text-[#737373] outline-none"
                  />
                  {sessionFilter && (
                    <button
                      type="button"
                      onClick={() => setSessionFilter('')}
                      className="text-[#737373] hover:text-[#f0f0f0] cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5 sm:w-3 sm:h-3" />
                    </button>
                  )}
                </div>
              )}
            </div>

            <div className="divide-y divide-white/[0.06] rounded-xl border border-white/[0.07] bg-[#171717] overflow-hidden">
              {recent.map((s) => {
                const providerLabel = s.provider === 'antigravity' ? 'Antigravity' : 'Codex';
                return (
                  <div
                    key={s.id}
                    onClick={() => onResumeSession(s.id)}
                    className="flex items-center justify-between gap-2.5 sm:gap-3 px-3 sm:px-3.5 py-2.5 hover:bg-white/[0.04] active:bg-white/[0.06] transition-colors cursor-pointer"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="text-[12.5px] sm:text-xs font-normal text-[#f0f0f0] truncate">{s.title}</div>
                      <div className="flex items-center gap-1.5 mt-0.5 text-[11px] text-[#acacac] min-w-0 overflow-hidden">
                        <ProviderIcon provider={s.provider} className="w-3 h-3 text-[#d4d4d4] shrink-0" />
                        <span className="shrink-0 whitespace-nowrap">{providerLabel}</span>
                        <span className="shrink-0">·</span>
                        <span className="tabular-nums shrink-0 whitespace-nowrap">{s.turn_count} msgs</span>
                        {s.last_active_at && (
                          <>
                            <span className="shrink-0">·</span>
                            <span className="tabular-nums shrink-0 whitespace-nowrap">{formatRelativeShort(s.last_active_at)}</span>
                          </>
                        )}
                        {s.last_account && (
                          <>
                            <span className="shrink-0">·</span>
                            <span className="text-[#acacac] truncate min-w-0">{s.last_account.display_name}</span>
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
                      className="shrink-0 px-2.5 py-1.5 sm:py-1 rounded-md bg-white/[0.08] hover:bg-white/[0.14] active:bg-white/[0.18] text-[#f0f0f0] text-[11px] font-medium flex items-center gap-1 transition-colors cursor-pointer whitespace-nowrap"
                    >
                      <Play className="w-2.5 h-2.5" /> {t('launchpad.resume', 'Resume')}
                    </button>
                  </div>
                );
              })}
              {recent.length === 0 && (
                <div className="px-3.5 py-4 text-center text-xs text-[#737373]">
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
