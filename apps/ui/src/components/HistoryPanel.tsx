import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useVirtualizer } from '@tanstack/react-virtual';
import { api, LogEntry, SessionSummary, TerminalInfo } from '../api/client';
import { ProviderIcon } from './ProviderIcons';
import { AgentStateDot } from './WorkspaceTreePanel';
import { TakoSelect } from './TakoSelect';
import { TakoTooltip } from './TakoTooltip';
import { useTranslation } from '../i18n';
import { normalizePathKey } from '../utils/workspaceNames';
import { buildEffectiveAgentCommand, loadSettings } from '../utils/settings';
import {
  AlertCircle,
  ArchiveRestore,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  FileJson,
  FileText,
  FolderGit2,
  FolderOpen,
  ListFilter,
  LocateFixed,
  MessageSquare,
  MessageSquarePlus,
  MoreHorizontal,
  PanelsTopLeft,
  Play,
  RefreshCw,
  Search,
  Server,
  TextCursorInput,
  User,
  X,
} from 'lucide-react';

interface HistoryPanelProps {
  activeProjectId?: string;
  activeWorktreePath?: string;
  workspaceTabs?: TerminalInfo[];
  onSelectTab?: (tabId: string) => void;
  onJumpToWorkspace?: (projectId?: string, cwd?: string) => void;
  onRequestResume: (sessionId: string) => void;
}

type AgentFilterId = 'codex' | 'antigravity';
type GroupMode = 'project' | 'folder' | 'agent' | 'none';
type SortMode = 'newest' | 'oldest' | 'messages';
type SessionLimit = 25 | 50 | 100 | 0; // 0 = All

const ALL_AGENTS: AgentFilterId[] = ['codex', 'antigravity'];

