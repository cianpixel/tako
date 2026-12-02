import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useVirtualizer } from '@tanstack/react-virtual';
import {
  Check,
  ChevronDown,
  ChevronRight,
  Columns2,
  ExternalLink,
  PanelLeftClose,
  PanelLeftOpen,
  Rows2,
  Search,
  Space,
  WrapText,
} from 'lucide-react';
import { api, type GitFileChange, type WorkspaceDiffTarget } from '../../api/client';
import { EmbeddedDiffBody, getSavedDiffSideBySide, saveDiffSideBySide } from './DiffViewerPane';
import { splitPathDisplay } from './syntax';
import type { DiffSourceKind } from './types';

interface CombinedFileItem {
  key: string;
  path: string;
  status: string;
  staged: boolean;
  untracked: boolean;
  committed: boolean;
  additions: number;
  deletions: number;
  originalPath?: string;
  baseRef?: string;
  commit?: string;
  baseOID?: string;
  headOID?: string;
}

interface LazyDiffSectionProps {
  cwd: string;
  item: CombinedFileItem;
  collapsed: boolean;
  onToggleCollapse: () => void;
  sideBySide: boolean;
  wordWrap: boolean;
  showWhitespace: boolean;
  onOpenFile?: (cwd: string, filePath: string) => void;
  onOpenSingleDiff?: (cwd: string, item: CombinedFileItem) => void;
  sectionRef: (el: HTMLDivElement | null) => void;
}

