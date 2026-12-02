import React, { useMemo, useRef, useState } from 'react';
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import { useVirtualizer } from '@tanstack/react-virtual';
import {
  Check,
  ChevronDown,
  Copy,
  FileDiff,
  GitGraph,
  Loader2,
  RefreshCw,
  Search,
  X,
} from 'lucide-react';
import { api, type GitHistoryCommit, type WorkspaceDiffTarget } from '../../api/client';
import { useTranslation } from '../../i18n';
import { copyTextToClipboard } from '../../utils/clipboard';
import { SourceControlFileIcon } from '../inspector/SourceControlFileIcon';
import { formatRelativeAge } from '../inspector/sourceControlLogic';
import { setSourceControlState } from '../inspector/sourceControlState';

const LANE_COLORS = ['#81b88b', '#75beff', '#e2c08d', '#c586c0', '#f48771', '#4ec9b0'];

function projectGraph(commits: GitHistoryCommit[]) {
  const lanes: string[] = [];
  return commits.map(commit => {
    let column = lanes.indexOf(commit.hash);
    if (column < 0) {
      column = lanes.length;
      lanes.push(commit.hash);
    }
    const before = lanes.slice();
    lanes.splice(column, 1);
    commit.parents.forEach((parent, index) => {
      if (!lanes.includes(parent)) {
        lanes.splice(Math.min(column + index, lanes.length), 0, parent);
      }
    });
    return { column, before, after: lanes.slice(), commit };
  });
}

function parseRefBadges(refs: string): { label: string; kind: 'head' | 'tag' | 'remote' | 'branch' }[] {
  if (!refs.trim()) return [];
  return refs
    .split(',')
    .map(part => part.trim())
    .filter(Boolean)
    .map(part => {
      if (part.startsWith('HEAD -> ')) return { label: part.slice(8), kind: 'head' as const };
      if (part === 'HEAD') return { label: 'HEAD', kind: 'head' as const };
      if (part.startsWith('tag: ')) return { label: part.slice(5), kind: 'tag' as const };
      if (part.includes('/')) return { label: part, kind: 'remote' as const };
      return { label: part, kind: 'branch' as const };
    });
}

