import { useInspectorActive } from './InspectorActivity';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  Check,
  ChevronDown,
  ChevronsUpDown,
  GitGraph,
  List,
  ListTree,
  MoreHorizontal,
  RefreshCw,
  Search,
  Settings2,
  X,
} from 'lucide-react';
import { api, type GitHistoryCommit } from '../../api/client';
import { useTranslation } from '../../i18n';
import { formatRefLabel, formatRelativeAge } from './sourceControlLogic';
import type { SourceControlCommitMeta } from './sourceControlState';
import {
  ORCA_MENU_ITEM,
  ORCA_MENU_ITEM_COMPACT,
  ORCA_MENU_LABEL,
  ORCA_MENU_RADIO_COMPACT,
  ORCA_MENU_SEPARATOR,
  ORCA_MENU_SEPARATOR_COMPACT,
  SourceControlMenuPortal,
} from './SourceControlMenu';

const COMMIT_FILTER_THRESHOLD = 10;

export type ScopeKind = 'all' | 'uncommitted' | 'staged' | 'unstaged' | 'commit';

export function SourceControlScopeBar({
  cwd,
  scope,
  baseRef,
  commitMeta,
  pickedCommit,
  fileCount,
  allFileCount,
  uncommittedFileCount,
  commitsAhead,
  noMergeBase = false,
  filter,
  filterOpen,
  view,
  isRefreshing,
  onFilterChange,
  onFilterOpenChange,
  onScopeChange,
  onPickCommit,
  onChangeBase,
  onToggleView,
  onRefresh,
  onOpenGitGraph,
}: {
  cwd: string;
  scope: ScopeKind;
  baseRef?: string;
  commitMeta: SourceControlCommitMeta | null;
  pickedCommit: string;
  fileCount: number;
  allFileCount: number;
  uncommittedFileCount: number;
  commitsAhead: number;
  noMergeBase?: boolean;
  filter: string;
  filterOpen: boolean;
  view: 'list' | 'tree';
  hasBorderTop?: boolean;
  isRefreshing: boolean;
  onFilterChange: (value: string) => void;
  onFilterOpenChange: (open: boolean) => void;
  onScopeChange: (scope: Exclude<ScopeKind, 'commit'>) => void;
  onPickCommit: (commit: GitHistoryCommit) => void;
  onChangeBase: () => void;
  onToggleView: () => void;
  onRefresh: () => void;
  onOpenGitGraph: () => void;
  onOpenPullRequests?: () => void;
}) {
  const { t } = useTranslation();
  const active = useInspectorActive();
  const [scopeOpen, setScopeOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [commitQuery, setCommitQuery] = useState('');
  const scopeBtnRef = useRef<HTMLButtonElement>(null);
  const moreBtnRef = useRef<HTMLButtonElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const filterToggleRef = useRef<HTMLButtonElement>(null);
  const collapseFilter = (clear = false) => {
    if (clear) onFilterChange('');
    onFilterOpenChange(false);
    requestAnimationFrame(() => filterToggleRef.current?.focus());
  };

  const branchCommitsQ = useQuery({
    queryKey: ['workspace-git-branch-commits', cwd, baseRef || ''],
    queryFn: () => api.workspaceGitHistory(cwd, 0, { scope: 'branch', base: baseRef || undefined, limit: 40 }),
    enabled: active && scopeOpen,
    staleTime: 15_000,
  });

  useEffect(() => {
    if (active && filterOpen) {
      requestAnimationFrame(() => {
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
      });
    }
  }, [filterOpen, active]);

  const commits = branchCommitsQ.data?.items ?? [];
  const normalizedCommitQuery = commitQuery.trim().toLowerCase();
  const visibleCommits = useMemo(
    () =>
      normalizedCommitQuery
        ? commits.filter(
            c =>
              c.subject.toLowerCase().includes(normalizedCommitQuery) ||
              c.hash.toLowerCase().startsWith(normalizedCommitQuery) ||
              c.author.toLowerCase().includes(normalizedCommitQuery),
          )
        : commits,
    [commits, normalizedCommitQuery],
  );

  const scopeLabel = (() => {
    if (scope === 'commit') {
      return commitMeta?.subject || (pickedCommit ? pickedCommit.slice(0, 7) : t('sc.commitFiles', 'Commit files'));
    }
    if (scope === 'uncommitted') return t('sc.uncommitted', 'Uncommitted');
    if (scope === 'staged') return t('inspector.stagedChanges', 'Staged Changes');
    if (scope === 'unstaged') return t('inspector.changes', 'Changes');
    return t('inspector.allChanges', 'All changes');
  })();

  const scopeTooltip = (() => {
    if (scope === 'commit') {
      const meta = [pickedCommit.slice(0, 7), commitMeta?.author, formatRelativeAge(commitMeta?.timestamp)]
        .filter(Boolean)
        .join(' · ');
      return meta ? `${scopeLabel}\n${meta}` : scopeLabel;
    }
    return `${scopeLabel}\n${fileCount.toLocaleString()} ${fileCount === 1 ? 'file' : 'files'}`;
  })();

  const formattedBase = baseRef ? formatRefLabel(baseRef) : '';
  const allDetail = noMergeBase
    ? t('sc.noSharedHistory', 'No shared history with {{ref}}', { ref: baseRef || '' })
    : commitsAhead > 0
      ? `${allFileCount.toLocaleString()} ${allFileCount === 1 ? 'file' : 'files'} · ${commitsAhead} ${commitsAhead === 1 ? 'commit' : 'commits'}`
      : `${allFileCount.toLocaleString()} ${allFileCount === 1 ? 'file' : 'files'}`;
  const uncommittedDetail =
    uncommittedFileCount > 0
      ? `${uncommittedFileCount.toLocaleString()} ${uncommittedFileCount === 1 ? 'file' : 'files'}`
      : t('sc.none', 'None');

  return (
    <div
      data-sc-scope-bar=""
      className="@container/change-scope sticky top-0 z-10 flex h-[34px] shrink-0 items-center bg-[#171717] px-3"
    >
      {filterOpen ? (
        <div className="flex h-7 min-w-0 flex-1 items-center gap-1.5 rounded-md border border-white/[0.105] bg-white/[0.045] pr-1 pl-2 transition-colors hover:border-white/[0.15] focus-within:border-[#acacac]/60">
          <div className="flex min-w-0 w-full flex-1 items-center gap-1.5">
            <Search className="size-3 shrink-0 text-[#acacac]/80" />
            <input
              ref={searchInputRef}
              type="text"
              aria-label={t('sc.filterFiles', 'Filter files…')}
              value={filter}
              onChange={e => onFilterChange(e.target.value)}
              onKeyDown={e => {
                if (e.key === 'Escape') {
                  e.preventDefault();
                  collapseFilter();
                }
              }}
              placeholder={t('sc.filterFiles', 'Filter files…')}
              className="min-w-0 w-full flex-1 bg-transparent text-xs text-[#f0f0f0] outline-none placeholder:text-[#acacac]"
            />
          </div>
          <button
            type="button"
            title={t('sc.clearAndCloseFilter', 'Clear and close filter')}
            aria-label={t('sc.clearAndCloseFilter', 'Clear and close filter')}
            onClick={() => {
              collapseFilter(true);
            }}
            className="inline-flex size-6 shrink-0 items-center justify-center rounded-md text-[#acacac] transition-colors hover:bg-[#404040]/50 hover:text-[#f0f0f0]"
          >
            <X className="size-3.5" />
          </button>
        </div>
      ) : (
        <div className="flex min-w-0 flex-1 items-center gap-0.5">
          <button
            ref={scopeBtnRef}
            type="button"
            title={scopeTooltip}
            aria-label={t('sc.changeScope', 'Change displayed changes')}
            aria-expanded={scopeOpen}
            onClick={() => {
              setScopeOpen(v => !v);
              setMoreOpen(false);
              setCommitQuery('');
            }}
            className="-ml-0.5 inline-flex h-6 min-w-0 shrink items-center rounded-md px-0.5 text-xs font-medium text-[#f0f0f0] outline-none transition-colors hover:bg-[#404040]"
          >
            <span className="min-w-0 truncate">{scopeLabel}</span>
            <ChevronDown className="size-3 shrink-0 text-[#acacac]" />
          </button>

          {scope !== 'all' && (
            <button
              type="button"
              title={t('inspector.showAllChanges', 'Show all changes')}
              aria-label={t('inspector.showAllChanges', 'Show all changes')}
              onClick={() => onScopeChange('all')}
              className="-ml-1 inline-flex size-5 shrink-0 items-center justify-center rounded-md text-[#f0f0f0] hover:bg-[#404040]/50 @max-[200px]/change-scope:hidden"
            >
              <X className="size-3" />
            </button>
          )}

          <span className="ml-0.5 shrink-0 text-[11px] leading-4 tabular-nums text-[#acacac]">
            {fileCount.toLocaleString()}
          </span>

          <div className="ml-auto flex shrink-0 items-center">
            <button
              ref={filterToggleRef}
              type="button"
              title={filter.trim() ? `Filter: ${filter}` : t('sc.filterFilesByName', 'Filter files by name')}
              aria-label={t('sc.filterFilesByName', 'Filter files by name')}
              onClick={() => {
                setScopeOpen(false);
                setMoreOpen(false);
                onFilterOpenChange(true);
              }}
              className={`relative inline-flex size-5 shrink-0 items-center justify-center rounded-sm text-[#acacac] outline-none transition-colors hover:bg-[#404040] hover:text-[#f0f0f0] ${
                filter.trim() ? 'bg-[#262626] text-[#f0f0f0]' : ''
              }`}
            >
              <Search className="size-3.5" />
              {filter.trim() ? (
                <span className="absolute right-0.5 top-0.5 size-1.5 rounded-full bg-[#f0f0f0]" />
              ) : null}
            </button>

            <button type="button" aria-label={view === 'tree' ? t('inspector.viewAsList', 'View as list') : t('inspector.viewAsTree', 'View as tree')} title={view === 'tree' ? t('inspector.viewAsList', 'View as list') : t('inspector.viewAsTree', 'View as tree')} onClick={onToggleView} className="inline-flex size-5 shrink-0 items-center justify-center rounded-sm text-[#acacac] outline-none transition-colors hover:bg-[#404040] hover:text-[#f0f0f0] focus-visible:ring-1 focus-visible:ring-[#737373]">{view === 'tree' ? <List className="size-3.5"/> : <ListTree className="size-3.5"/>}</button>

            <button
              ref={moreBtnRef}
              type="button"
              title={t('sc.moreActions', 'More source control actions')}
              aria-label={t('sc.moreActions', 'More source control actions')}
              aria-expanded={moreOpen}
              onClick={() => {
                setMoreOpen(v => !v);
                setScopeOpen(false);
              }}
              className="inline-flex size-5 shrink-0 items-center justify-center rounded-md text-[#acacac] outline-none transition-colors hover:bg-[#404040]/50 hover:text-[#f0f0f0]"
            >
              <MoreHorizontal className="size-3.5 text-[#acacac]" />
            </button>
          </div>
        </div>
      )}

      {/* Scope Dropdown Menu — matches Orca SourceControlChangeScopeMenuContent */}
      <SourceControlMenuPortal
        anchorRef={scopeBtnRef}
        open={scopeOpen}
        align="start"
        className="w-[min(340px,calc(100vw-16px))]"
        onClose={() => setScopeOpen(false)}
      >
        {formattedBase && (
          <>
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setScopeOpen(false);
                onChangeBase();
              }}
              className={ORCA_MENU_ITEM_COMPACT}
            >
              <span className="min-w-0 flex-1 truncate">
                {t('sc.compareTo', 'Compare to {{ref}}', { ref: formattedBase })}
              </span>
              <ChevronsUpDown className="size-3 text-[#acacac]" />
            </button>
            <div role="separator" className={ORCA_MENU_SEPARATOR_COMPACT} />
          </>
        )}

        <button
          type="button"
          role="menuitemradio"
          aria-checked={scope === 'all'}
          onClick={() => {
            setScopeOpen(false);
            onScopeChange('all');
          }}
          className={ORCA_MENU_RADIO_COMPACT}
        >
          {scope === 'all' && (
            <span className="pointer-events-none absolute left-2.5 flex size-3.5 items-center justify-center">
              <Check className="size-3.5" />
            </span>
          )}
          <span className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="truncate">{t('inspector.allChanges', 'All changes')}</span>
            <span className="truncate text-[11px] leading-4 text-[#acacac]">{allDetail}</span>
          </span>
        </button>

        <button
          type="button"
          role="menuitemradio"
          aria-checked={scope === 'uncommitted'}
          onClick={() => {
            setScopeOpen(false);
            onScopeChange('uncommitted');
          }}
          className={ORCA_MENU_RADIO_COMPACT}
        >
          {scope === 'uncommitted' && (
            <span className="pointer-events-none absolute left-2.5 flex size-3.5 items-center justify-center">
              <Check className="size-3.5" />
            </span>
          )}
          <span className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="truncate">{t('sc.uncommitted', 'Uncommitted')}</span>
            <span className="truncate text-[11px] leading-4 text-[#acacac]">{uncommittedDetail}</span>
          </span>
        </button>

        <div role="separator" className={ORCA_MENU_SEPARATOR_COMPACT} />
        <div className={ORCA_MENU_LABEL}>
          {branchCommitsQ.data?.branch_only
            ? t('sc.branchCommits', 'Commits on this branch')
            : t('sc.recentCommits', 'Recent commits')}
        </div>

        {(commits.length > COMMIT_FILTER_THRESHOLD || commitQuery.length > 0) && (
          <div className="px-1.5 pb-1">
            <input
              type="text"
              value={commitQuery}
              onChange={e => setCommitQuery(e.target.value)}
              placeholder={t('sc.filterCommits', 'Filter commits')}
              aria-label={t('sc.filterCommits', 'Filter commits')}
              className="h-6 w-full rounded-md border border-white/[0.15] bg-transparent px-2 text-xs text-[#f0f0f0] outline-none placeholder:text-[#acacac] focus:border-[#737373]"
            />
          </div>
        )}

        {branchCommitsQ.isError ? (
          <div className="flex items-center gap-2 px-2.5 py-1 text-xs text-[#acacac]">
            <span className="min-w-0 flex-1 truncate">{t('sc.commitsFailed', "Couldn't load commits.")}</span>
            <button
              type="button"
              onClick={() => void branchCommitsQ.refetch()}
              className="shrink-0 rounded px-1.5 py-0.5 text-[#f0f0f0] hover:bg-white/[0.14]"
            >
              {t('explorer.retry', 'Retry')}
            </button>
          </div>
        ) : visibleCommits.length === 0 ? (
          <div className="px-2.5 py-1 text-xs text-[#acacac]">
            {branchCommitsQ.isFetching
              ? t('sc.loadingHistory', 'Loading commits…')
              : normalizedCommitQuery
                ? t('sc.noMatchingCommits', 'No matching commits')
                : branchCommitsQ.data?.branch_only
                  ? t('sc.noBranchCommitsYet', 'No commits on this branch yet')
                  : t('sc.noCommits', 'No commits yet')}
          </div>
        ) : (
          <div className="max-h-56 overflow-y-auto">
            {visibleCommits.map(item => {
              const isSelected = scope === 'commit' && pickedCommit === item.hash;
              const age = formatRelativeAge(item.timestamp);
              const meta = [item.hash.slice(0, 7), item.author, age].filter(Boolean).join(' · ');
              return (
                <button
                  key={item.hash}
                  type="button"
                  role="menuitemradio"
                  aria-checked={isSelected}
                  onClick={() => {
                    setScopeOpen(false);
                    onPickCommit(item);
                  }}
                  className={ORCA_MENU_RADIO_COMPACT}
                >
                  {isSelected && (
                    <span className="pointer-events-none absolute left-2.5 flex size-3.5 items-center justify-center">
                      <Check className="size-3.5" />
                    </span>
                  )}
                  <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <span className="truncate">{item.subject}</span>
                    <span className="truncate text-[11px] leading-4 text-[#acacac]">{meta}</span>
                  </span>
                </button>
              );
            })}
          </div>
        )}

        <div role="separator" className={ORCA_MENU_SEPARATOR_COMPACT} />
        <button
          type="button"
          role="menuitem"
          onClick={() => {
            setScopeOpen(false);
            onOpenGitGraph();
          }}
          className={ORCA_MENU_ITEM_COMPACT}
        >
          <GitGraph className="size-3.5 text-[#acacac]" />
          <span>{t('sc.olderHistoryGraph', 'Older history in Git Graph')}</span>
        </button>
      </SourceControlMenuPortal>

      {/* Overflow Menu — matches Orca SourceControlHeaderOverflowMenu */}
      <SourceControlMenuPortal
        anchorRef={moreBtnRef}
        open={moreOpen}
        align="end"
        className="min-w-[180px]"
        onClose={() => setMoreOpen(false)}
      >
        <button
          type="button"
          role="menuitem"
          onClick={() => {
            setMoreOpen(false);
            onOpenGitGraph();
          }}
          className={ORCA_MENU_ITEM}
        >
          <GitGraph className="size-3.5" />
          <span>{t('sc.graphMenuLabel', 'Graph')}</span>
        </button>

        <button
          type="button"
          role="menuitem"
          onClick={() => {
            setMoreOpen(false);
            onChangeBase();
          }}
          className={ORCA_MENU_ITEM}
        >
          <Settings2 className="size-3.5" />
          <span>{t('sc.changeBaseRef', 'Change Base Ref')}…</span>
        </button>

        <button
          type="button"
          role="menuitem"
          disabled={isRefreshing}
          onClick={() => {
            setMoreOpen(false);
            onRefresh();
          }}
          className={ORCA_MENU_ITEM}
        >
          <RefreshCw className={`size-3.5 ${isRefreshing ? 'animate-spin' : ''}`} />
          <span>{t('sc.refreshBranchCompare', 'Refresh branch compare')}</span>
        </button>
      </SourceControlMenuPortal>
    </div>
  );
}