const LazyDiffSection: React.FC<LazyDiffSectionProps> = ({
  cwd,
  item,
  collapsed,
  onToggleCollapse,
  sideBySide,
  wordWrap,
  showWhitespace,
  onOpenFile,
  onOpenSingleDiff,
  sectionRef,
}) => {
  const [hasBeenNearViewport, setHasBeenNearViewport] = useState(false);
  const [copied, setCopied] = useState(false);
  const localRef = useRef<HTMLDivElement | null>(null);

  const setRefs = useCallback(
    (el: HTMLDivElement | null) => {
      localRef.current = el;
      sectionRef(el);
    },
    [sectionRef],
  );

  useEffect(() => {
    const el = localRef.current;
    if (!el || hasBeenNearViewport) return;
    const obs = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setHasBeenNearViewport(true);
          obs.disconnect();
        }
      },
      { rootMargin: '500px 0px' },
    );
    obs.observe(el);
    return () => obs.disconnect();
  }, [hasBeenNearViewport]);

  const diffQ = useQuery({
    queryKey: [
      'workspace-git-file-diff',
      cwd,
      item.path,
      item.staged,
      item.untracked,
      item.committed,
      item.baseRef,
      item.commit,
    ],
    queryFn: () =>
      api.workspaceGitFileDiff(cwd, item.path, {
        staged: item.staged,
        untracked: item.untracked,
        committed: item.committed,
        originalPath: item.originalPath,
        baseRef: item.baseRef,
        commit: item.commit,
        baseOID: item.baseOID,
        headOID: item.headOID,
      }),
    staleTime: 15_000,
    enabled: hasBeenNearViewport && !collapsed,
  });

  const { prefix, fileName } = splitPathDisplay(item.path);
  const statusColor =
    item.status === 'A' || item.status === 'U' || item.untracked
      ? 'text-emerald-400'
      : item.status === 'D'
        ? 'text-red-400'
        : 'text-amber-400';

  return (
    <div ref={setRefs} className="border-b border-white/[0.08]">
      {/* Sticky file header matching reference UX */}
      <div
        onClick={onToggleCollapse}
        className="sticky top-0 z-10 flex items-center justify-between gap-2 px-3 py-1.5 bg-[#1b1b1b] hover:bg-[#222222] border-b border-white/[0.06] text-xs cursor-pointer select-none transition-colors"
      >
        <div className="flex items-center gap-2 min-w-0 flex-1">
          {collapsed ? (
            <ChevronRight className="w-3.5 h-3.5 text-[#737373] shrink-0" />
          ) : (
            <ChevronDown className="w-3.5 h-3.5 text-[#737373] shrink-0" />
          )}
          <span className={`font-mono text-[11px] font-semibold w-3.5 text-center shrink-0 ${statusColor}`}>
            {item.untracked ? 'U' : item.status || 'M'}
          </span>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              navigator.clipboard?.writeText(item.path).catch(() => {});
              setCopied(true);
              window.setTimeout(() => setCopied(false), 1400);
            }}
            title="Click to copy relative path"
            className="flex items-center min-w-0 font-mono text-[12px] text-[#a3a3a3] hover:text-[#f5f5f5] cursor-pointer"
          >
            {prefix && <span className="truncate opacity-75">{prefix}</span>}
            <span className="shrink-0 text-[#e5e5e5] font-medium">{fileName}</span>
          </button>
          {copied && (
            <span className="inline-flex items-center gap-0.5 rounded-full bg-white/[0.1] px-1.5 py-0.5 text-[10px] text-emerald-300 shrink-0">
              <Check className="w-2.5 h-2.5" />
              Copied
            </span>
          )}
          {item.staged && (
            <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] text-emerald-300 shrink-0">
              Staged
            </span>
          )}
        </div>

        <div className="flex items-center gap-2 shrink-0" onClick={(e) => e.stopPropagation()}>
          <span className="flex items-center gap-1 font-mono text-[11px] tabular-nums">
            {(diffQ.data?.additions ?? item.additions) > 0 && (
              <span className="text-emerald-500">+{diffQ.data?.additions ?? item.additions}</span>
            )}
            {(diffQ.data?.deletions ?? item.deletions) > 0 && (
              <span className="text-red-500">-{diffQ.data?.deletions ?? item.deletions}</span>
            )}
          </span>
          {onOpenSingleDiff && (
            <button
              type="button"
              onClick={() => onOpenSingleDiff(cwd, item)}
              title="Open full single-file diff"
              className="px-1.5 py-0.5 rounded text-[10px] text-[#a3a3a3] hover:text-[#f0f0f0] hover:bg-white/[0.08] cursor-pointer"
            >
              Diff
            </button>
          )}
          {onOpenFile && (
            <button
              type="button"
              onClick={() => onOpenFile(cwd, item.path)}
              title="Open file"
              className="h-5 w-5 inline-flex items-center justify-center rounded text-[#a3a3a3] hover:text-[#f0f0f0] hover:bg-white/[0.08] cursor-pointer"
            >
              <ExternalLink className="w-3 h-3" />
            </button>
          )}
        </div>
      </div>

      {/* Diff body */}
      {!collapsed && (
        <div className="min-h-[44px]">
          {!hasBeenNearViewport || diffQ.isLoading ? (
            <div className="px-4 py-4 text-[11px] text-[#737373]">Loading diff...</div>
          ) : diffQ.isError ? (
            <div className="px-4 py-3 text-[11px] text-red-400">
              Failed to load diff: {(diffQ.error as Error)?.message || 'Unknown error'}
            </div>
          ) : diffQ.data ? (
            <EmbeddedDiffBody
              cwd={cwd}
              filePath={item.path}
              diffData={diffQ.data}
              sideBySide={sideBySide}
              wordWrap={wordWrap}
              showWhitespace={showWhitespace}
              collapseUnchanged={true}
              embedded={true}
            />
          ) : null}
        </div>
      )}
    </div>
  );
};

export interface CombinedDiffPaneProps {
  cwd: string;
  initialScope: DiffSourceKind;
  onOpenFile?: (cwd: string, filePath: string) => void;
  onOpenDiff?: (
    cwd: string,
    target: WorkspaceDiffTarget,
  ) => void;
  baseRef?: string;
  commit?: string;
  baseOID?: string;
  headOID?: string;
}