export function GitGraphPane({
  cwd,
  onOpenDiff,
}: {
  cwd: string;
  onOpenDiff?: (cwd: string, target: WorkspaceDiffTarget, opts?: { preview?: boolean; splitRight?: boolean }) => void;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const scrollRef = useRef<HTMLDivElement>(null);
  const [filter, setFilter] = useState('');
  const [selectedCommit, setSelectedCommit] = useState<GitHistoryCommit | null>(null);
  const [copiedHash, setCopiedHash] = useState('');

  const historyQ = useInfiniteQuery({
    queryKey: ['workspace-git-history', cwd],
    initialPageParam: 0,
    queryFn: ({ pageParam }) => api.workspaceGitHistory(cwd, pageParam),
    getNextPageParam: (last, pages) =>
      last.has_more ? pages.reduce((count, page) => count + page.items.length, 0) : undefined,
    staleTime: 30_000,
  });

  const allCommits = useMemo(() => historyQ.data?.pages.flatMap(page => page.items ?? []) ?? [], [historyQ.data]);
  const normalizedFilter = filter.trim().toLowerCase();
  const commits = useMemo(
    () =>
      normalizedFilter
        ? allCommits.filter(
            c =>
              c.subject.toLowerCase().includes(normalizedFilter) ||
              c.hash.toLowerCase().startsWith(normalizedFilter) ||
              c.author.toLowerCase().includes(normalizedFilter) ||
              c.refs.toLowerCase().includes(normalizedFilter),
          )
        : allCommits,
    [allCommits, normalizedFilter],
  );
  const graph = useMemo(() => projectGraph(commits), [commits]);

  const activeCommit = selectedCommit ?? commits[0] ?? null;
  const commitFilesQ = useQuery({
    queryKey: ['workspace-git-compare', cwd, activeCommit?.hash ?? '', true],
    queryFn: () => api.workspaceGitCompare(cwd, { commit: activeCommit!.hash }),
    enabled: Boolean(activeCommit?.hash),
    staleTime: 30_000,
  });

  const virtual = useVirtualizer({
    count: graph.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => 34,
    overscan: 14,
    getItemKey: index => graph[index].commit.hash,
  });

  const handleCopyHash = (hash: string) => {
    void copyTextToClipboard(hash).then(() => {
      setCopiedHash(hash);
      window.setTimeout(() => setCopiedHash(cur => (cur === hash ? '' : cur)), 1400);
    });
  };

  const openCommitAllDiffs = (commit: GitHistoryCommit) => {
    onOpenDiff?.(
      cwd,
      { path: '', staged: false, untracked: false, committed: true, commit: commit.hash, scope: 'committed' },
      { preview: false },
    );
  };

  const focusCommitInSourceControl = (commit: GitHistoryCommit) => {
    setSourceControlState(cwd, {
      scope: 'commit',
      commit: commit.hash,
      commitMeta: {
        hash: commit.hash,
        subject: commit.subject,
        author: commit.author,
        timestamp: commit.timestamp,
      },
      selected: [],
    });
  };

  return (
    <div className="flex h-full min-h-0 flex-col bg-[#141414] text-[#e5e5e5] select-none">
      {/* Top Toolbar */}
      <div className="flex h-10 shrink-0 items-center gap-2 border-b border-white/[0.07] bg-[#171717] px-3">
        <GitGraph size={14} className="shrink-0 text-[#acacac]" />
        <span className="text-xs font-semibold text-[#f0f0f0]">{t('inspector.gitGraph', 'Git Graph')}</span>
        <span className="text-[11px] tabular-nums text-[#777]">{commits.length}</span>

        <div className="relative ml-auto flex w-64 max-w-[45%] items-center">
          <Search size={12} className="pointer-events-none absolute left-2 text-[#777]" />
          <input
            value={filter}
            onChange={e => setFilter(e.target.value)}
            placeholder={t('sc.filterCommits', 'Filter commits, author, ref…')}
            aria-label={t('sc.filterCommits', 'Filter commits')}
            className="h-7 w-full rounded border border-white/10 bg-[#1f1f1f] pl-7 pr-6 text-xs text-[#e5e5e5] placeholder:text-[#777] outline-none focus:border-white/25"
          />
          {filter && (
            <button
              type="button"
              onClick={() => setFilter('')}
              aria-label={t('common.clear', 'Clear')}
              className="absolute right-1.5 text-[#888] hover:text-white"
            >
              <X size={12} />
            </button>
          )}
        </div>

        <button
          type="button"
          onClick={() => void historyQ.refetch()}
          title={t('common.refresh', 'Refresh')}
          aria-label={t('common.refresh', 'Refresh')}
          className="flex size-7 items-center justify-center rounded text-[#acacac] hover:bg-white/[0.08] hover:text-white"
        >
          <RefreshCw size={13} className={historyQ.isFetching ? 'animate-spin' : ''} />
        </button>
      </div>

      {/* Main Split: Left Graph Table | Right Commit Inspector */}
      <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
        <div
          ref={scrollRef}
          onScroll={event => {
            const node = event.currentTarget;
            if (node.scrollHeight - node.scrollTop - node.clientHeight < 240 && historyQ.hasNextPage && !historyQ.isFetchingNextPage) {
              void historyQ.fetchNextPage();
            }
          }}
          className="min-h-0 flex-1 overflow-auto"
        >
          {historyQ.isPending && (
            <div className="flex items-center gap-2 p-4 text-xs text-[#888]">
              <Loader2 size={14} className="animate-spin" />
              {t('sc.loadingHistory', 'Loading history…')}
            </div>
          )}
          {historyQ.isError && (
            <div role="alert" className="p-4 text-xs text-rose-400">
              {historyQ.error.message}
              <button type="button" className="ml-2 underline" onClick={() => void historyQ.refetch()}>
                {t('explorer.retry', 'Retry')}
              </button>
            </div>
          )}

          <div style={{ height: virtual.getTotalSize(), position: 'relative' }}>
            {virtual.getVirtualItems().map(item => {
              const row = graph[item.index];
              const { commit, column } = row;
              const isSelected = activeCommit?.hash === commit.hash;
              const laneCount = Math.max(row.before.length, row.after.length, column + 1);
              const svgWidth = Math.min(180, Math.max(28, laneCount * 14 + 12));
              const badges = parseRefBadges(commit.refs);

              return (
                <button
                  key={item.key}
                  type="button"
                  onClick={() => setSelectedCommit(commit)}
                  onDoubleClick={() => openCommitAllDiffs(commit)}
                  style={{
                    position: 'absolute',
                    top: 0,
                    left: 0,
                    width: '100%',
                    height: item.size,
                    transform: `translateY(${item.start}px)`,
                  }}
                  className={`flex items-center gap-2 px-3 text-left text-xs transition-colors ${
                    isSelected ? 'bg-white/[0.10] text-white' : 'text-[#d4d4d4] hover:bg-white/[0.04]'
                  }`}
                >
                  {!normalizedFilter && (
                    <svg width={svgWidth} height="34" aria-hidden="true" className="shrink-0 overflow-hidden">
                      {row.before.map((hash, idx) =>
                        hash === commit.hash ? (
                          <path key={hash} d={`M${idx * 14 + 10},0 V17`} stroke={LANE_COLORS[idx % LANE_COLORS.length]} strokeWidth="1.5" fill="none" />
                        ) : (
                          <path
                            key={hash}
                            d={`M${idx * 14 + 10},0 L${Math.max(0, row.after.indexOf(hash)) * 14 + 10},34`}
                            stroke={LANE_COLORS[idx % LANE_COLORS.length]}
                            strokeWidth="1.5"
                            fill="none"
                          />
                        ),
                      )}
                      {commit.parents.map(parent => (
                        <path
                          key={parent}
                          d={`M${column * 14 + 10},17 L${Math.max(0, row.after.indexOf(parent)) * 14 + 10},34`}
                          stroke={LANE_COLORS[column % LANE_COLORS.length]}
                          strokeWidth="1.5"
                          fill="none"
                        />
                      ))}
                      <circle cx={column * 14 + 10} cy={17} r="3.5" fill={LANE_COLORS[column % LANE_COLORS.length]} />
                    </svg>
                  )}

                  <div className="flex min-w-0 flex-1 items-center gap-1.5">
                    {badges.map(badge => (
                      <span
                        key={`${badge.kind}:${badge.label}`}
                        className={`shrink-0 rounded px-1.5 py-0.5 font-mono text-[10px] font-medium ${
                          badge.kind === 'head'
                            ? 'bg-emerald-500/20 text-emerald-300'
                            : badge.kind === 'tag'
                              ? 'bg-amber-500/20 text-amber-300'
                              : badge.kind === 'remote'
                                ? 'bg-sky-500/15 text-sky-300'
                                : 'bg-white/10 text-[#d4d4d4]'
                        }`}
                      >
                        {badge.label}
                      </span>
                    ))}
                    <span className="min-w-0 flex-1 truncate">{commit.subject}</span>
                  </div>

                  <span className="hidden w-28 shrink-0 truncate text-[11px] text-[#888] sm:inline">{commit.author}</span>
                  <span className="w-10 shrink-0 text-right text-[10.5px] tabular-nums text-[#777]">
                    {formatRelativeAge(commit.timestamp)}
                  </span>
                  <span className="w-16 shrink-0 text-right font-mono text-[10.5px] text-[#888]">
                    {commit.hash.slice(0, 7)}
                  </span>
                </button>
              );
            })}
          </div>

          {historyQ.hasNextPage && (
            <button
              type="button"
              disabled={historyQ.isFetchingNextPage}
              onClick={() => void historyQ.fetchNextPage()}
              className="flex w-full items-center justify-center gap-1.5 py-2.5 text-xs text-[#aaa] hover:bg-white/[0.04] hover:text-white"
            >
              {historyQ.isFetchingNextPage ? <Loader2 size={12} className="animate-spin" /> : <ChevronDown size={12} />}
              {t('explorer.loadMore', 'Load More')}
            </button>
          )}
        </div>

        {/* Right Commit Details & Files Drawer */}
        {activeCommit && (
          <div className="flex h-64 shrink-0 flex-col border-t border-white/[0.07] bg-[#171717] lg:h-auto lg:w-80 lg:border-l lg:border-t-0">
            <div className="border-b border-white/[0.07] p-3">
              <div className="text-xs font-semibold leading-5 text-[#f0f0f0]">{activeCommit.subject}</div>
              <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px] text-[#888]">
                <button
                  type="button"
                  onClick={() => handleCopyHash(activeCommit.hash)}
                  title={t('sc.copyHash', 'Copy commit hash')}
                  className="inline-flex items-center gap-1 rounded bg-white/[0.06] px-1.5 py-0.5 font-mono text-[10.5px] text-[#d4d4d4] hover:bg-white/[0.12]"
                >
                  {activeCommit.hash.slice(0, 7)}
                  {copiedHash === activeCommit.hash ? <Check size={10} className="text-emerald-400" /> : <Copy size={10} />}
                </button>
                <span className="truncate">{activeCommit.author}</span>
                <span>{formatRelativeAge(activeCommit.timestamp)}</span>
              </div>
              <div className="mt-2 flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => openCommitAllDiffs(activeCommit)}
                  className="inline-flex h-6 items-center gap-1 rounded border border-white/10 bg-white/[0.05] px-2 text-[11px] text-[#e5e5e5] hover:bg-white/[0.12]"
                >
                  <FileDiff size={11} />
                  {t('inspector.viewAll', 'View all diffs')}
                </button>
                <button
                  type="button"
                  onClick={() => focusCommitInSourceControl(activeCommit)}
                  className="inline-flex h-6 items-center gap-1 rounded border border-white/10 bg-transparent px-2 text-[11px] text-[#acacac] hover:bg-white/[0.08] hover:text-white"
                >
                  {t('sc.showInSourceControl', 'Inspect in sidebar')}
                </button>
              </div>
            </div>

            <div className="flex items-center justify-between border-b border-white/[0.05] px-3 py-1.5 text-[10.5px] font-semibold uppercase tracking-wider text-[#888]">
              <span>{t('sc.commitFiles', 'Changed files')}</span>
              <span className="tabular-nums">{commitFilesQ.data?.files?.length ?? 0}</span>
            </div>

            <div className="min-h-0 flex-1 overflow-auto py-1">
              {commitFilesQ.isPending && (
                <div className="flex items-center gap-2 px-3 py-2 text-xs text-[#888]">
                  <Loader2 size={12} className="animate-spin" />
                  {t('sc.loadingChanges', 'Loading changes…')}
                </div>
              )}
              {(commitFilesQ.data?.files ?? []).map(file => {
                const name = file.path.split('/').pop() || file.path;
                const dir = file.path.includes('/') ? file.path.slice(0, file.path.lastIndexOf('/')) : '';
                const color = file.status === 'D' ? '#c74e39' : file.status === 'A' ? '#81b88b' : '#e2c08d';
                return (
                  <button
                    key={file.path}
                    type="button"
                    title={file.orig_path ? `${file.orig_path} → ${file.path}` : file.path}
                    onMouseEnter={() => {
                      void queryClient.prefetchQuery({
                        queryKey: [
                          'workspace-git-file-diff',
                          cwd,
                          file.path,
                          false,
                          false,
                          true,
                          '',
                          activeCommit.hash,
                          'omitPatch',
                        ],
                        queryFn: () =>
                          api.workspaceGitFileDiff(cwd, file.path, {
                            staged: false,
                            untracked: false,
                            committed: true,
                            originalPath: file.orig_path,
                            commit: activeCommit.hash,
                            baseOID: commitFilesQ.data?.base_oid,
                            headOID: commitFilesQ.data?.head_oid,
                            omitPatch: true,
                          }),
                        staleTime: Infinity,
                      });
                    }}
                    onClick={() =>
                      onOpenDiff?.(
                        cwd,
                        {
                          path: file.path,
                          staged: false,
                          untracked: false,
                          committed: true,
                          originalPath: file.orig_path,
                          commit: activeCommit.hash,
                          baseOID: commitFilesQ.data?.base_oid,
                          headOID: commitFilesQ.data?.head_oid,
                        },
                        { preview: true },
                      )
                    }
                    className="flex h-7 w-full items-center gap-1.5 px-3 text-left text-xs text-[#e0e0e0] hover:bg-white/[0.05]"
                  >
                    <SourceControlFileIcon path={file.path} color={color} size={13} />
                    <span className="min-w-0 flex-1 truncate">
                      <span>{name}</span>
                      {dir && <span className="ml-1.5 text-[10px] text-[#777]">{dir}</span>}
                    </span>
                    <span className="flex shrink-0 items-center gap-1 text-[10px] tabular-nums">
                      {!!file.additions && <span className="text-[#81b88b]">+{file.additions}</span>}
                      {!!file.deletions && <span className="text-[#c74e39]">-{file.deletions}</span>}
                      <span className="w-3 text-center font-bold" style={{ color }}>
                        {file.status}
                      </span>
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