const VirtualLogViewerModal: React.FC<{
  sessionId: string;
  onClose: () => void;
}> = ({ sessionId, onClose }) => {
  const { t } = useTranslation();
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const { data, isLoading } = useQuery({
    queryKey: ['session-log', sessionId],
    queryFn: () => api.getSessionLog(sessionId),
  });
  const items: LogEntry[] = data?.items ?? [];

  const rowVirtualizer = useVirtualizer({
    count: items.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => 88,
    overscan: 8,
  });

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center tako-backdrop p-3 md:p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-3xl h-[84vh] flex flex-col rounded-[10px] tako-dialog"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-4 py-3 border-b border-white/[0.08]">
          <div className="flex items-center gap-2 text-sm font-medium text-[#f0f0f0]">
            <FileText className="w-4 h-4 text-[#a3a3a3]" />
            <span>{t('history.sessionLogTitle', 'Session Log')}</span>
            <span className="text-xs text-[#737373] font-mono">
              {t('history.entriesCount', '({{count}} entries)', { count: items.length })}
            </span>
          </div>
          <button
            onClick={onClose}
            className="p-1 rounded-md hover:bg-white/[0.08] text-[#acacac] hover:text-[#f0f0f0] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div ref={scrollRef} className="flex-1 min-h-0 overflow-y-auto p-4 text-xs">
          {isLoading ? (
            <div className="text-[#acacac] text-center py-8">
              {t('history.readingJsonl', 'Reading native JSONL session log...')}
            </div>
          ) : (
            <div style={{ height: `${rowVirtualizer.getTotalSize()}px`, width: '100%', position: 'relative' }}>
              {rowVirtualizer.getVirtualItems().map((vRow) => {
                const entry = items[vRow.index];
                return (
                  <div
                    key={vRow.key}
                    data-index={vRow.index}
                    ref={rowVirtualizer.measureElement}
                    style={{
                      position: 'absolute',
                      top: 0,
                      left: 0,
                      width: '100%',
                      transform: `translateY(${vRow.start}px)`,
                      paddingBottom: '10px',
                    }}
                  >
                    <div
                      className={`rounded-lg p-3 border ${
                        entry.kind === 'user'
                          ? 'bg-white/[0.05] border-white/[0.1]'
                          : entry.kind === 'assistant'
                            ? 'bg-[#141414] border-white/[0.06]'
                            : 'bg-[#0a0a0a] border-white/[0.04] font-mono text-[11px] text-[#acacac]'
                      }`}
                    >
                      <div className="text-[10px] uppercase tracking-wider text-[#737373] mb-1">
                        {entry.kind} {entry.tool_name ? `(${entry.tool_name})` : ''}
                      </div>
                      <pre className="whitespace-pre-wrap break-words font-sans text-[#e5e5e5]">{entry.text}</pre>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

function formatRelativeTime(iso?: string): string {
  if (!iso) return '';
  const diffSec = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 1000));
  if (diffSec < 60) return 'Just now';
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days}d ago`;
  return `${Math.floor(days / 30)}mo ago`;
}

function basenameOf(p?: string): string {
  if (!p) return '';
  const parts = p.replace(/[\\/]+$/, '').split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] || p;
}

function normalizePath(p?: string): string {
  return (p ?? '').replace(/[\\/]+$/, '').replace(/\//g, '\\').toLowerCase();
}

function buildResumeCommand(sess: SessionSummary): string {
  if (sess.provider === 'antigravity') {
    return `${buildEffectiveAgentCommand('antigravity', loadSettings())} --resume ${sess.native_session_id}`;
  }
  return `${buildEffectiveAgentCommand('codex', loadSettings())} resume ${sess.native_session_id}`;
}

function compactPathOf(p?: string): string {
  if (!p) return '';
  const parts = p.replace(/\\/g, '/').split('/').filter(Boolean);
  if (parts.length >= 2) return parts.slice(-2).join('/');
  return parts[0] || p;
}

const SessionInlineDetailsCard: React.FC<{
  sess: SessionSummary;
  scope: 'workspace' | 'project' | 'all';
  activeWorktreePath?: string;
  copiedKey: string | null;
  onCopy: (key: string, value: string) => void;
  onResume: () => void;
  onHandoff: () => void;
  onOpenLog: () => void;
}> = ({ sess, scope, activeWorktreePath, copiedKey, onCopy, onResume, onHandoff, onOpenLog }) => {
  const { t } = useTranslation();
  const logQ = useQuery({
    queryKey: ['session-log', sess.id],
    queryFn: () => api.getSessionLog(sess.id),
    staleTime: 30000,
  });
  const usageQ = useQuery({
    queryKey: ['usage', '30d'],
    queryFn: () => api.getUsage('30d', false),
    staleTime: 60000,
  });

  const resolvedAccountLabel = useMemo(() => {
    if (sess.last_account?.display_name) return sess.last_account.display_name;
    if (sess.provider === 'antigravity') {
      const agy = usageQ.data?.antigravity;
      if (agy?.email) return agy.email;
      if (agy?.display_name) return agy.display_name;
    }
    return null;
  }, [sess.last_account, sess.provider, usageQ.data]);

  const latestTurns = useMemo(() => {
    const items = logQ.data?.items ?? [];
    const conv = items.filter(
      (entry) => (entry.kind === 'user' || entry.kind === 'assistant') && entry.text.trim().length > 0,
    );
    return conv.slice(-3);
  }, [logQ.data]);

  const firstPromptText = (sess.first_prompt || sess.title || '').trim();
  const resumeDisabled = sess.availability === 'source_missing';
  const worktreeLabel = sess.project_name || basenameOf(sess.raw_cwd) || t('history.ungroupedProject', 'Worktree');
  const isCurrentWorktree =
    Boolean(sess.raw_cwd && activeWorktreePath) &&
    normalizePath(sess.raw_cwd) === normalizePath(activeWorktreePath);
  // Workspace scope already identifies the current worktree; omit its redundant section.
  const showWorktreeSection = Boolean(sess.raw_cwd) && !(scope === 'workspace' && isCurrentWorktree);
  const compactWorktreePath = compactPathOf(sess.raw_cwd);
  const showCompactPathLine = Boolean(compactWorktreePath) && compactWorktreePath !== worktreeLabel;

  return (
    <div
      className="mt-2 overflow-hidden rounded-lg border border-white/[0.09] bg-[#0e0e11] shadow-sm"
      onClick={(e) => e.stopPropagation()}
      onMouseDown={(e) => e.stopPropagation()}
    >
      {/* Top Action Bar */}
      <div className="flex flex-wrap items-center gap-1.5 border-b border-white/[0.08] bg-white/[0.025] px-2.5 py-2">
        <button
          type="button"
          disabled={resumeDisabled}
          onClick={onResume}
          className="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md bg-[#f0f0f0] hover:bg-white disabled:opacity-40 px-2.5 text-[11px] font-semibold text-[#0a0a0a] transition-colors cursor-pointer"
        >
          <Play className="size-3" />
          <span>{t('history.resumeInNewTab', 'Resume in New Tab')}</span>
        </button>
        <button
          type="button"
          disabled={resumeDisabled}
          onClick={onHandoff}
          className="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md border border-white/[0.09] bg-white/[0.05] hover:bg-white/[0.1] disabled:opacity-40 px-2.5 text-[11px] font-medium text-[#e5e5e5] transition-colors cursor-pointer"
        >
          <MessageSquarePlus className="size-3" />
          <span>{t('history.handOffToAgent', 'Hand off to agent')}</span>
        </button>
        <button
          type="button"
          onClick={onOpenLog}
          className="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md px-2 text-[11px] text-[#acacac] hover:text-[#f0f0f0] hover:bg-white/[0.06] transition-colors cursor-pointer"
        >
          <FileJson className="size-3" />
          <span>{t('history.viewLog', 'View Log')}</span>
        </button>
      </div>

      {/* Receipt Sections */}
      <div className="space-y-3 p-2.5">
        {/* First Prompt Card */}
        {firstPromptText && (
          <div className="space-y-1.5">
            <div className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-[0.05em] text-[#737373]">
              <TextCursorInput className="size-3" />
              <span>{t('history.firstPrompt', 'First prompt')}</span>
            </div>
            <div className="rounded-md border border-white/[0.08] bg-white/[0.03] px-2.5 py-2 space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[10px] font-semibold uppercase tracking-[0.05em] text-[#737373]">
                  {t('history.roleYou', 'You')}
                </span>
                <button
                  type="button"
                  onClick={() => onCopy(`prompt-${sess.id}`, firstPromptText)}
                  className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10.5px] text-[#acacac] hover:text-[#f0f0f0] hover:bg-white/[0.08] transition-colors cursor-pointer"
                >
                  {copiedKey === `prompt-${sess.id}` ? (
                    <>
                      <Check className="size-3 text-emerald-400" />
                      <span className="text-emerald-400">{t('common.copied', 'Copied')}</span>
                    </>
                  ) : (
                    <>
                      <Copy className="size-3" />
                      <span>{t('common.copy', 'Copy')}</span>
                    </>
                  )}
                </button>
              </div>
              <p className="max-h-48 overflow-y-auto select-text whitespace-pre-wrap text-[12px] leading-[1.45] text-[#e5e5e5] [overflow-wrap:anywhere]">
                {firstPromptText}
              </p>
            </div>
          </div>
        )}

        {/* Latest Turns Section */}
        <div className="space-y-1.5">
          <div className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-[0.05em] text-[#737373]">
            <MessageSquare className="size-3" />
            <span>{t('history.latestTurns', 'Latest turns')}</span>
          </div>
          {logQ.isLoading ? (
            <div className="rounded-md border border-dashed border-white/[0.08] px-2.5 py-2 text-[11px] text-[#737373]">
              {t('history.loadingPreview', 'Loading conversation preview...')}
            </div>
          ) : latestTurns.length > 0 ? (
            <div className="space-y-1.5">
              {latestTurns.map((turn, idx) => {
                const isUser = turn.kind === 'user';
                return (
                  <div
                    key={`${turn.kind}-${idx}`}
                    className={`rounded-md border px-2.5 py-2 ${
                      isUser
                        ? 'border-white/[0.09] bg-white/[0.04]'
                        : 'border-white/[0.06] bg-[#141418]'
                    }`}
                  >
                    <div className="mb-1 text-[10px] font-semibold uppercase tracking-[0.05em] text-[#737373]">
                      {isUser ? t('history.roleYou', 'You') : t('history.roleAgent', 'Agent')}
                    </div>
                    <p className="line-clamp-4 select-text text-[11.5px] leading-[1.35] text-[#e5e5e5]/90 [overflow-wrap:anywhere]">
                      {turn.text}
                    </p>
                  </div>
                );
              })}
            </div>
          ) : sess.latest_preview ? (
            <div className="rounded-md border border-white/[0.06] bg-[#141418] px-2.5 py-2">
              <div className="mb-1 text-[10px] font-semibold uppercase tracking-[0.05em] text-[#737373]">
                {t('history.roleAgent', 'Agent')}
              </div>
              <p className="line-clamp-4 select-text text-[11.5px] leading-[1.35] text-[#e5e5e5]/90 [overflow-wrap:anywhere]">
                {sess.latest_preview}
              </p>
            </div>
          ) : (
            <div className="rounded-md border border-dashed border-white/[0.08] px-2.5 py-2 text-[11px] text-[#737373]">
              {t('history.noPreviewAvailable', 'No conversation preview available')}
            </div>
          )}
        </div>

        {/* Worktree Section (hidden in Workspace scope when matching current worktree) */}
        {showWorktreeSection && sess.raw_cwd && (
          <div className="space-y-1">
            <div className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-[0.05em] text-[#737373]">
              <FolderGit2 className="size-3" />
              <span>{t('history.worktreeHeading', 'Worktree')}</span>
            </div>
            <div className="grid min-w-0 gap-1 text-[11px] leading-4">
              <div className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5">
                {isCurrentWorktree && scope !== 'workspace' && (
                  <>
                    <span className="shrink-0 text-[10px] font-medium uppercase tracking-[0.04em] text-[#acacac]">
                      {t('history.currentWorktree', 'Current worktree')}
                    </span>
                    <span className="shrink-0 text-[#525252]">·</span>
                  </>
                )}
                <span className="min-w-0 text-[12px] font-medium leading-4 text-[#f0f0f0] truncate">
                  {worktreeLabel}
                </span>
              </div>
              {showCompactPathLine && (
                <TakoTooltip content={sess.raw_cwd} side="top">
                  <div className="min-w-0 truncate font-mono text-[11px] leading-4 text-[#acacac]">
                    {compactWorktreePath}
                  </div>
                </TakoTooltip>
              )}
            </div>
          </div>
        )}

        {/* Account Section */}
        <div className="space-y-1">
          <div className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-[0.05em] text-[#737373]">
            <User className="size-3" />
            <span>{t('history.accountHeading', 'Account')}</span>
          </div>
          <div
            className={`select-text text-[12px] leading-4 [overflow-wrap:anywhere] ${
              resolvedAccountLabel ? 'font-medium text-[#f0f0f0]' : 'text-[#737373]'
            }`}
          >
            {resolvedAccountLabel ?? t('history.accountUnknown', 'Unknown')}
          </div>
        </div>

        {/* Session ID footer */}
        <div className="flex items-center justify-between gap-2 pt-1.5 border-t border-white/[0.06]">
          <button
            type="button"
            onClick={() => onCopy(`id-${sess.id}`, sess.native_session_id)}
            className="font-mono text-[10.5px] text-[#737373] hover:text-[#d4d4d4] truncate inline-flex items-center gap-1 cursor-pointer"
            title={t('history.copySessionId', 'Copy session ID')}
          >
            <span>
              {sess.model ? `${sess.model} · ` : ''}
              {sess.native_session_id.slice(0, 12)}
            </span>
            {copiedKey === `id-${sess.id}` ? (
              <Check className="size-2.5 text-emerald-400" />
            ) : (
              <Copy className="size-2.5 opacity-60" />
            )}
          </button>
        </div>
      </div>
    </div>
  );
};

export const HistoryPanel: React.FC<HistoryPanelProps> = ({
  activeProjectId,
  activeWorktreePath,
  workspaceTabs = [],
  onSelectTab,
  onJumpToWorkspace,
  onRequestResume,
}) => {
  const qc = useQueryClient();
  const { t } = useTranslation();

  const [scope, setScope] = useState<'workspace' | 'project' | 'all'>('workspace');
  const [enabledAgents, setEnabledAgents] = useState<AgentFilterId[]>(ALL_AGENTS);
  const [groupMode, setGroupMode] = useState<GroupMode>('project');
  const [sortMode, setSortMode] = useState<SortMode>('newest');
  const [sessionLimit, setSessionLimit] = useState<SessionLimit>(50);
  const [accountFilter, setAccountFilter] = useState<string>('');
  const [hideEmptySessions, setHideEmptySessions] = useState(false);

  const [hostMenuOpen, setHostMenuOpen] = useState(false);
  const [viewMenuOpen, setViewMenuOpen] = useState(false);
  const [sortMenuOpen, setSortMenuOpen] = useState(false);
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({});
  const [expandedSessionId, setExpandedSessionId] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [refreshStatus, setRefreshStatus] = useState<'idle' | 'refreshing' | 'done'>('idle');
  const [lastRefreshedAt, setLastRefreshedAt] = useState<number | null>(null);
  const [refreshDetailsOpen, setRefreshDetailsOpen] = useState(false);
  const [rowMenuSessionId, setRowMenuSessionId] = useState<string | null>(null);
  const [ctxMenu, setCtxMenu] = useState<{ sess: SessionSummary; x: number; y: number } | null>(null);

  const hostMenuRef = useRef<HTMLDivElement>(null);
  const viewMenuRef = useRef<HTMLDivElement>(null);
  const sortMenuRef = useRef<HTMLDivElement>(null);
  const rowMenuRef = useRef<HTMLDivElement>(null);
  const ctxMenuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!hostMenuOpen && !viewMenuOpen && !sortMenuOpen && !rowMenuSessionId && !ctxMenu) return;
    const onMouseDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (hostMenuOpen && hostMenuRef.current && !hostMenuRef.current.contains(target)) {
        setHostMenuOpen(false);
      }
      if (viewMenuOpen && viewMenuRef.current && !viewMenuRef.current.contains(target)) {
        setViewMenuOpen(false);
      }
      if (sortMenuOpen && sortMenuRef.current && !sortMenuRef.current.contains(target)) {
        setSortMenuOpen(false);
      }
      if (rowMenuSessionId && rowMenuRef.current && !rowMenuRef.current.contains(target)) {
        setRowMenuSessionId(null);
      }
      if (ctxMenu && ctxMenuRef.current && !ctxMenuRef.current.contains(target)) {
        setCtxMenu(null);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setHostMenuOpen(false);
        setViewMenuOpen(false);
        setSortMenuOpen(false);
        setRowMenuSessionId(null);
        setCtxMenu(null);
      }
    };
    window.addEventListener('mousedown', onMouseDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('mousedown', onMouseDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [hostMenuOpen, viewMenuOpen, sortMenuOpen, rowMenuSessionId, ctxMenu]);

  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [logSessionId, setLogSessionId] = useState<string | null>(null);

  useEffect(() => {
    const tid = window.setTimeout(() => setDebouncedSearch(search.trim()), 250);
    return () => window.clearTimeout(tid);
  }, [search]);

  const accountsQ = useQuery({
    queryKey: ['accounts'],
    queryFn: api.listAccounts,
    staleTime: 30000,
  });
  const accounts = accountsQ.data?.items ?? [];

  // Shared indexed sessions cache (also used by WorkspaceTreePanel)
  const allIndexedQ = useQuery({
    queryKey: ['sessions', 'all'],
    queryFn: () => api.listSessions({}),
    staleTime: 30000,
  });
  const agentIndexCounts = useMemo(() => {
    const items = allIndexedQ.data?.items ?? [];
    let codex = 0;
    let antigravity = 0;
    for (const s of items) {
      if (s.provider === 'antigravity') antigravity++;
      else codex++;
    }
    return { codex, antigravity };
  }, [allIndexedQ.data]);

  const workspaceAvailable = Boolean(activeWorktreePath);
  const projectAvailable = Boolean(activeProjectId);
  const effectiveScope: 'workspace' | 'project' | 'all' =
    (scope === 'workspace' && !workspaceAvailable) || (scope === 'project' && !projectAvailable)
      ? 'all'
      : scope;

  const projectFilter = effectiveScope === 'all' ? undefined : activeProjectId;
  const { data, isLoading, refetch, isFetching } = useQuery({
    queryKey: ['sessions', projectFilter, accountFilter, debouncedSearch],
    queryFn: () =>
      api.listSessions({
        project_id: projectFilter,
        account_id: accountFilter || undefined,
        q: debouncedSearch || undefined,
      }),
    staleTime: 15000,
  });

  const rawSessions: SessionSummary[] = data?.items ?? [];

  const scopedSessions = useMemo(() => {
    if (effectiveScope === 'workspace' && activeWorktreePath) {
      const target = normalizePathKey(activeWorktreePath);
      return rawSessions.filter((s) => !s.raw_cwd || normalizePathKey(s.raw_cwd) === target);
    }
    return rawSessions;
  }, [rawSessions, effectiveScope, activeWorktreePath]);

  const filteredAndSortedSessions = useMemo(() => {
    const enabledSet = new Set<string>(enabledAgents);
    let list = scopedSessions.filter((s) => {
      const p = s.provider === 'antigravity' ? 'antigravity' : 'codex';
      if (!enabledSet.has(p)) return false;
      if (hideEmptySessions && !(s.title || s.first_prompt || s.latest_preview || '').trim()) {
        return false;
      }
      return true;
    });

    list = [...list].sort((a, b) => {
      if (sortMode === 'messages') {
        return (b.turn_count || 0) - (a.turn_count || 0);
      }
      const ta = new Date(a.last_active_at || 0).getTime();
      const tb = new Date(b.last_active_at || 0).getTime();
      return sortMode === 'oldest' ? ta - tb : tb - ta;
    });

    if (sessionLimit > 0 && list.length > sessionLimit) {
      return list.slice(0, sessionLimit);
    }
    return list;
  }, [scopedSessions, enabledAgents, hideEmptySessions, sortMode, sessionLimit]);

  const groupedSessions = useMemo(() => {
    if (groupMode === 'none' || search.trim().length > 0) {
      return [{ key: '__flat__', label: '', sessions: filteredAndSortedSessions }];
    }
    const map = new Map<string, { key: string; label: string; sessions: SessionSummary[] }>();
    for (const s of filteredAndSortedSessions) {
      let key = '';
      let label = '';
      if (groupMode === 'project') {
        label = s.project_name || basenameOf(s.raw_cwd) || t('history.ungroupedProject', 'Other workspace');
        key = `proj:${label.toLowerCase()}`;
      } else if (groupMode === 'folder') {
        label = basenameOf(s.raw_cwd) || s.project_name || t('history.ungroupedFolder', 'Unknown folder');
        key = `dir:${(s.raw_cwd || label).toLowerCase()}`;
      } else {
        label = s.provider === 'antigravity' ? 'Antigravity' : 'Codex';
        key = `agent:${s.provider}`;
      }
      const existing = map.get(key);
      if (existing) {
        existing.sessions.push(s);
      } else {
        map.set(key, { key, label, sessions: [s] });
      }
    }
    return Array.from(map.values());
  }, [filteredAndSortedSessions, groupMode, search, t]);

  const adjustmentCount =
    (enabledAgents.length !== ALL_AGENTS.length ? 1 : 0) +
    (groupMode !== 'project' ? 1 : 0) +
    (hideEmptySessions ? 1 : 0) +
    (sessionLimit !== 50 ? 1 : 0);

  const handleResetView = () => {
    setEnabledAgents(ALL_AGENTS);
    setGroupMode('project');
    setHideEmptySessions(false);
    setSessionLimit(50);
    setAccountFilter('');
    setViewMenuOpen(false);
  };

  const handleRescan = async () => {
    setRefreshStatus('refreshing');
    try {
      await api.rescanHistory();
      await qc.invalidateQueries({ queryKey: ['sessions'] });
      await refetch();
      setLastRefreshedAt(Date.now());
      setRefreshStatus('done');
    } catch {
      setRefreshStatus('idle');
    }
  };

  const copyText = (key: string, value: string) => {
    navigator.clipboard.writeText(value).catch(() => {});
    setCopiedKey(key);
    setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 1200);
  };

  const sortLabel =
    sortMode === 'newest'
      ? t('history.sortLastUpdated', 'Last updated')
      : sortMode === 'oldest'
        ? t('history.sortOldest', 'Oldest')
        : t('history.sortMessages', 'Most msgs');

  const countLabel = search.trim()
    ? filteredAndSortedSessions.length === 1
      ? t('history.resultCountOne', '1 result')
      : t('history.resultCount', '{{count}} results', { count: filteredAndSortedSessions.length })
    : filteredAndSortedSessions.length !== scopedSessions.length
      ? t('history.shownOfLoaded', '{{shown}} of {{count}} sessions', {
          shown: filteredAndSortedSessions.length,
          count: scopedSessions.length,
        })
      : filteredAndSortedSessions.length === 1
        ? t('history.sessionCountOne', '1 session')
        : t('history.sessionCount', '{{count}} sessions', { count: filteredAndSortedSessions.length });

  // 1-to-1 match each running terminal tab to its corresponding history session so live
  // activity indicators (working spinner / permission dot) appear on the exact active session.
  const liveTabBySessionId = useMemo(() => {
    const map = new Map<string, TerminalInfo>();
    const running = workspaceTabs.filter((tab) => tab.status === 'running');
    if (running.length === 0 || filteredAndSortedSessions.length === 0) return map;

    const usedTabs = new Set<string>();
    const tabMatchesProvider = (tab: TerminalInfo, provider: string) => {
      const cmd = (tab.command ?? '').toLowerCase();
      const title = tab.title.toLowerCase();
      return provider === 'antigravity'
        ? cmd.includes('agy') || title.includes('agy') || title.includes('antigravity')
        : cmd.includes('codex') || title.includes('codex');
    };
    const cleanTitle = (s: string) =>
      s
        .trim()
        .replace(/^(?:agy\s+)?resume:\s*/i, '')
        .replace(/(?:\.\.\.|…)+$/, '')
        .trim()
        .toLowerCase();

    // Pass 1: authoritative native_session_id from agent hook or command, else direct native resume
    for (const sess of filteredAndSortedSessions) {
      const match = running.find(
        (tab) =>
          !usedTabs.has(tab.id) &&
          Boolean(sess.native_session_id) &&
          (tab.native_session_id === sess.native_session_id ||
            (tab.command ?? '').includes(sess.native_session_id)),
      );
      if (match) {
        map.set(sess.id, match);
        usedTabs.add(match.id);
      }
    }
    for (const sess of filteredAndSortedSessions) {
      if (map.has(sess.id)) continue;
      const match = running.find(
        (tab) =>
          !usedTabs.has(tab.id) &&
          !tab.native_session_id &&
          !(tab.command ?? '').includes('[CONTEXT HANDOFF') &&
          tab.resumed_session_id === sess.id,
      );
      if (match) {
        map.set(sess.id, match);
        usedTabs.add(match.id);
      }
    }

    // Pass 2: title / first_prompt match within same provider + cwd
    for (const sess of filteredAndSortedSessions) {
      if (map.has(sess.id)) continue;
      const sessCwd = normalizePath(sess.raw_cwd);
      const sTitle = cleanTitle(sess.title || '');
      const sPrompt = cleanTitle(sess.first_prompt || '');
      const match = running.find((tab) => {
        if (usedTabs.has(tab.id) || !tabMatchesProvider(tab, sess.provider)) return false;
        if (sessCwd && normalizePath(tab.cwd) !== sessCwd) return false;
        const tTitle = cleanTitle(tab.title || '');
        if (!tTitle || tTitle === 'codex' || tTitle === 'agy' || tTitle === 'antigravity') return false;
        return (
          (sTitle && (sTitle === tTitle || sTitle.startsWith(tTitle) || tTitle.startsWith(sTitle))) ||
          (sPrompt && (sPrompt.startsWith(tTitle) || tTitle.startsWith(sPrompt)))
        );
      });
      if (match) {
        map.set(sess.id, match);
        usedTabs.add(match.id);
      }
    }

    // Pass 3: newest unmatched session in same provider + cwd updated after tab creation
    const byNewest = [...filteredAndSortedSessions].sort((a, b) =>
      (b.last_active_at || '').localeCompare(a.last_active_at || ''),
    );
    for (const tab of running) {
      if (usedTabs.has(tab.id)) continue;
      const tabCwd = normalizePath(tab.cwd);
      const tabCreatedMs = tab.created_at ? Date.parse(tab.created_at) : 0;
      const match = byNewest.find((sess) => {
        if (map.has(sess.id) || !tabMatchesProvider(tab, sess.provider)) return false;
        const sessCwd = normalizePath(sess.raw_cwd);
        if (sessCwd && tabCwd && sessCwd !== tabCwd) return false;
        if (tabCreatedMs && sess.last_active_at) {
          const sessMs = Date.parse(sess.last_active_at);
          if (!Number.isNaN(sessMs) && sessMs < tabCreatedMs - 15_000) return false;
        }
        return true;
      });
      if (match) {
        map.set(match.id, tab);
        usedTabs.add(tab.id);
      }
    }

    return map;
  }, [workspaceTabs, filteredAndSortedSessions]);

  const findMatchingLiveTab = (sess: SessionSummary): TerminalInfo | undefined =>
    liveTabBySessionId.get(sess.id);

  const renderSessionMenuItems = (sess: SessionSummary, closeMenu: () => void) => {
    const matchedTab = findMatchingLiveTab(sess);
    const resumeDisabled = sess.availability === 'source_missing';
    return (
      <>
        {matchedTab && onSelectTab && (
          <button
            type="button"
            onClick={() => {
              closeMenu();
              onSelectTab(matchedTab.id);
            }}
            className="w-full flex items-center gap-2 px-2 py-1.5 rounded-md hover:bg-white/[0.08] text-left cursor-pointer"
          >
            <LocateFixed className="size-3.5 text-[#acacac]" />
            <span>{t('history.jumpToOriginalPane', 'Jump to Original Pane')}</span>
          </button>
        )}
        <button
          type="button"
          disabled={resumeDisabled}
          onClick={() => {
            closeMenu();
            onRequestResume(sess.id);
          }}
          className="w-full flex items-center gap-2 px-2 py-1.5 rounded-md hover:bg-white/[0.08] disabled:opacity-40 text-left cursor-pointer"
        >
          <Play className="size-3.5 text-[#acacac]" />
          <span>{t('history.resumeInNewTab', 'Resume in New Tab')}</span>
        </button>
        <button
          type="button"
          disabled={resumeDisabled}
          onClick={() => {
            copyText(`cmd-${sess.id}`, buildResumeCommand(sess));
            closeMenu();
          }}
          className="w-full flex items-center gap-2 px-2 py-1.5 rounded-md hover:bg-white/[0.08] disabled:opacity-40 text-left cursor-pointer"
        >
          <Copy className="size-3.5 text-[#acacac]" />
          <span>{t('history.copyResumeCommand', 'Copy Resume Command')}</span>
        </button>
        <div className="-mx-[5px] my-1 h-px bg-white/10" />
        <button
          type="button"
          disabled={resumeDisabled}
          onClick={() => {
            closeMenu();
            onRequestResume(sess.id);
          }}
          className="w-full flex items-center gap-2 px-2 py-1.5 rounded-md hover:bg-white/[0.08] disabled:opacity-40 text-left cursor-pointer"
        >
          <MessageSquarePlus className="size-3.5 text-[#acacac]" />
          <span>{t('history.handOffToAgent', 'Hand off to agent')}</span>
        </button>
        <div className="-mx-[5px] my-1 h-px bg-white/10" />
        <button
          type="button"
          onClick={() => {
            closeMenu();
            setLogSessionId(sess.id);
          }}
          className="w-full flex items-center gap-2 px-2 py-1.5 rounded-md hover:bg-white/[0.08] text-left cursor-pointer"
        >
          <FileJson className="size-3.5 text-[#acacac]" />
          <span>{t('history.viewLog', 'View Log')}</span>
        </button>
        {sess.raw_cwd && (
          <button
            type="button"
            onClick={() => {
              closeMenu();
              void api.openExternalTerminal(sess.raw_cwd, undefined, 'explorer').catch(() => {});
            }}
            className="w-full flex items-center gap-2 px-2 py-1.5 rounded-md hover:bg-white/[0.08] text-left cursor-pointer"
          >
            <FolderOpen className="size-3.5 text-[#acacac]" />
            <span>{t('history.openWorkingDirectory', 'Open Working Directory')}</span>
          </button>
        )}
        <div className="-mx-[5px] my-1 h-px bg-white/10" />
        <button
          type="button"
          onClick={() => {
            copyText(`id-${sess.id}`, sess.native_session_id);
            closeMenu();
          }}
          className="w-full flex items-center gap-2 px-2 py-1.5 rounded-md hover:bg-white/[0.08] text-left cursor-pointer"
        >
          <Copy className="size-3.5 text-[#acacac]" />
          <span>{t('history.copySessionId', 'Copy Session ID')}</span>
        </button>
        {sess.raw_cwd && (
          <button
            type="button"
            onClick={() => {
              copyText(`cwd-${sess.id}`, sess.raw_cwd!);
              closeMenu();
            }}
            className="w-full flex items-center gap-2 px-2 py-1.5 rounded-md hover:bg-white/[0.08] text-left cursor-pointer"
          >
            <Copy className="size-3.5 text-[#acacac]" />
            <span>{t('inspector.copyPath', 'Copy path')}</span>
          </button>
        )}
      </>
    );
  };

  const renderSessionRow = (sess: SessionSummary) => {
    const mismatch = sess.account_matches_workspace_default === false;
    const isExpanded = expandedSessionId === sess.id;
    const isRowMenuOpen = rowMenuSessionId === sess.id;
    const matchedTab = findMatchingLiveTab(sess);
    const resumeDisabled = sess.availability === 'source_missing';
    const rawTabTitle = (matchedTab?.title || '').trim();
    const isGenericTabTitle =
      !rawTabTitle ||
      ['codex', 'agy', 'antigravity', 'claude', 'powershell', 'pwsh', 'cmd', 'bash', 'zsh', 'terminal'].includes(
        rawTabTitle.toLowerCase(),
      );
    const unwrapHandoffTitle = (raw: string) => {
      const m = raw.match(/^\[CONTEXT HANDOFF from session [^\s(]+\s*\(([^)]+)\)\]/i);
      if (m && m[1]?.trim()) return m[1].trim();
      const g = raw.match(/Original Goal:\s*([^|\r\n]+)/i);
      if (g && g[1]?.trim()) return g[1].trim();
      return raw;
    };
    const displayTitle = !isGenericTabTitle
      ? rawTabTitle
      : unwrapHandoffTitle((sess.title || '').trim());
    const livePreview = (matchedTab?.last_preview || sess.latest_preview || '').trim();
    const previewBody = (livePreview || sess.first_prompt || '').trim();
    const previewPrefix = livePreview
      ? t('history.previewAgentPrefix', 'Agent:')
      : t('history.previewUserPrefix', 'You:');
    const cleanTitlePrefix = displayTitle.trim().replace(/(?:\.\.\.|…)+$/, '').trim().toLowerCase();
    const previewDuplicatesTitle =
      cleanTitlePrefix.length > 0 && previewBody.toLowerCase().startsWith(cleanTitlePrefix);
    const showPreview = !isExpanded && previewBody.length > 0 && !previewDuplicatesTitle;
    const providerLabel = sess.provider === 'antigravity' ? 'Antigravity' : 'Codex';
    const isCurrentWorktree =
      Boolean(sess.raw_cwd && activeWorktreePath) &&
      normalizePath(sess.raw_cwd) === normalizePath(activeWorktreePath);
    const projectBadgeLabel = (sess.project_name || basenameOf(sess.raw_cwd) || '').trim();

    return (
      <div
        key={sess.id}
        onClick={() => setExpandedSessionId((prev) => (prev === sess.id ? null : sess.id))}
        onContextMenu={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setRowMenuSessionId(null);
          setCtxMenu({
            sess,
            x: Math.min(e.clientX, window.innerWidth - 210),
            y: Math.min(e.clientY, window.innerHeight - 280),
          });
        }}
        className="group/session-row flex w-full min-w-0 cursor-pointer flex-col border-b border-white/[0.07] px-3 py-2 text-left transition-colors hover:bg-white/[0.04]"
      >
        {/* Row 1: Title + Trailing Controls (Hover: Jump + Play + Hand off | Always: ChevronDown + MoreHorizontal) */}
        <div className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-1">
          <div
            className={`min-w-0 text-[13px] font-semibold leading-5 text-[#f0f0f0] ${
              isExpanded ? 'line-clamp-2 break-words' : 'line-clamp-1'
            }`}
          >
            {displayTitle}
          </div>
          <div className="flex shrink-0 items-center gap-0.5 relative" onClick={(e) => e.stopPropagation()}>
            {/* Hover-revealed quick actions so title keeps full width at rest */}
            <div className="flex items-center gap-0.5 max-w-0 overflow-hidden opacity-0 transition-[max-width,opacity] group-hover/session-row:max-w-none group-hover/session-row:overflow-visible group-hover/session-row:opacity-100 group-focus-within/session-row:max-w-none group-focus-within/session-row:overflow-visible group-focus-within/session-row:opacity-100">
              <TakoTooltip
                content={
                  matchedTab
                    ? t('history.jumpToOriginalPane', 'Jump to Original Pane')
                    : t('history.jumpToWorkspace', 'Jump to Workspace')
                }
                side="top"
              >
                <button
                  type="button"
                  disabled={!matchedTab && !sess.raw_cwd && !sess.project_id}
                  onClick={() => {
                    if (matchedTab && onSelectTab) {
                      onSelectTab(matchedTab.id);
                    } else if (onJumpToWorkspace && (sess.project_id || sess.raw_cwd)) {
                      onJumpToWorkspace(sess.project_id ?? undefined, sess.raw_cwd ?? undefined);
                    }
                  }}
                  className="flex size-6 items-center justify-center rounded-md text-[#e5e5e5] hover:text-white hover:bg-white/[0.1] disabled:opacity-40 cursor-pointer transition-colors"
                >
                  <LocateFixed className="size-3.5" />
                </button>
              </TakoTooltip>
              <TakoTooltip content={t('history.resumeInNewTab', 'Resume in New Tab')} side="top">
                <button
                  type="button"
                  disabled={resumeDisabled}
                  onClick={() => onRequestResume(sess.id)}
                  className="flex size-6 items-center justify-center rounded-md text-[#e5e5e5] hover:text-white hover:bg-white/[0.1] disabled:opacity-40 cursor-pointer transition-colors"
                >
                  <Play className="size-3.5" />
                </button>
              </TakoTooltip>
              <TakoTooltip content={t('history.handOffToAgent', 'Hand off to agent')} side="top">
                <button
                  type="button"
                  disabled={resumeDisabled}
                  onClick={() => onRequestResume(sess.id)}
                  className="flex size-6 items-center justify-center rounded-md text-[#e5e5e5] hover:text-white hover:bg-white/[0.1] disabled:opacity-40 cursor-pointer transition-colors"
                >
                  <MessageSquarePlus className="size-3.5" />
                </button>
              </TakoTooltip>
            </div>
            <TakoTooltip content={isExpanded ? t('history.hideDetails', 'Hide details') : t('history.showDetails', 'Show details')} side="top">
              <button
                type="button"
                onClick={() => setExpandedSessionId((prev) => (prev === sess.id ? null : sess.id))}
                className="flex size-6 items-center justify-center rounded-md text-[#e5e5e5] hover:text-white hover:bg-white/[0.1] cursor-pointer transition-colors"
              >
                <ChevronDown className={`size-3.5 transition-transform ${isExpanded ? 'rotate-180' : ''}`} />
              </button>
            </TakoTooltip>
            <div ref={isRowMenuOpen ? rowMenuRef : undefined} className="relative">
              <TakoTooltip content={t('history.moreActions', 'More Actions')} side="top">
                <button
                  type="button"
                  onClick={() => setRowMenuSessionId((prev) => (prev === sess.id ? null : sess.id))}
                  className={`flex size-6 items-center justify-center rounded-md transition-colors cursor-pointer ${
                    isRowMenuOpen
                      ? 'bg-white/[0.14] text-white'
                      : 'text-[#e5e5e5] hover:text-white hover:bg-white/[0.1]'
                  }`}
                >
                  <MoreHorizontal className="size-3.5" />
                </button>
              </TakoTooltip>
              {isRowMenuOpen && (
                <div className="absolute right-0 top-7 z-40 w-52 rounded-[10px] p-[5px] tako-menu text-xs text-[#e5e5e5] space-y-0.5">
                  {renderSessionMenuItems(sess, () => setRowMenuSessionId(null))}
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Row 2: Conversation Turn Preview (above metadata, exact "Agent: ..." format) */}
        {showPreview && (
          <p className="mt-1 text-[12px] leading-[17px] text-[#acacac] line-clamp-2">
            <span className="font-semibold text-[#e5e5e5]">{previewPrefix}</span>{' '}
            {previewBody}
          </p>
        )}

        {/* Row 3: Compact Metadata Line (Icon + Live Status + Agent + msgs · relative time) */}
        <div className="mt-1.5 flex min-w-0 items-center gap-1.5 text-[11.5px] leading-4 text-[#acacac]">
          <span className="flex size-4 shrink-0 items-center justify-center text-[#acacac]">
            <ProviderIcon provider={sess.provider} className="size-3.5" />
          </span>
          {(() => {
            if (!matchedTab) return null;
            if (
              matchedTab.status === 'exited' &&
              typeof matchedTab.exit_code === 'number' &&
              matchedTab.exit_code !== 0
            ) {
              return <AgentStateDot state="failed" size="sm" />;
            }
            if (matchedTab.status !== 'running') return null;
            if (matchedTab.activity_state === 'done') return null;
            const liveState =
              matchedTab.activity_state === 'working'
                ? 'working'
                : matchedTab.activity_state === 'permission'
                  ? 'permission'
                  : matchedTab.activity_state === 'interrupted'
                    ? 'interrupted'
                    : 'idle';
            return <AgentStateDot state={liveState} size="sm" />;
          })()}
          <span className="shrink-0">{providerLabel}</span>
          <span className="shrink-0 tabular-nums">{sess.turn_count} msgs</span>
          {sess.last_active_at && (
            <>
              <span className="shrink-0 text-[#525252]">·</span>
              <span className="shrink-0 tabular-nums text-[#acacac]">
                {formatRelativeTime(sess.last_active_at)}
              </span>
            </>
          )}
          {sess.model && (
            <>
              <span className="shrink-0 text-[#525252]">·</span>
              <span className="min-w-0 truncate text-[#acacac]">{sess.model}</span>
            </>
          )}
          {!sess.model && sess.last_account && (
            <>
              <span className="shrink-0 text-[#525252]">·</span>
              <span className="min-w-0 truncate text-[#737373]">{sess.last_account.display_name}</span>
            </>
          )}
          {mismatch && (
            <TakoTooltip
              content={t('history.mismatchTooltip', 'Last used account differs from the Project default account')}
              side="top"
            >
              <span className="inline-flex shrink-0 text-amber-400/90">
                <AlertCircle className="size-3" />
              </span>
            </TakoTooltip>
          )}
        </div>

        {/* Row 4: Context Pills (Project tab: Current worktree + ■ Project | All tab: ■ Project) */}
        {(effectiveScope === 'project' || effectiveScope === 'all') && (isCurrentWorktree || projectBadgeLabel) && (
          <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
            {effectiveScope === 'project' && isCurrentWorktree && (
              <span className="inline-flex h-5 items-center rounded border border-white/[0.1] bg-white/[0.04] px-1.5 text-[10.5px] font-medium text-[#acacac]">
                {t('history.currentWorktree', 'Current worktree')}
              </span>
            )}
            {projectBadgeLabel && (
              <span className="inline-flex h-5 max-w-full items-center gap-1.5 rounded border border-white/[0.1] bg-white/[0.04] px-1.5 text-[10.5px] font-semibold text-[#e5e5e5]">
                <span className="inline-block size-1.5 shrink-0 rounded-[1px] bg-[#acacac]" aria-hidden="true" />
                <span className="truncate">{projectBadgeLabel}</span>
              </span>
            )}
          </div>
        )}

        {/* Expanded Inline Details Card (Action Bar + First Prompt + Latest Turns + Worktree + Account) */}
        {isExpanded && (
          <SessionInlineDetailsCard
            sess={sess}
            scope={effectiveScope}
            activeWorktreePath={activeWorktreePath}
            copiedKey={copiedKey}
            onCopy={copyText}
            onResume={() => onRequestResume(sess.id)}
            onHandoff={() => onRequestResume(sess.id)}
            onOpenLog={() => setLogSessionId(sess.id)}
          />
        )}
      </div>
    );
  };

  return (
    <div className="@container/ai-vault flex flex-col h-full bg-[#171717] text-[#f0f0f0] select-none">
      {/* Header Controls */}
      <div className="px-2.5 py-2 border-b border-white/[0.06] space-y-2 shrink-0">
        <div className="flex items-center gap-1.5">
          <div className="min-w-0 flex-1">
            <div className="truncate text-xs font-semibold text-[#f0f0f0]">
              <span className="@max-[300px]/ai-vault:hidden">
                {t('history.panelTitle', 'Agent Session History')}
              </span>
              <span className="hidden @max-[300px]/ai-vault:inline">
                {t('history.panelTitleCompact', 'Agents')}
              </span>
            </div>
            <div className="truncate text-[11px] text-[#737373]">
              {t('history.panelSubtitle', 'Indexed history')}
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-1 @max-[300px]/ai-vault:gap-0.5 relative">
            {/* Host Scope Menu */}
            <div ref={hostMenuRef} className="relative">
              <TakoTooltip content={t('history.hostScopeTooltip', 'Host: Local Windows')}>
                <button
                  type="button"
                  onClick={() => {
                    setViewMenuOpen(false);
                    setHostMenuOpen((v) => !v);
                  }}
                  className={`inline-flex h-6 max-w-24 shrink-0 items-center justify-center gap-1 rounded-md px-1.5 text-[11px] font-medium transition-colors cursor-pointer @max-[340px]/ai-vault:w-6 @max-[340px]/ai-vault:px-0 ${
                    hostMenuOpen
                      ? 'bg-white/[0.12] text-[#f0f0f0]'
                      : 'text-[#f0f0f0] hover:bg-[#262626] hover:text-[#f0f0f0]'
                  }`}
                >
                  <Server className="size-3 shrink-0" />
                  <span className="min-w-0 truncate @max-[340px]/ai-vault:hidden">Local Windows</span>
                </button>
              </TakoTooltip>
              {hostMenuOpen && (
                <div className="absolute right-0 top-7 z-40 w-44 rounded-[10px] p-[5px] tako-menu text-xs text-[#e5e5e5]">
                  <div className="px-2 py-1 text-[10.5px] font-semibold text-[#acacac]">
                    {t('addProject.projectHostHeader', 'Project host')}
                  </div>
                  <button
                    type="button"
                    onClick={() => setHostMenuOpen(false)}
                    className="w-full flex items-center justify-between px-2 py-1.5 rounded-md bg-white/[0.08] text-[#f0f0f0] cursor-pointer"
                  >
                    <span>Local Windows</span>
                    <Check className="w-3.5 h-3.5 text-[#acacac]" />
                  </button>
                </div>
              )}
            </div>

            {/* Full View & Filter Menu (Agents multi-select + Group + Hide empty + Limit + Reset) */}
            <div ref={viewMenuRef} className="relative">
              <TakoTooltip content={t('history.filterViewTooltip', 'Session History view options')}>
                <button
                  type="button"
                  onClick={() => {
                    setHostMenuOpen(false);
                    setViewMenuOpen((v) => !v);
                  }}
                  className={`relative flex size-6 items-center justify-center rounded-md transition-colors cursor-pointer ${
                    viewMenuOpen || adjustmentCount > 0
                      ? 'bg-white/[0.12] text-[#f0f0f0]'
                      : 'text-[#e5e5e5] hover:text-white hover:bg-white/[0.08]'
                  }`}
                >
                  <ListFilter className="size-3" />
                  {adjustmentCount > 0 && (
                    <span className="absolute -right-1 -top-1 flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-[#f0f0f0] px-1 text-[9px] font-semibold leading-none text-[#0a0a0a]">
                      {adjustmentCount}
                    </span>
                  )}
                </button>
              </TakoTooltip>
              {viewMenuOpen && (
                <div className="absolute right-0 top-7 z-40 w-56 rounded-[10px] p-[6px] tako-menu text-xs text-[#e5e5e5] space-y-0.5">
                  {/* Agents Multi-Select Header */}
                  <div className="flex items-center justify-between px-2 py-1">
                    <span className="text-[11px] font-semibold text-[#acacac]">
                      {t('history.providerSection', 'Agents')}
                    </span>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        disabled={enabledAgents.length === ALL_AGENTS.length}
                        onClick={() => setEnabledAgents(ALL_AGENTS)}
                        className="rounded-full px-1.5 py-0.5 text-[10.5px] text-[#acacac] hover:text-white disabled:opacity-35 cursor-pointer"
                      >
                        {t('history.selectAll', 'Select all')}
                      </button>
                      <button
                        type="button"
                        disabled={enabledAgents.length === 0}
                        onClick={() => setEnabledAgents([])}
                        className="rounded-full px-1.5 py-0.5 text-[10.5px] text-[#acacac] hover:text-white disabled:opacity-35 cursor-pointer"
                      >
                        {t('history.clearAll', 'Clear')}
                      </button>
                    </div>
                  </div>
                  {ALL_AGENTS.map((agent) => {
                    const checked = enabledAgents.includes(agent);
                    return (
                      <button
                        key={agent}
                        type="button"
                        onClick={() =>
                          setEnabledAgents((prev) =>
                            prev.includes(agent) ? prev.filter((a) => a !== agent) : [...prev, agent],
                          )
                        }
                        className="w-full flex items-center justify-between px-2 py-1 rounded-md hover:bg-white/[0.08] text-left cursor-pointer"
                      >
                        <span className="flex items-center gap-2">
                          <ProviderIcon provider={agent} className="size-3.5" />
                          <span>{agent === 'antigravity' ? 'Antigravity' : 'Codex'}</span>
                        </span>
                        {checked && <Check className="w-3.5 h-3.5 text-[#f0f0f0]" />}
                      </button>
                    );
                  })}

                  <div className="-mx-[6px] my-1 h-px bg-white/10" />

                  {/* Group Mode */}
                  <div className="px-2 py-0.5 text-[11px] font-semibold text-[#acacac]">
                    {t('history.groupSection', 'Group')}
                  </div>
                  {(
                    [
                      { id: 'project', label: t('history.scopeProject', 'Project'), icon: PanelsTopLeft },
                      { id: 'folder', label: t('history.groupFolder', 'Folder'), icon: FolderOpen },
                      { id: 'agent', label: t('history.groupAgent', 'Agent'), icon: ArchiveRestore },
                      { id: 'none', label: t('history.groupNone', 'None'), icon: null },
                    ] as const
                  ).map((g) => {
                    const Icon = g.icon;
                    return (
                      <button
                        key={g.id}
                        type="button"
                        onClick={() => setGroupMode(g.id)}
                        className="w-full flex items-center justify-between px-2 py-1 rounded-md hover:bg-white/[0.08] text-left cursor-pointer"
                      >
                        <span className="flex items-center gap-2">
                          {Icon ? <Icon className="size-3.5 text-[#acacac]" /> : <span className="size-3.5" />}
                          <span>{g.label}</span>
                        </span>
                        {groupMode === g.id && <Check className="w-3.5 h-3.5 text-[#f0f0f0]" />}
                      </button>
                    );
                  })}

                  <div className="-mx-[6px] my-1 h-px bg-white/10" />

                  {/* Hide Empty + Session Limit */}
                  <button
                    type="button"
                    onClick={() => setHideEmptySessions((v) => !v)}
                    className="w-full flex items-center justify-between px-2 py-1 rounded-md hover:bg-white/[0.08] text-left cursor-pointer"
                  >
                    <span>{t('history.hideEmptySessions', 'Hide empty sessions')}</span>
                    {hideEmptySessions && <Check className="w-3.5 h-3.5 text-[#f0f0f0]" />}
                  </button>

                  <div className="flex items-center justify-between px-2 py-1 text-[11px] text-[#acacac]">
                    <span>{t('history.limitLabel', 'Show')}</span>
                    <div className="flex items-center gap-0.5">
                      {([25, 50, 100, 0] as const).map((lim) => (
                        <button
                          key={lim}
                          type="button"
                          onClick={() => setSessionLimit(lim)}
                          className={`px-1.5 py-0.5 rounded text-[10.5px] cursor-pointer ${
                            sessionLimit === lim
                              ? 'bg-white/[0.14] text-white font-medium'
                              : 'hover:bg-white/[0.07] text-[#acacac]'
                          }`}
                        >
                          {lim === 0 ? t('history.scopeAll', 'All') : lim}
                        </button>
                      ))}
                    </div>
                  </div>

                  {adjustmentCount > 0 && (
                    <>
                      <div className="-mx-[6px] my-1 h-px bg-white/10" />
                      <button
                        type="button"
                        onClick={handleResetView}
                        className="w-full text-left px-2 py-1 rounded-md hover:bg-white/[0.08] text-[#acacac] hover:text-white cursor-pointer"
                      >
                        {t('history.resetFilters', 'Reset view')}
                      </button>
                    </>
                  )}
                </div>
              )}
            </div>

            {/* Refresh Session History */}
            <TakoTooltip content={t('history.refreshTooltip', 'Refresh Session History')}>
              <button
                type="button"
                onClick={handleRescan}
                className="flex size-6 items-center justify-center rounded-md text-[#e5e5e5] hover:text-white hover:bg-white/[0.08] cursor-pointer"
              >
                <RefreshCw className={`size-3 ${isFetching ? 'animate-spin text-white' : ''}`} />
              </button>
            </TakoTooltip>
          </div>
        </div>

        {/* 3-tab Scope Segmented Control: Workspace | Project | All */}
        <div className="grid grid-cols-3 h-7 rounded-md bg-[#121215] border border-white/[0.09] overflow-hidden text-[11px]">
          {(
            [
              { id: 'workspace', label: t('history.scopeWorkspace', 'Workspace'), disabled: !workspaceAvailable },
              { id: 'project', label: t('history.scopeProject', 'Project'), disabled: !projectAvailable },
              { id: 'all', label: t('history.scopeAll', 'All'), disabled: false },
            ] as const
          ).map((tab, idx) => {
            const isSelected = effectiveScope === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                disabled={tab.disabled}
                onClick={() => setScope(tab.id)}
                className={`h-full font-medium leading-none transition-colors ${
                  idx > 0 ? 'border-l' : ''
                } ${
                  isSelected
                    ? 'bg-white/[0.11] border-white/[0.2] text-[#f0f0f0] cursor-pointer'
                    : tab.disabled
                      ? 'border-white/[0.06] text-[#f0f0f0] opacity-50 cursor-not-allowed'
                      : 'border-white/[0.06] text-[#f0f0f0]/85 hover:text-[#f0f0f0] hover:bg-white/[0.05] cursor-pointer'
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </div>

        {/* Search Input */}
        <div className="flex h-8 items-center gap-1.5 rounded-md border border-white/[0.09] bg-[#171717] px-2 focus-within:border-white/25">
          <Search className="w-3.5 h-3.5 shrink-0 text-[#737373]" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={t('history.searchPlaceholder', 'Search sessions')}
            className="flex-1 min-w-0 bg-transparent text-xs text-[#f0f0f0] placeholder:text-[#737373] focus:outline-none"
          />
          {search && (
            <button
              type="button"
              onClick={() => setSearch('')}
              className="p-0.5 rounded text-[#737373] hover:text-[#f0f0f0] cursor-pointer"
            >
              <X className="w-3 h-3" />
            </button>
          )}
        </div>

        {/* Account Filter Dropdown (All accounts) */}
        <TakoSelect
          value={accountFilter}
          onChange={setAccountFilter}
          className="w-full"
          options={[
            { value: '', label: t('history.allAccounts', 'All accounts') },
            ...accounts.map((acc) => {
              const label =
                acc.email && (/^[0-9a-f]{12,64}$/i.test(acc.display_name) || acc.display_name === 'Codex Default')
                  ? acc.email
                  : acc.display_name;
              return { value: acc.id, label: `${label} (${acc.provider})` };
            }),
          ]}
        />
      </div>

      {/* History Refreshed Status Banner (✓ History refreshed | Just now v) */}
      {refreshStatus !== 'idle' && (
        <div className="shrink-0 border-b border-white/[0.07] bg-[#171717]">
          <button
            type="button"
            onClick={() => setRefreshDetailsOpen((v) => !v)}
            className="flex h-7 w-full items-center justify-between gap-2 px-3 text-[11px] text-[#acacac] hover:bg-white/[0.04] transition-colors cursor-pointer"
          >
            <span className="flex items-center gap-1.5 min-w-0 truncate">
              {refreshStatus === 'refreshing' ? (
                <RefreshCw className="size-3 animate-spin text-[#acacac] shrink-0" />
              ) : (
                <Check className="size-3 text-[#acacac] shrink-0" />
              )}
              <span className="truncate">
                {refreshStatus === 'refreshing'
                  ? t('history.refreshingHistory', 'Refreshing history...')
                  : t('history.historyRefreshed', 'History refreshed')}
              </span>
            </span>
            <span className="flex items-center gap-1 shrink-0 text-[#acacac]">
              <span>
                {lastRefreshedAt && Date.now() - lastRefreshedAt < 45000
                  ? t('history.justNow', 'Just now')
                  : lastRefreshedAt
                    ? formatRelativeTime(new Date(lastRefreshedAt).toISOString())
                    : ''}
              </span>
              <ChevronDown
                className={`size-3 transition-transform ${refreshDetailsOpen ? 'rotate-180' : ''}`}
              />
            </span>
          </button>
          {refreshDetailsOpen && (
            <div className="px-3 pb-3 pt-1.5 space-y-2.5 border-t border-white/[0.06]">
              {(
                [
                  { id: 'codex', label: 'Codex', count: agentIndexCounts.codex },
                  { id: 'antigravity', label: 'Antigravity', count: agentIndexCounts.antigravity },
                ] as const
              ).map((row) => (
                <div key={row.id} className="space-y-1">
                  <div className="flex items-center justify-between text-xs">
                    <span className="flex items-center gap-2 text-[#e5e5e5] font-medium">
                      <ProviderIcon provider={row.id} className="size-3.5" />
                      <span>{row.label}</span>
                    </span>
                    <span className="flex items-center gap-1.5 font-mono text-[11px] tabular-nums text-[#acacac]">
                      <span>
                        {row.count} / {row.count}
                      </span>
                      {refreshStatus === 'refreshing' ? (
                        <RefreshCw className="size-3 animate-spin text-[#acacac]" />
                      ) : (
                        <Check className="size-3.5 text-emerald-400" />
                      )}
                    </span>
                  </div>
                  <div className="h-[3px] w-full rounded-full bg-white/[0.1] overflow-hidden">
                    <div
                      className={`h-full rounded-full bg-[#f0f0f0] transition-all duration-300 ${
                        refreshStatus === 'refreshing' ? 'w-2/3 animate-pulse' : 'w-full'
                      }`}
                    />
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Session List Bar: Count + Sort Dropdown */}
      {!isLoading && scopedSessions.length > 0 && (
        <div className="flex h-8 shrink-0 items-center justify-between gap-2 border-b border-white/[0.07] bg-white/[0.03] pl-3 pr-1.5">
          <span className="min-w-0 flex-1 truncate text-xs font-semibold tabular-nums text-[#e5e5e5]">
            {countLabel}
          </span>
          <div ref={sortMenuRef} className="relative">
            <button
              type="button"
              onClick={() => setSortMenuOpen((v) => !v)}
              className="flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-medium text-[#d4d4d4] hover:bg-white/[0.08] cursor-pointer"
            >
              <span>{sortLabel}</span>
              <ChevronDown className="size-3 text-[#acacac]" />
            </button>
            {sortMenuOpen && (
              <div className="absolute right-0 top-7 z-40 w-36 rounded-[10px] p-[5px] tako-menu text-xs text-[#e5e5e5]">
                {(
                  [
                    { id: 'newest', label: t('history.sortLastUpdated', 'Last updated') },
                    { id: 'oldest', label: t('history.sortOldest', 'Oldest') },
                    { id: 'messages', label: t('history.sortMessages', 'Most msgs') },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => {
                      setSortMode(opt.id);
                      setSortMenuOpen(false);
                    }}
                    className="w-full flex items-center justify-between px-2 py-1 rounded-md hover:bg-white/[0.08] text-left cursor-pointer"
                  >
                    <span>{opt.label}</span>
                    {sortMode === opt.id && <Check className="size-3 text-[#f0f0f0]" />}
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Grouped Session List */}
      <div className="flex-1 min-h-0 overflow-y-auto">
        {isLoading && (
          <div className="text-xs text-[#737373] text-center py-6">
            {t('history.loading', 'Loading session history...')}
          </div>
        )}
        {!isLoading && filteredAndSortedSessions.length === 0 && (
          <div className="text-xs text-[#737373] text-center py-8 px-3">
            {t('history.empty', 'No sessions found in this scope.')}
          </div>
        )}
        {!isLoading &&
          filteredAndSortedSessions.length > 0 &&
          groupedSessions.map((grp) => {
            if (grp.key === '__flat__') {
              return <div key="__flat__">{grp.sessions.map(renderSessionRow)}</div>;
            }
            const collapsed = Boolean(collapsedGroups[grp.key]);
            return (
              <div key={grp.key}>
                {/* Collapsible Group Header (VaultGroupHeader) */}
                <button
                  type="button"
                  onClick={() =>
                    setCollapsedGroups((prev) => ({ ...prev, [grp.key]: !prev[grp.key] }))
                  }
                  aria-expanded={!collapsed}
                  className="sticky top-0 z-10 flex h-8 w-full items-center gap-2 border-b border-white/[0.07] bg-[#1c1c1c]/95 backdrop-blur-xs px-3 text-left text-xs font-semibold text-[#f0f0f0] transition-colors hover:bg-[#242424] cursor-pointer"
                >
                  <ChevronRight
                    className={`size-3.5 shrink-0 text-[#acacac] transition-transform ${
                      !collapsed ? 'rotate-90' : ''
                    }`}
                  />
                  <span className="min-w-0 flex-1 truncate">{grp.label}</span>
                  <span className="rounded-full bg-white/[0.08] px-2 py-0.5 text-[11px] font-medium tabular-nums leading-none text-[#d4d4d4]">
                    {grp.sessions.length}
                  </span>
                </button>
                {!collapsed && <div>{grp.sessions.map(renderSessionRow)}</div>}
              </div>
            );
          })}
      </div>

      {ctxMenu &&
        createPortal(
          <div
            ref={ctxMenuRef}
            style={{ position: 'fixed', left: ctxMenu.x, top: ctxMenu.y }}
            className="z-[96] w-52 rounded-[10px] p-[5px] tako-menu text-xs text-[#e5e5e5] space-y-0.5"
          >
            {renderSessionMenuItems(ctxMenu.sess, () => setCtxMenu(null))}
          </div>,
          document.body,
        )}

      {logSessionId && <VirtualLogViewerModal sessionId={logSessionId} onClose={() => setLogSessionId(null)} />}
    </div>
  );
};