export const CombinedDiffPane: React.FC<CombinedDiffPaneProps> = ({
  cwd,
  initialScope,
  onOpenFile,
  onOpenDiff,
  baseRef,
  commit,
  baseOID,
  headOID,
}) => {
  const [scope, setScope] = useState<DiffSourceKind>(initialScope);
  const [showTree, setShowTree] = useState(true);
  const [treeFilter, setTreeFilter] = useState('');
  const [sideBySide, setSideBySide] = useState<boolean>(getSavedDiffSideBySide);
  const [wordWrap, setWordWrap] = useState(false);
  const [showWhitespace, setShowWhitespace] = useState(false);
  const [collapsedMap, setCollapsedMap] = useState<Record<string, boolean>>({});
  const sectionRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const listScroll = useRef<HTMLDivElement>(null);
  const bodyScroll = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setScope(initialScope);
  }, [initialScope]);

  const statusQ = useQuery({
    queryKey: ['workspace-git-status', cwd],
    queryFn: () => api.workspaceGitStatus(cwd),
    staleTime: 8_000,
    enabled: Boolean(cwd),
  });
  const compareQ = useQuery({ queryKey: ['workspace-git-compare', cwd, commit || baseRef || '', !!commit], queryFn: () => api.workspaceGitCompare(cwd, { base: baseRef, commit }), enabled: !!cwd && scope === 'committed', staleTime: 15_000 });

  const allItems = useMemo<CombinedFileItem[]>(() => {
    const st = statusQ.data;
    if (!st || !st.is_git) return [];
    const list: CombinedFileItem[] = [];
    const pushList = (
      arr: GitFileChange[] | undefined,
      flags: { staged: boolean; untracked: boolean; committed: boolean },
    ) => {
      if (!arr) return;
      for (const f of arr) {
        list.push({
          key: `${flags.staged ? 'S' : flags.untracked ? 'U' : flags.committed ? 'C' : 'W'}:${f.path}`,
          path: f.path,
          status: f.status || (flags.untracked ? 'U' : 'M'),
          staged: flags.staged,
          untracked: flags.untracked,
          committed: flags.committed,
          additions: f.additions || 0,
          deletions: f.deletions || 0,
          originalPath: f.orig_path,
          baseRef: flags.committed ? baseRef : undefined,
          commit: flags.committed ? commit : undefined,
          baseOID: flags.committed ? (compareQ.data?.base_oid || baseOID) : undefined,
          headOID: flags.committed ? (compareQ.data?.head_oid || headOID) : undefined,
        });
      }
    };

    if (scope === 'staged') {
      pushList(st.staged, { staged: true, untracked: false, committed: false });
    } else if (scope === 'unstaged') {
      pushList(st.unstaged, { staged: false, untracked: false, committed: false });
      pushList(st.untracked, { staged: false, untracked: true, committed: false });
    } else if (scope === 'committed') {
      pushList(compareQ.data?.files, { staged: false, untracked: false, committed: true });
    } else {
      pushList(st.staged, { staged: true, untracked: false, committed: false });
      pushList(st.unstaged, { staged: false, untracked: false, committed: false });
      pushList(st.untracked, { staged: false, untracked: true, committed: false });
    }
    return list;
  }, [statusQ.data, scope, compareQ.data, baseRef, commit]);

  const filteredItems = useMemo(() => {
    const q = treeFilter.trim().toLowerCase();
    if (!q) return allItems;
    return allItems.filter((it) => it.path.toLowerCase().includes(q));
  }, [allItems, treeFilter]);
  const fileVirtual = useVirtualizer({ count: filteredItems.length, getScrollElement: () => listScroll.current, estimateSize: () => 44, overscan: 10, getItemKey: index => filteredItems[index].key });
  const bodyVirtual = useVirtualizer({ count: filteredItems.length, getScrollElement: () => bodyScroll.current, estimateSize: index => collapsedMap[filteredItems[index].key] ? 36 : 360, overscan: 2, getItemKey: index => filteredItems[index].key, useAnimationFrameWithResizeObserver: true });

  const totals = useMemo(() => {
    let add = 0;
    let del = 0;
    for (const it of allItems) {
      add += it.additions;
      del += it.deletions;
    }
    return { add, del };
  }, [allItems]);

  const allCollapsed =
    filteredItems.length > 0 && filteredItems.every((it) => Boolean(collapsedMap[it.key]));

  const toggleAllCollapse = () => {
    const nextVal = !allCollapsed;
    const next: Record<string, boolean> = {};
    for (const it of filteredItems) next[it.key] = nextVal;
    setCollapsedMap(next);
  };

  const scrollToSection = (key: string) => {
    setCollapsedMap((prev) => ({ ...prev, [key]: false }));
    requestAnimationFrame(() => {
      const index = filteredItems.findIndex(item => item.key === key);
      if (index >= 0) bodyVirtual.scrollToIndex(index, { align: 'start' });
    });
  };

  return (
    <div className="flex flex-col h-full w-full min-h-0 bg-[#141414] text-[#e5e5e5]">
      {/* Top Toolbar */}
      <div className="flex items-center justify-between gap-3 px-3 py-1.5 border-b border-white/[0.08] bg-[#1a1a1a] shrink-0 select-none">
        <div className="flex items-center gap-2 min-w-0">
          <button
            type="button"
            onClick={() => setShowTree((v) => !v)}
            title={showTree ? 'Hide file list' : 'Show file list'}
            className="h-6 w-6 inline-flex items-center justify-center rounded text-[#a3a3a3] hover:text-[#f0f0f0] hover:bg-white/[0.08] cursor-pointer"
          >
            {showTree ? (
              <PanelLeftClose className="w-3.5 h-3.5" />
            ) : (
              <PanelLeftOpen className="w-3.5 h-3.5" />
            )}
          </button>

          <span className="text-xs font-medium text-[#e5e5e5] whitespace-nowrap">
            {allItems.length} changed {allItems.length === 1 ? 'file' : 'files'}
          </span>

          {(totals.add > 0 || totals.del > 0) && (
            <span className="flex items-center gap-1.5 font-mono text-[11px] tabular-nums">
              {totals.add > 0 && <span className="text-emerald-500">+{totals.add}</span>}
              {totals.del > 0 && <span className="text-red-500">-{totals.del}</span>}
            </span>
          )}

          {/* Scope switcher */}
          <div className="ml-2 inline-flex items-center rounded bg-white/[0.05] p-0.5 border border-white/[0.06] text-[11px]">
            {(
              [
                ['all', 'All'],
                ['unstaged', 'Unstaged'],
                ['staged', 'Staged'],
                ['committed', 'Committed'],
              ] as [DiffSourceKind, string][]
            ).map(([k, label]) => (
              <button
                key={k}
                type="button"
                disabled={!!commit && k !== 'committed'}
                onClick={() => setScope(k)}
                className={`px-2 py-0.5 rounded transition-colors cursor-pointer ${
                  scope === k
                    ? 'bg-white/[0.12] text-[#f5f5f5]'
                    : 'text-[#a3a3a3] hover:text-[#e5e5e5]'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={toggleAllCollapse}
            className="h-6 px-2 rounded text-[11px] text-[#a3a3a3] hover:text-[#f0f0f0] hover:bg-white/[0.08] cursor-pointer"
          >
            {allCollapsed ? 'Expand All' : 'Collapse All'}
          </button>
          <button
            type="button"
            onClick={() => {
              setSideBySide((prev) => {
                const next = !prev;
                saveDiffSideBySide(next);
                return next;
              });
            }}
            title={sideBySide ? 'Switch to inline' : 'Switch to side by side'}
            className="h-6 px-2 inline-flex items-center gap-1 rounded text-[11px] text-[#a3a3a3] hover:text-[#f0f0f0] hover:bg-white/[0.08] cursor-pointer"
          >
            {sideBySide ? <Rows2 className="w-3.5 h-3.5" /> : <Columns2 className="w-3.5 h-3.5" />}
            <span>{sideBySide ? 'Inline' : 'Side by Side'}</span>
          </button>
          <button
            type="button"
            onClick={() => setWordWrap((v) => !v)}
            title="Toggle word wrap"
            className={`h-6 w-6 inline-flex items-center justify-center rounded cursor-pointer ${
              wordWrap
                ? 'bg-white/[0.12] text-[#f5f5f5]'
                : 'text-[#a3a3a3] hover:text-[#f0f0f0] hover:bg-white/[0.08]'
            }`}
          >
            <WrapText className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => setShowWhitespace((v) => !v)}
            title="Toggle whitespace"
            className={`h-6 w-6 inline-flex items-center justify-center rounded cursor-pointer ${
              showWhitespace
                ? 'bg-white/[0.12] text-[#f5f5f5]'
                : 'text-[#a3a3a3] hover:text-[#f0f0f0] hover:bg-white/[0.08]'
            }`}
          >
            <Space className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Main split: File Tree + Sections */}
      <div className="flex flex-1 min-h-0">
        {showTree && (
          <aside className="w-60 shrink-0 border-r border-white/[0.08] bg-[#181818] flex flex-col min-h-0">
            <div className="p-2 border-b border-white/[0.06]">
              <div className="flex items-center gap-1.5 rounded bg-[#121212] border border-white/[0.08] px-2 py-1">
                <Search className="w-3 h-3 text-[#737373] shrink-0" />
                <input
                  type="text"
                  value={treeFilter}
                  onChange={(e) => setTreeFilter(e.target.value)}
                  placeholder="Filter files..."
                  className="w-full bg-transparent text-[11px] text-[#e5e5e5] placeholder-[#737373] outline-none"
                />
              </div>
            </div>
            <div ref={listScroll} className="flex-1 overflow-y-auto py-1">
              <div style={{ height: fileVirtual.getTotalSize(), position: 'relative' }}>{fileVirtual.getVirtualItems().map(item => {
                const it = filteredItems[item.index];
                const { fileName, prefix } = splitPathDisplay(it.path);
                const statusColor =
                  it.status === 'A' || it.status === 'U' || it.untracked
                    ? 'text-emerald-400'
                    : it.status === 'D'
                      ? 'text-red-400'
                      : 'text-amber-400';
                return (
                  <button
                    key={it.key}
                    style={{ position: 'absolute', top: 0, left: 0, height: item.size, transform: `translateY(${item.start}px)` }}
                    type="button"
                    onClick={() => scrollToSection(it.key)}
                    title={it.path}
                    className="w-full px-2.5 py-1.5 flex items-center justify-between gap-2 text-left hover:bg-white/[0.06] cursor-pointer"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span className={`font-mono text-[10px] font-semibold shrink-0 ${statusColor}`}>
                          {it.untracked ? 'U' : it.status || 'M'}
                        </span>
                        <span className="truncate text-[11px] text-[#e5e5e5]">{fileName}</span>
                      </div>
                      {prefix && (
                        <div className="truncate text-[10px] text-[#737373] pl-4">{prefix}</div>
                      )}
                    </div>
                    {(it.additions > 0 || it.deletions > 0) && (
                      <span className="font-mono text-[10px] tabular-nums shrink-0 flex items-center gap-1">
                        {it.additions > 0 && <span className="text-emerald-500">+{it.additions}</span>}
                        {it.deletions > 0 && <span className="text-red-500">-{it.deletions}</span>}
                      </span>
                    )}
                  </button>
                );
              })}</div>
            </div>
          </aside>
        )}

        <div ref={bodyScroll} className="flex-1 min-w-0 overflow-y-auto">
          {statusQ.isError || compareQ.isError ? <div role="alert" className="p-4 text-xs text-rose-400">{statusQ.error?.message || compareQ.error?.message}</div> : statusQ.isLoading || (scope === 'committed' && compareQ.isLoading) ? (
            <div className="flex items-center justify-center h-full text-xs text-[#737373]">
              Loading changes...
            </div>
          ) : filteredItems.length === 0 ? (
            <div className="flex items-center justify-center h-full text-xs text-[#737373]">
              No changed files in this scope.
            </div>
          ) : (
            <div style={{ height: bodyVirtual.getTotalSize(), position: 'relative' }}>{bodyVirtual.getVirtualItems().map(item => { const it = filteredItems[item.index]; return <div key={item.key} data-index={item.index} ref={bodyVirtual.measureElement} style={{ position: 'absolute', top: 0, left: 0, width: '100%', transform: `translateY(${item.start}px)` }}>
              <LazyDiffSection
                key={it.key}
                cwd={cwd}
                item={it}
                collapsed={Boolean(collapsedMap[it.key])}
                onToggleCollapse={() =>
                  setCollapsedMap((prev) => ({ ...prev, [it.key]: !prev[it.key] }))
                }
                sideBySide={sideBySide}
                wordWrap={wordWrap}
                showWhitespace={showWhitespace}
                onOpenFile={onOpenFile}
                onOpenSingleDiff={
                  onOpenDiff
                    ? (c, item) =>
                        onOpenDiff(c, {
                          path: item.path,
                          staged: item.staged,
                          untracked: item.untracked,
                          committed: item.committed,
                          originalPath: item.originalPath,
                          baseRef: item.baseRef,
                          commit: item.commit,
                          baseOID: item.baseOID,
                          headOID: item.headOID,
                        })
                    : undefined
                }
                sectionRef={(el) => {
                  sectionRefs.current[it.key] = el;
                }}
              />
            </div>; })}</div>
          )}
        </div>
      </div>
    </div>
  );
};
