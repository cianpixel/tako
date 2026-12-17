import { RetainedOverlay } from '../overlays/RadixOverlays';
import React, { useMemo, useRef, useState } from 'react';
import { useInfiniteQuery } from '@tanstack/react-query';
import { useVirtualizer } from '@tanstack/react-virtual';
import { ChevronDown, Copy, Loader2, RefreshCw, X } from 'lucide-react';
import { api, type GitHistoryCommit } from '../../api/client';
import { useTranslation } from '../../i18n';
import { copyTextToClipboard } from '../../utils/clipboard';
import { setSourceControlState, useSourceControlField } from './sourceControlState';
import { ExplorerContextMenu, type ExplorerMenuTarget } from './ExplorerContextMenu';

function projectGraph(commits: GitHistoryCommit[]) {
  const lanes: string[] = [];
  return commits.map(commit => {
    let column = lanes.indexOf(commit.hash); if (column < 0) { column = lanes.length; lanes.push(commit.hash); }
    const before = lanes.slice(); lanes.splice(column, 1);
    commit.parents.forEach((parent, index) => { if (!lanes.includes(parent)) lanes.splice(Math.min(column + index, lanes.length), 0, parent); });
    return { column, before, after: lanes.slice(), commit };
  });
}
const colors = ['#81b88b', '#75beff', '#e2c08d', '#c586c0', '#acacac'];
export function SourceControlHistory({ cwd, onClose }: { cwd: string; onClose: () => void }) {
  const { t } = useTranslation(); const scroll = useRef<HTMLDivElement>(null);
  const selected = useSourceControlField(cwd, 'commit');
  const [menu, setMenu] = useState<{ target: ExplorerMenuTarget; commit: GitHistoryCommit } | null>(null);
  const history = useInfiniteQuery({
    queryKey: ['workspace-git-history', cwd], initialPageParam: 0,
    queryFn: ({ pageParam }) => api.workspaceGitHistory(cwd, pageParam),
    getNextPageParam: (last, pages) => last.has_more ? pages.reduce((count, page) => count + page.items.length, 0) : undefined,
    staleTime: 30_000
  });
  const commits = useMemo(() => history.data?.pages.flatMap(page => page.items ?? []) ?? [], [history.data]);
  const graph = useMemo(() => projectGraph(commits), [commits]);
  const virtual = useVirtualizer({ count: graph.length, getScrollElement: () => scroll.current, estimateSize: () => 44, overscan: 6, getItemKey: index => graph[index].commit.hash });
  const choose = (commit: GitHistoryCommit) => setSourceControlState(cwd, { commit: commit.hash, scope: 'commit', selected: [] });
  return <div className="flex h-[230px] max-h-[40dvh] min-h-32 shrink-0 flex-col border-t border-white/10">
    <div className="flex h-8 shrink-0 items-center gap-2 px-3 text-[11px]"><span className="flex-1">{t('inspector.gitGraph', 'Commit graph & history')}</span><button aria-label={t('common.refresh', 'Refresh')} onClick={() => void history.refetch()} className="p-1"><RefreshCw size={12} /></button><button aria-label={t('common.close', 'Close')} onClick={onClose} className="p-1"><X size={13} /></button></div>
    {history.isError && <div role="alert" className="px-3 py-2 text-[11px] text-rose-400">{history.error.message}<button className="ml-2 underline" onClick={() => void history.refetch()}>{t('explorer.retry', 'Retry')}</button></div>}
    {history.isPending && <div role="status" className="flex items-center gap-2 px-3 py-2 text-xs text-[#888]"><Loader2 size={13} className="animate-spin" />{t('sc.loadingHistory', 'Loading history…')}</div>}
    <div ref={scroll} role="listbox" aria-label={t('inspector.gitGraph', 'Commit graph & history')} className="min-h-0 flex-1 overflow-auto" onScroll={event => { const node = event.currentTarget; if (node.scrollHeight - node.scrollTop - node.clientHeight < 200 && history.hasNextPage && !history.isFetchingNextPage) void history.fetchNextPage(); }}>
      <div style={{ height: virtual.getTotalSize(), position: 'relative' }}>{virtual.getVirtualItems().map(item => {
        const row = graph[item.index]; const { commit, column } = row;
        const width = Math.min(88, Math.max(24, Math.max(row.before.length, row.after.length) * 12 + 8));
        return <button type="button" role="option" aria-selected={selected === commit.hash} key={item.key} title={`${commit.hash}\n${commit.subject}\n${commit.author}`} onClick={() => choose(commit)}
          onContextMenu={event => { event.preventDefault(); setMenu({ commit, target: { entry: null, anchor: event.currentTarget, x: event.clientX, y: event.clientY } }); }}
          onKeyDown={event => { if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); const next = Math.max(0, Math.min(graph.length - 1, item.index + (event.key === 'ArrowDown' ? 1 : -1))); virtual.scrollToIndex(next, { align: 'auto' }); requestAnimationFrame(() => scroll.current?.querySelector<HTMLButtonElement>(`[data-commit="${graph[next].commit.hash}"]`)?.focus()); } }}
          data-commit={commit.hash} className={`absolute left-0 flex w-full items-center gap-1 px-2 text-left ${selected === commit.hash ? 'bg-[#353b48]' : 'hover:bg-white/[0.045]'}`} style={{ top: 0, height: item.size, transform: `translateY(${item.start}px)` }}>
          <svg width={width} height="44" aria-hidden="true" className="shrink-0 overflow-hidden">
            {row.before.map((hash, index) => hash === commit.hash ? <path key={hash} d={`M${index * 12 + 8},0 V22`} stroke={colors[index % colors.length]} fill="none" /> : <path key={hash} d={`M${index * 12 + 8},0 L${Math.max(0, row.after.indexOf(hash)) * 12 + 8},44`} stroke={colors[index % colors.length]} fill="none" />)}
            {commit.parents.map(parent => <path key={parent} d={`M${column * 12 + 8},22 L${Math.max(0, row.after.indexOf(parent)) * 12 + 8},44`} stroke={colors[column % colors.length]} fill="none" />)}
            <circle cx={column * 12 + 8} cy="22" r="3.5" fill={colors[column % colors.length]} />
          </svg>
          <span className="min-w-0 flex-1"><span className="block truncate text-xs">{commit.subject}</span><span className="block truncate text-[10px] text-[#888]">{commit.hash.slice(0, 7)} · {commit.author}{commit.refs ? ` · ${commit.refs}` : ''}</span></span>
        </button>;
      })}</div>
      {!history.isPending && !history.isError && !commits.length && <p className="px-3 py-3 text-xs text-[#888]">{t('sc.noCommits', 'No commits yet')}</p>}
      {history.hasNextPage && <button disabled={history.isFetchingNextPage} onClick={() => void history.fetchNextPage()} className="flex w-full items-center justify-center gap-1 py-2 text-[11px] text-[#aaa]">{history.isFetchingNextPage ? <Loader2 size={12} className="animate-spin" /> : <ChevronDown size={12} />}{t('explorer.loadMore', 'Load More')}</button>}
    </div>
    <RetainedOverlay>{menu && <ExplorerContextMenu target={menu.target} onClose={() => setMenu(null)} items={[
      { id: 'view', label: t('sc.viewCommit', 'View commit changes'), icon: <ChevronDown />, run: () => choose(menu.commit) },
      { id: 'hash', label: t('sc.copyHash', 'Copy commit hash'), icon: <Copy />, run: () => { void copyTextToClipboard(menu.commit.hash).catch(error => setSourceControlState(cwd, { error: String(error) })); } },
      { id: 'message', label: t('sc.copyMessage', 'Copy commit message'), icon: <Copy />, run: () => { void copyTextToClipboard(menu.commit.subject).catch(error => setSourceControlState(cwd, { error: String(error) })); } },
    ]} />}</RetainedOverlay>
  </div>;
}
