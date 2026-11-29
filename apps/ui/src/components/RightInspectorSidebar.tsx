import React, { useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  api,
  GitFileChange,
  TerminalInfo,
  WorkspaceFileMatch,
  WorkspaceSearchFileResult,
  WorkspaceSearchMatch,
  WorkspaceSearchResponse,
  WorkspaceTreeEntry,
} from '../api/client';
import { HistoryPanel } from './HistoryPanel';
import { PullRequestPanel } from './inspector/PullRequestPanel';
import { TakoTooltip } from './TakoTooltip';
import { showConfirm } from './AppDialog';
import { useTranslation } from '../i18n';
import { loadSettings, TakoSettings } from '../utils/settings';
import {
  AlertCircle,
  ArrowDownUp,
  ArrowUp,
  CaseSensitive,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  CircleSlash,
  CloudUpload,
  Copy,
  Ellipsis,
  ExternalLink,
  File as FileIcon,
  FileCode2,
  FileDiff,
  FileText,
  Files,
  Folder,
  FolderOpen,
  GitCommitHorizontal,
  GitGraph,
  GitMerge,
  List,
  ListChecks,
  ListCollapse,
  ListFilter,
  ListTree,
  Loader2,
  Minus,
  Plus,
  RefreshCw,
  Regex,
  Search,
  Sparkles,
  Square,
  Trash2,
  Undo2,
  WholeWord,
  X,
  XCircle,
} from 'lucide-react';

export type RightInspectorTabId = 'explorer' | 'sessions' | 'source-control' | 'checks';

const DEFAULT_TAB_ORDER: RightInspectorTabId[] = ['explorer', 'sessions', 'source-control', 'checks'];
const TAB_STORAGE_KEY = 'tako_right_inspector_tab_v1';
const TAB_ORDER_KEY = 'tako_right_inspector_order_v1';

/**
 * 2-square + 2-circle grid icon for Agent Session History.
 */
function AgentSessionHistoryIcon({ size = 16, className }: { size?: number; className?: string }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.85}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={className}
    >
      <path stroke="none" d="M0 0h24v24H0z" fill="none" />
      <path d="M14 4h6v6h-6z" />
      <path d="M4 14h6v6h-6z" />
      <path d="M17 17m-3 0a3 3 0 1 0 6 0a3 3 0 1 0 -6 0" />
      <path d="M7 7m-3 0a3 3 0 1 0 6 0a3 3 0 1 0 -6 0" />
    </svg>
  );
}

/**
 * Crisp 2-node Git branch icon matching modern source-control chrome.
 */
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

function buildCreatePrUrl(remoteUrl?: string, branch?: string): string | null {
  if (!remoteUrl) return null;
  let cleaned = remoteUrl.trim().replace(/\.git$/i, '');
  if (cleaned.startsWith('git@')) {
    cleaned = cleaned.replace(/^git@([^:]+):/, 'https://$1/');
  }
  if (!/^https?:\/\//i.test(cleaned)) return null;
  const br = encodeURIComponent(branch || 'main');
  if (cleaned.includes('gitlab')) {
    return `${cleaned}/-/merge_requests/new?merge_request[source_branch]=${br}`;
  }
  return `${cleaned}/compare/${br}?expand=1`;
}

function loadSavedTab(): RightInspectorTabId {
  const raw = localStorage.getItem(TAB_STORAGE_KEY) as RightInspectorTabId | null;
  if (raw && DEFAULT_TAB_ORDER.includes(raw)) return raw;
  return 'sessions';
}

function loadTabOrder(): RightInspectorTabId[] {
  try {
    const raw = localStorage.getItem(TAB_ORDER_KEY);
    if (!raw) return DEFAULT_TAB_ORDER;
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return DEFAULT_TAB_ORDER;
    const valid = parsed.filter((id: RightInspectorTabId) => DEFAULT_TAB_ORDER.includes(id));
    for (const id of DEFAULT_TAB_ORDER) {
      if (!valid.includes(id)) valid.push(id);
    }
    return valid;
  } catch {
    return DEFAULT_TAB_ORDER;
  }
}

/* ============================================================================
 * 1. FILE EXPLORER TAB PANEL
 * ============================================================================ */

const FILE_PREVIEW_ROW_HEIGHT = 20;
const FILE_PREVIEW_OVERSCAN = 24;

const FilePreviewModal: React.FC<{
  cwd: string;
  filePath: string;
  highlightLine?: number;
  onClose: () => void;
}> = ({ cwd, filePath, highlightLine, onClose }) => {
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);
  const scrollContainerRef = React.useRef<HTMLDivElement>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(600);

  const fileQ = useQuery({
    queryKey: ['workspace-file', cwd, filePath],
    queryFn: () => api.workspaceFile(cwd, filePath),
    // Kernel FS watcher invalidates ['workspace-file', cwd, filePath] instantaneously on disk save.
    staleTime: 30_000,
  });

  const lines = useMemo(() => (fileQ.data?.content ?? '').split(/\r?\n/), [fileQ.data?.content]);

  // Close modal on Escape
  React.useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  // Track viewport height for windowed virtualization
  React.useEffect(() => {
    const el = scrollContainerRef.current;
    if (!el) return;
    const updateHeight = () => {
      if (el.clientHeight > 0) setViewportHeight(el.clientHeight);
    };
    updateHeight();
    const ro = new ResizeObserver(updateHeight);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Reset scroll position only when switching to a different file.
  const jumpedKeyRef = React.useRef<string>('');
  React.useEffect(() => {
    jumpedKeyRef.current = '';
    const el = scrollContainerRef.current;
    if (el && !highlightLine) {
      el.scrollTop = 0;
      setScrollTop(0);
    }
  }, [filePath]);

  // Jump to highlightLine once per (filePath, highlightLine) without yanking scroll on live reloads.
  React.useEffect(() => {
    const el = scrollContainerRef.current;
    if (!el || !highlightLine || lines.length === 0) return;
    const key = `${filePath}:${highlightLine}`;
    if (jumpedKeyRef.current === key) return;
    jumpedKeyRef.current = key;
    const targetTop = Math.max(
      0,
      (highlightLine - 1) * FILE_PREVIEW_ROW_HEIGHT - Math.floor(el.clientHeight / 2),
    );
    el.scrollTop = targetTop;
    setScrollTop(targetTop);
  }, [highlightLine, filePath, lines.length]);

  const totalLines = lines.length;
  const startIdx = Math.max(0, Math.floor(scrollTop / FILE_PREVIEW_ROW_HEIGHT) - FILE_PREVIEW_OVERSCAN);
  const visibleCount = Math.ceil(viewportHeight / FILE_PREVIEW_ROW_HEIGHT) + FILE_PREVIEW_OVERSCAN * 2;
  const endIdx = Math.min(totalLines, startIdx + visibleCount);
  const topSpacerHeight = startIdx * FILE_PREVIEW_ROW_HEIGHT;
  const bottomSpacerHeight = Math.max(0, (totalLines - endIdx) * FILE_PREVIEW_ROW_HEIGHT);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center tako-backdrop p-3 md:p-6"
      onClick={onClose}
    >
      <div
        className="w-full max-w-4xl h-[82vh] flex flex-col rounded-[10px] tako-dialog overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-4 py-2.5 border-b border-white/[0.08] gap-3">
          <div className="flex items-center gap-2 min-w-0">
            <FileIcon className="w-3.5 h-3.5 text-[#acacac] shrink-0" />
            <span className="font-mono text-xs text-[#f0f0f0] truncate">{filePath}</span>
            {fileQ.data && (
              <span className="text-[10.5px] text-[#737373] shrink-0">
                {(fileQ.data.size / 1024).toFixed(1)} KB
                {fileQ.data.truncated ? ` (${t('inspector.truncated', 'truncated')})` : ''}
              </span>
            )}
          </div>
          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={() => {
                navigator.clipboard.writeText(filePath).catch(() => {});
                setCopied(true);
                setTimeout(() => setCopied(false), 1200);
              }}
              className="flex items-center gap-1 px-2 py-1 rounded-md text-[11px] text-[#acacac] hover:text-[#f0f0f0] hover:bg-white/[0.07] cursor-pointer"
            >
              {copied ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
              <span>{copied ? t('common.copied', 'Copied') : t('inspector.copyPath', 'Copy path')}</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              className="p-1 rounded-md text-[#acacac] hover:text-[#f0f0f0] hover:bg-white/[0.08] cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div
          ref={scrollContainerRef}
          onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
          className="flex-1 min-h-0 overflow-auto bg-[#0a0a0a] font-mono text-[11.5px] leading-5"
        >
          {fileQ.isLoading && (
            <div className="p-6 text-center text-[#737373]">{t('inspector.loadingFile', 'Loading file...')}</div>
          )}
          {fileQ.isError && (
            <div className="p-6 text-center text-rose-400">{(fileQ.error as Error).message}</div>
          )}
          {fileQ.data?.is_binary && (
            <div className="p-8 text-center text-[#acacac]">
              {t('inspector.binaryFile', 'Binary file cannot be previewed.')}
            </div>
          )}
          {fileQ.data && !fileQ.data.is_binary && (
            <table className="w-full border-collapse">
              <tbody>
                {topSpacerHeight > 0 && (
                  <tr aria-hidden="true" style={{ height: topSpacerHeight }}>
                    <td colSpan={2} />
                  </tr>
                )}
                {lines.slice(startIdx, endIdx).map((line, offset) => {
                  const lineNo = startIdx + offset + 1;
                  const isTarget = highlightLine === lineNo;
                  return (
                    <tr
                      key={lineNo}
                      style={{ height: FILE_PREVIEW_ROW_HEIGHT }}
                      className={isTarget ? 'bg-amber-400/15' : 'hover:bg-white/[0.03]'}
                    >
                      <td className="w-12 min-w-[48px] select-none text-right pr-3 pl-2 text-[#525252] border-r border-white/[0.05] align-top tabular-nums">
                        {lineNo}
                      </td>
                      <td className="pl-3 pr-4 whitespace-pre text-[#e5e5e5]">{line || ' '}</td>
                    </tr>
                  );
                })}
                {bottomSpacerHeight > 0 && (
                  <tr aria-hidden="true" style={{ height: bottomSpacerHeight }}>
                    <td colSpan={2} />
                  </tr>
                )}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </div>
  );
};

function FileTypeGlyph({ filePath, className }: { filePath: string; className?: string }) {
  const ext = filePath.split('.').pop()?.toLowerCase() ?? '';
  if (
    ['ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'go', 'rs', 'py', 'css', 'scss', 'html', 'htm', 'json', 'yaml', 'yml', 'toml', 'sh', 'ps1', 'bat', 'sql', 'c', 'cpp', 'h', 'java', 'kt', 'rb', 'php'].includes(ext)
  ) {
    return <FileCode2 className={className} />;
  }
  if (['md', 'mdx', 'txt', 'log', 'csv', 'env', 'gitignore', 'lock'].includes(ext)) {
    return <FileText className={className} />;
  }
  return <FileIcon className={className} />;
}

function gitExplorerStatusColor(st: string): string {
  switch (st) {
    case 'M':
      return '#e2c08d';
    case 'A':
    case 'U':
    case 'R':
      return '#73c991';
    case 'D':
      return '#c74e39';
    default:
      return '#acacac';
  }
}

const ExplorerDirectoryNode: React.FC<{
  cwd: string;
  entry: WorkspaceTreeEntry;
  depth: number;
  filter: string;
  showDotfiles: boolean;
  showIgnored: boolean;
  collapseRev: number;
  selectedPath: string | null;
  gitStatusMap: Map<string, string>;
  onSelectPath: (path: string) => void;
  onOpenFile: (path: string) => void;
}> = React.memo(({
  cwd,
  entry,
  depth,
  filter,
  showDotfiles,
  showIgnored,
  collapseRev,
  selectedPath,
  gitStatusMap,
  onSelectPath,
  onOpenFile,
}) => {
  const [expanded, setExpanded] = useState(false);

  React.useEffect(() => {
    if (collapseRev > 0) setExpanded(false);
  }, [collapseRev]);

  const childrenQ = useQuery({
    queryKey: ['workspace-tree', cwd, entry.path],
    queryFn: () => api.workspaceTree(cwd, entry.path),
    enabled: (showDotfiles || !entry.hidden) && entry.is_dir && expanded,
    staleTime: 15000,
  });

  if (!showDotfiles && entry.hidden) return null;
  if (!showIgnored && entry.ignored) return null;

  const isSelected = selectedPath === entry.path;
  const nodeStatus = gitStatusMap.get(entry.path) ?? null;
  const statusColor = nodeStatus ? gitExplorerStatusColor(nodeStatus) : null;
  const isIgnored = Boolean(entry.ignored);

  if (!entry.is_dir) {
    if (filter && !entry.name.toLowerCase().includes(filter) && !entry.path.toLowerCase().includes(filter)) {
      return null;
    }
    return (
      <button
        type="button"
        onClick={() => {
          onSelectPath(entry.path);
          onOpenFile(entry.path);
        }}
        style={{ paddingLeft: 8 + depth * 16 }}
        className={`w-full flex items-center gap-1 pr-2 py-1 rounded-sm text-xs text-left transition-colors cursor-pointer ${
          isSelected ? 'bg-[#404040]/70 text-[#f0f0f0]' : 'text-[#f0f0f0] hover:bg-[#404040]/50 hover:text-white'
        }`}
      >
        <span className="size-3 shrink-0" />
        <FileTypeGlyph filePath={entry.path} className="size-3 text-[#acacac] shrink-0" />
        <span
          className={`truncate ${isIgnored && !nodeStatus ? 'italic pr-0.5 text-[#737373]' : ''}`}
          style={statusColor ? { color: statusColor } : undefined}
        >
          {entry.name}
        </span>
        {nodeStatus ? (
          <span
            className="ml-auto shrink-0 text-[10px] font-semibold tracking-wide mr-1"
            style={{ color: statusColor ?? undefined }}
          >
            {nodeStatus}
          </span>
        ) : isIgnored ? (
          <CircleSlash
            aria-label="Ignored by .gitignore"
            className="ml-auto size-3 shrink-0 mr-1 text-[#737373]"
          />
        ) : null}
      </button>
    );
  }

  return (
    <div>
      <button
        type="button"
        onClick={() => {
          onSelectPath(entry.path);
          setExpanded((v) => !v);
        }}
        style={{ paddingLeft: 8 + depth * 16 }}
        className={`w-full flex items-center gap-1 pr-2 py-1 rounded-sm text-xs text-left transition-colors cursor-pointer ${
          isSelected ? 'bg-[#404040]/70 text-[#f0f0f0]' : 'text-[#f0f0f0] hover:bg-[#404040]/50 hover:text-white'
        }`}
      >
        <ChevronRight
          className={`size-3 text-[#737373] shrink-0 transition-transform ${expanded ? 'rotate-90' : ''}`}
        />
        {expanded ? (
          <FolderOpen className="size-3 text-[#acacac] shrink-0" />
        ) : (
          <Folder className="size-3 text-[#acacac] shrink-0" />
        )}
        <span
          className={`truncate ${isIgnored && !nodeStatus ? 'italic pr-0.5 text-[#737373]' : ''}`}
          style={statusColor ? { color: statusColor } : undefined}
        >
          {entry.name}
        </span>
        {nodeStatus ? (
          <span
            className="ml-auto shrink-0 text-[10px] font-semibold tracking-wide mr-1"
            style={{ color: statusColor ?? undefined }}
          >
            {nodeStatus}
          </span>
        ) : isIgnored ? (
          <CircleSlash
            aria-label="Ignored by .gitignore"
            className="ml-auto size-3 shrink-0 mr-1 text-[#737373]"
          />
        ) : null}
      </button>
      {expanded && (
        <div>
          {childrenQ.isLoading && (
            <div style={{ paddingLeft: 24 + depth * 16 }} className="py-1 text-[11px] text-[#737373]">
              ...
            </div>
          )}
          {(childrenQ.data?.items ?? []).map((child) => (
            <ExplorerDirectoryNode
              key={child.path}
              cwd={cwd}
              entry={child}
              depth={depth + 1}
              filter={filter}
              showDotfiles={showDotfiles}
              showIgnored={showIgnored}
              collapseRev={collapseRev}
              selectedPath={selectedPath}
              gitStatusMap={gitStatusMap}
              onSelectPath={onSelectPath}
              onOpenFile={onOpenFile}
            />
          ))}
        </div>
      )}
    </div>
  );
});

const INITIAL_MATCHES_PER_FILE = 50;

const SearchMatchRow: React.FC<{
  match: WorkspaceSearchMatch;
  onClick: () => void;
}> = React.memo(({ match, onClick }) => {
  const parts = useMemo(() => {
    const content = match.line_content;
    const chars = Array.from(content);
    const col = match.column - 1;
    const len = match.length;
    if (col >= 0 && len > 0 && col + len <= chars.length) {
      const BEFORE_MAX = 26;
      const rawBefore = chars.slice(0, col).join('').trimStart();
      const before =
        rawBefore.length > BEFORE_MAX
          ? `…${rawBefore.slice(rawBefore.length - BEFORE_MAX)}`
          : rawBefore;
      return {
        before,
        hit: chars.slice(col, col + len).join(''),
        after: chars.slice(col + len).join(''),
      };
    }
    return { before: content.trimStart(), hit: '', after: '' };
  }, [match.line_content, match.column, match.length]);

  return (
    <button
      type="button"
      onClick={onClick}
      className="min-h-[18px] h-auto w-full flex items-center justify-start gap-1 rounded-none py-px pr-2 pl-7 text-left font-medium hover:bg-white/[0.06] transition-colors cursor-pointer"
    >
      <span className="text-[10px] text-[#acacac] shrink-0 tabular-nums mt-px">
        {match.line}
      </span>
      <span className="text-xs flex min-w-0 flex-1 items-baseline overflow-hidden whitespace-pre">
        <span className="text-[#acacac] min-w-0 truncate">{parts.before}</span>
        {parts.hit && (
          <span className="bg-amber-400/30 text-[#f0f0f0] rounded-sm max-w-full shrink-0 truncate">
            {parts.hit}
          </span>
        )}
        <span className="text-[#acacac] min-w-0 truncate">{parts.after}</span>
      </span>
    </button>
  );
});

const SearchFileGroup: React.FC<{
  file: WorkspaceSearchFileResult;
  collapsed: boolean;
  onToggle: () => void;
  onOpenMatch: (path: string, line: number) => void;
}> = React.memo(({ file, collapsed, onToggle, onOpenMatch }) => {
  const [showAll, setShowAll] = useState(false);
  const { fileName, dirPath } = splitFilePath(file.path);
  const visibleMatches = showAll ? file.matches : file.matches.slice(0, INITIAL_MATCHES_PER_FILE);
  const hiddenCount = file.matches.length - visibleMatches.length;

  return (
    <div className="pt-1.5">
      <button
        type="button"
        onClick={onToggle}
        title={file.path}
        aria-expanded={!collapsed}
        className="w-full flex items-center gap-1 px-2 py-0.5 text-left font-medium hover:bg-white/[0.06] transition-colors cursor-pointer"
      >
        <ChevronRight
          className={`size-3 shrink-0 text-[#acacac] transition-transform ${!collapsed ? 'rotate-90' : ''}`}
        />
        <FileTypeGlyph filePath={file.path} className="size-3.5 shrink-0 text-[#acacac]" />
        <div className="min-w-0 flex-1 text-xs">
          <span className="min-w-0 block truncate">
            <span className="text-[#f0f0f0]">{fileName}</span>
            {dirPath && <span className="ml-1.5 text-[11px] text-[#acacac]">{dirPath}</span>}
          </span>
        </div>
        <span className="text-[10px] text-[#acacac] shrink-0 bg-white/[0.08] rounded-full px-1.5 tabular-nums">
          {file.matches.length}
        </span>
      </button>
      {!collapsed && (
        <div>
          {visibleMatches.map((m, idx) => (
            <SearchMatchRow
              key={`${m.line}:${m.column}:${idx}`}
              match={m}
              onClick={() => onOpenMatch(file.path, m.line)}
            />
          ))}
          {hiddenCount > 0 && (
            <button
              type="button"
              onClick={() => setShowAll(true)}
              className="w-full pl-14 pr-2 py-1 text-left text-[11px] text-[#acacac] hover:text-[#f0f0f0] hover:bg-white/[0.04] cursor-pointer"
            >
              Show {hiddenCount} more matches…
            </button>
          )}
        </div>
      )}
    </div>
  );
});

const FileExplorerPanel: React.FC<{
  cwd?: string;
  focusContentsNonce?: number;
  onContentsFocused?: () => void;
  onOpenFile?: (
    cwd: string,
    filePath: string,
    opts?: { line?: number; preview?: boolean; splitRight?: boolean },
  ) => void;
}> = ({
  cwd,
  focusContentsNonce = 0,
  onContentsFocused,
  onOpenFile,
}) => {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [viewMode, setViewMode] = useState<'names' | 'contents'>('names');
  const [filter, setFilter] = useState('');
  const [showDotfiles, setShowDotfiles] = useState(true);
  const [showIgnored, setShowIgnored] = useState(true);
  const [collapseRev, setCollapseRev] = useState(0);
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [moreOpen, setMoreOpen] = useState(false);
  const [previewTarget, setPreviewTarget] = useState<{ path: string; line?: number } | null>(null);
  const moreMenuRef = React.useRef<HTMLDivElement>(null);
  const nameInputRef = React.useRef<HTMLInputElement>(null);
  const contentInputRef = React.useRef<HTMLInputElement>(null);
  const [pendingFocusContents, setPendingFocusContents] = useState(false);

  // Reset file selection & preview when switching workspace/worktree
  React.useEffect(() => {
    setSelectedPath(null);
    setPreviewTarget(null);
  }, [cwd]);

  // Ctrl+Shift+F: switch to Contents mode and queue focus+select once the input is mounted
  React.useEffect(() => {
    if (!focusContentsNonce) return;
    setViewMode('contents');
    setPendingFocusContents(true);
  }, [focusContentsNonce]);

  React.useEffect(() => {
    if (!pendingFocusContents || viewMode !== 'contents') return;
    const raf = window.requestAnimationFrame(() => {
      const input = contentInputRef.current;
      if (input) {
        input.focus({ preventScroll: true });
        input.select();
      }
      setPendingFocusContents(false);
      onContentsFocused?.();
    });
    return () => window.cancelAnimationFrame(raf);
  }, [pendingFocusContents, viewMode, onContentsFocused]);

  // Names recursive search state (debounced + abortable)
  const [nameMatches, setNameMatches] = useState<WorkspaceFileMatch[]>([]);
  const [nameSearching, setNameSearching] = useState(false);

  // Contents search state (debounced + abortable)
  const [contentQuery, setContentQuery] = useState('');
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [wholeWord, setWholeWord] = useState(false);
  const [useRegex, setUseRegex] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [includePattern, setIncludePattern] = useState('');
  const [excludePattern, setExcludePattern] = useState('');
  const [searchResult, setSearchResult] = useState<WorkspaceSearchResponse | null>(null);
  const [searchLoading, setSearchLoading] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [collapsedSearchFiles, setCollapsedSearchFiles] = useState<Record<string, boolean>>({});
  const [searchRefreshRev, setSearchRefreshRev] = useState(0);

  React.useEffect(() => {
    if (!moreOpen) return;
    const onMouseDown = (e: MouseEvent) => {
      if (moreMenuRef.current && !moreMenuRef.current.contains(e.target as Node)) {
        setMoreOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMoreOpen(false);
    };
    window.addEventListener('mousedown', onMouseDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('mousedown', onMouseDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [moreOpen]);

  const rootQ = useQuery({
    queryKey: ['workspace-tree', cwd, ''],
    queryFn: () => api.workspaceTree(cwd!, ''),
    enabled: !!cwd,
    staleTime: 15000,
  });

  const gitStatusQ = useQuery({
    queryKey: ['workspace-git-status', cwd],
    queryFn: () => api.workspaceGitStatus(cwd!),
    enabled: !!cwd,
    staleTime: 10000,
  });

  // Build exact file + parent-folder Git status decoration map (priority: M > D > A > U)
  const gitStatusMap = useMemo(() => {
    const map = new Map<string, string>();
    const gs = gitStatusQ.data;
    if (!gs || !gs.is_git) return map;
    const priority: Record<string, number> = { M: 4, D: 3, A: 2, R: 2, U: 1 };
    const setStatus = (relPath: string, st: string) => {
      const norm = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
      if (!norm) return;
      const cur = map.get(norm);
      if (!cur || (priority[st] ?? 0) > (priority[cur] ?? 0)) {
        map.set(norm, st);
      }
      // Roll up to all ancestor directories (e.g. internal/api/server.go -> internal/api, internal)
      let idx = norm.lastIndexOf('/');
      while (idx > 0) {
        const dir = norm.slice(0, idx);
        const curDir = map.get(dir);
        if (!curDir || (priority[st] ?? 0) > (priority[curDir] ?? 0)) {
          map.set(dir, st);
        }
        idx = dir.lastIndexOf('/');
      }
    };
    for (const f of gs.staged ?? []) setStatus(f.path, f.status === '?' ? 'U' : f.status);
    for (const f of gs.unstaged ?? []) setStatus(f.path, f.status === '?' ? 'U' : f.status);
    for (const f of gs.untracked ?? []) setStatus(f.path, 'U');
    return map;
  }, [gitStatusQ.data]);

  // Fast debounced recursive file-name search when user types in Names mode
  React.useEffect(() => {
    const q = filter.trim();
    if (!cwd || viewMode !== 'names' || !q) {
      setNameMatches([]);
      setNameSearching(false);
      return;
    }
    const controller = new AbortController();
    setNameSearching(true);
    const timer = window.setTimeout(() => {
      api
        .workspaceFindFiles(cwd, q, { showDotfiles, limit: 150, signal: controller.signal })
        .then((res) => {
          if (!controller.signal.aborted) {
            setNameMatches(res.items ?? []);
            setNameSearching(false);
          }
        })
        .catch(() => {
          if (!controller.signal.aborted) {
            setNameSearching(false);
          }
        });
    }, 110);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [cwd, viewMode, filter, showDotfiles]);

  // Fast debounced content search when user types in Contents mode
  React.useEffect(() => {
    const q = contentQuery;
    if (!cwd || viewMode !== 'contents' || !q.trim()) {
      setSearchResult(null);
      setSearchError(null);
      setSearchLoading(false);
      return;
    }
    const controller = new AbortController();
    setSearchLoading(true);
    setSearchError(null);
    const timer = window.setTimeout(() => {
      api
        .workspaceSearch(cwd, q, {
          caseSensitive,
          wholeWord,
          regex: useRegex,
          include: includePattern,
          exclude: excludePattern,
          maxResults: 500,
          signal: controller.signal,
        })
        .then((res) => {
          if (!controller.signal.aborted) {
            setSearchResult(res);
            setCollapsedSearchFiles({});
            setSearchLoading(false);
          }
        })
        .catch((err: any) => {
          if (!controller.signal.aborted) {
            setSearchLoading(false);
            setSearchError(err?.message || 'Search failed');
          }
        });
    }, 160);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [cwd, viewMode, contentQuery, caseSensitive, wholeWord, useRegex, includePattern, excludePattern, searchRefreshRev]);

  const normalizedFilter = filter.trim().toLowerCase();
  const repoLabel = cwd ? cwd.split(/[\\/]/).filter(Boolean).pop() : t('inspector.noWorkspace', 'No workspace');
  const activeFilterCount = Number(Boolean(includePattern.trim())) + Number(Boolean(excludePattern.trim()));

  const handleCollapseAll = () => {
    if (viewMode === 'contents' && searchResult?.files) {
      const allCollapsed: Record<string, boolean> = {};
      for (const f of searchResult.files) allCollapsed[f.path] = true;
      setCollapsedSearchFiles(allCollapsed);
    } else {
      setCollapseRev((n) => n + 1);
    }
  };

  const handleOpenFile = React.useCallback(
    (path: string, opts?: { line?: number; preview?: boolean; splitRight?: boolean }) => {
      if (onOpenFile && cwd) {
        onOpenFile(cwd, path, opts);
      } else {
        setPreviewTarget({ path, line: opts?.line });
      }
    },
    [onOpenFile, cwd],
  );

  const handleRefresh = () => {
    if (viewMode === 'contents') {
      setSearchRefreshRev((n) => n + 1);
    } else {
      qc.invalidateQueries({ queryKey: ['workspace-tree', cwd] });
    }
  };

  return (
    <div className="flex flex-col h-full bg-[#171717] select-none">
      {/* Exact h-8 FileExplorerToolbar: repoName + Collapse All + Refresh + More (...) */}
      <div className="flex h-8 min-h-8 items-center gap-1 border-b border-white/[0.07] px-2 shrink-0">
        <span className="min-w-0 flex-1 truncate text-xs font-medium text-[#f0f0f0]" title={cwd}>
          {repoLabel}
        </span>
        <TakoTooltip content={t('inspector.collapseAll', 'Collapse All')}>
          <button
            type="button"
            disabled={
              !cwd ||
              (viewMode === 'names' && Boolean(normalizedFilter)) ||
              (viewMode === 'contents' && !(searchResult?.files?.length))
            }
            onClick={handleCollapseAll}
            className="flex size-6 items-center justify-center rounded-md text-[#acacac] hover:text-[#f0f0f0] hover:bg-white/[0.08] disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
          >
            <ListCollapse className="size-3" />
          </button>
        </TakoTooltip>
        <TakoTooltip content={t('inspector.refreshExplorer', 'Refresh Explorer')}>
          <button
            type="button"
            disabled={!cwd}
            onClick={handleRefresh}
            className="flex size-6 items-center justify-center rounded-md text-[#acacac] hover:text-[#f0f0f0] hover:bg-white/[0.08] disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
          >
            <RefreshCw
              className={`size-3 ${
                (viewMode === 'names' && rootQ.isFetching) || (viewMode === 'contents' && searchLoading)
                  ? 'animate-spin text-[#f0f0f0]'
                  : ''
              }`}
            />
          </button>
        </TakoTooltip>
        <div ref={moreMenuRef} className="relative">
          <TakoTooltip content={t('inspector.moreExplorerActions', 'More Explorer Actions')}>
            <button
              type="button"
              onClick={() => setMoreOpen((v) => !v)}
              className={`flex size-6 items-center justify-center rounded-md transition-colors cursor-pointer ${
                moreOpen
                  ? 'bg-white/[0.12] text-[#f0f0f0]'
                  : 'text-[#acacac] hover:text-[#f0f0f0] hover:bg-white/[0.08]'
              }`}
            >
              <Ellipsis className="size-3" />
            </button>
          </TakoTooltip>
          {moreOpen && (
            <div className="absolute right-0 top-7 z-40 w-44 rounded-[10px] p-[5px] tako-menu text-xs text-[#e5e5e5]">
              <button
                type="button"
                onClick={() => {
                  setShowDotfiles((v) => !v);
                  setMoreOpen(false);
                }}
                className="w-full flex items-center justify-between px-2 py-1.5 rounded-md hover:bg-white/[0.08] text-left cursor-pointer"
              >
                <span>{t('inspector.showDotfiles', 'Show Dotfiles')}</span>
                {showDotfiles && <Check className="w-3.5 h-3.5 text-[#f0f0f0]" />}
              </button>
              <button
                type="button"
                onClick={() => {
                  setShowIgnored((v) => !v);
                  setMoreOpen(false);
                }}
                className="w-full flex items-center justify-between px-2 py-1.5 rounded-md hover:bg-white/[0.08] text-left cursor-pointer"
              >
                <span>{t('inspector.showIgnored', 'Show Git-Ignored Files')}</span>
                {showIgnored && <Check className="w-3.5 h-3.5 text-[#f0f0f0]" />}
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Segmented Switch (Names | Contents) + Active Query Strip */}
      <div className="px-2 pt-2 pb-1.5 border-b border-white/[0.06] space-y-1.5 shrink-0">
        <div className="rounded-md bg-[#262626] p-0.5">
          <div className="flex h-6 w-full items-center gap-1" role="tablist" aria-label="Explorer search mode">
            <button
              type="button"
              role="tab"
              aria-selected={viewMode === 'names'}
              onClick={() => {
                setViewMode('names');
                setTimeout(() => nameInputRef.current?.focus(), 0);
              }}
              className={`min-w-0 flex-1 h-6 rounded-[5px] text-xs font-medium transition-colors cursor-pointer ${
                viewMode === 'names'
                  ? 'bg-[#404040] text-[#f0f0f0]'
                  : 'text-[#acacac] hover:text-[#f0f0f0]'
              }`}
            >
              {t('inspector.modeNames', 'Names')}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={viewMode === 'contents'}
              onClick={() => {
                setViewMode('contents');
                setTimeout(() => contentInputRef.current?.focus(), 0);
              }}
              className={`min-w-0 flex-1 h-6 rounded-[5px] text-xs font-medium transition-colors cursor-pointer ${
                viewMode === 'contents'
                  ? 'bg-[#404040] text-[#f0f0f0]'
                  : 'text-[#acacac] hover:text-[#f0f0f0]'
              }`}
            >
              {t('inspector.modeContents', 'Contents')}
            </button>
          </div>
        </div>

        {viewMode === 'names' ? (
          <div className="flex h-8 items-center gap-1.5 rounded-md border border-white/[0.1] bg-[#262626]/65 px-2 focus-within:border-white/35 focus-within:ring-1 focus-within:ring-white/20">
            <ListFilter className="size-3.5 text-[#acacac] shrink-0" />
            <input
              ref={nameInputRef}
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  e.preventDefault();
                  if (filter) setFilter('');
                  else e.currentTarget.blur();
                }
              }}
              placeholder={t('inspector.findFilesPlaceholder', 'Find files')}
              spellCheck={false}
              className="flex-1 min-w-0 bg-transparent text-xs text-[#f0f0f0] placeholder:text-[#acacac]/75 focus:outline-none"
            />
            {nameSearching && <Loader2 className="size-3 shrink-0 animate-spin text-[#acacac]" />}
            {filter && (
              <button
                type="button"
                onClick={() => setFilter('')}
                aria-label={t('inspector.clearFilter', 'Clear filter')}
                className="p-0.5 rounded-sm text-[#737373] hover:text-[#f0f0f0] cursor-pointer"
              >
                <X className="size-3" />
              </button>
            )}
          </div>
        ) : (
          <div className="space-y-1">
            <div className="flex h-8 items-center gap-1 rounded-md border border-white/[0.1] bg-[#262626]/65 px-2 focus-within:border-white/35 focus-within:ring-1 focus-within:ring-white/20">
              <Search className="size-3.5 text-[#acacac] shrink-0" />
              <input
                ref={contentInputRef}
                value={contentQuery}
                onChange={(e) => setContentQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    e.preventDefault();
                    if (contentQuery) setContentQuery('');
                    else e.currentTarget.blur();
                  } else if (e.key === 'Enter' && contentQuery.trim()) {
                    e.preventDefault();
                    setSearchRefreshRev((n) => n + 1);
                  }
                }}
                placeholder={t('inspector.searchContentsPlaceholder', 'Search')}
                spellCheck={false}
                className="flex-1 min-w-0 bg-transparent py-1 text-xs text-[#f0f0f0] placeholder:text-[#acacac]/75 focus:outline-none"
              />
              {searchLoading && <Loader2 className="size-3 shrink-0 animate-spin text-[#acacac]" />}
              {contentQuery && (
                <button
                  type="button"
                  onClick={() => setContentQuery('')}
                  aria-label="Clear search"
                  className="p-0.5 rounded-sm text-[#737373] hover:text-[#f0f0f0] cursor-pointer"
                >
                  <X className="size-3" />
                </button>
              )}
              <TakoTooltip content={t('inspector.matchCase', 'Match Case')}>
                <button
                  type="button"
                  aria-pressed={caseSensitive}
                  onClick={() => setCaseSensitive((v) => !v)}
                  className={`p-0.5 rounded-sm transition-colors shrink-0 cursor-pointer ${
                    caseSensitive
                      ? 'bg-white/[0.18] text-[#f0f0f0]'
                      : 'text-[#acacac] hover:text-[#f0f0f0] hover:bg-white/[0.08]'
                  }`}
                >
                  <CaseSensitive className="size-3.5" />
                </button>
              </TakoTooltip>
              <TakoTooltip content={t('inspector.matchWholeWord', 'Match Whole Word')}>
                <button
                  type="button"
                  aria-pressed={wholeWord}
                  onClick={() => setWholeWord((v) => !v)}
                  className={`p-0.5 rounded-sm transition-colors shrink-0 cursor-pointer ${
                    wholeWord
                      ? 'bg-white/[0.18] text-[#f0f0f0]'
                      : 'text-[#acacac] hover:text-[#f0f0f0] hover:bg-white/[0.08]'
                  }`}
                >
                  <WholeWord className="size-3.5" />
                </button>
              </TakoTooltip>
              <TakoTooltip content={t('inspector.useRegex', 'Use Regular Expression')}>
                <button
                  type="button"
                  aria-pressed={useRegex}
                  onClick={() => setUseRegex((v) => !v)}
                  className={`p-0.5 rounded-sm transition-colors shrink-0 cursor-pointer ${
                    useRegex
                      ? 'bg-white/[0.18] text-[#f0f0f0]'
                      : 'text-[#acacac] hover:text-[#f0f0f0] hover:bg-white/[0.08]'
                  }`}
                >
                  <Regex className="size-3.5" />
                </button>
              </TakoTooltip>
            </div>

            {/* Collapsible Search Filters (... toggle) */}
            <div className="flex items-center justify-end gap-1 min-h-5">
              {activeFilterCount > 0 && (
                <span className="text-[10px] tabular-nums text-[#acacac]">
                  {activeFilterCount} active
                </span>
              )}
              <TakoTooltip content={t('inspector.toggleSearchDetails', 'Toggle search details')}>
                <button
                  type="button"
                  aria-expanded={filtersOpen}
                  onClick={() => setFiltersOpen((v) => !v)}
                  className={`flex size-5 items-center justify-center rounded-md transition-colors cursor-pointer ${
                    filtersOpen || activeFilterCount > 0
                      ? 'bg-white/[0.1] text-[#f0f0f0]'
                      : 'text-[#acacac] hover:text-[#f0f0f0] hover:bg-white/[0.08]'
                  }`}
                >
                  <Ellipsis className="size-3.5" />
                </button>
              </TakoTooltip>
            </div>

            {filtersOpen && (
              <div className="space-y-1.5 pb-1">
                <label className="flex flex-col gap-0.5">
                  <span className="text-[10.5px] text-[#acacac]">
                    {t('inspector.filesToInclude', 'files to include')}
                  </span>
                  <input
                    value={includePattern}
                    onChange={(e) => setIncludePattern(e.target.value)}
                    placeholder="e.g. *.ts, src/**"
                    spellCheck={false}
                    className="h-7 rounded-md border border-white/[0.09] bg-white/[0.03] px-2 text-xs text-[#f0f0f0] placeholder:text-[#737373] focus:outline-none focus:border-white/30"
                  />
                </label>
                <label className="flex flex-col gap-0.5">
                  <span className="text-[10.5px] text-[#acacac]">
                    {t('inspector.filesToExclude', 'files to exclude')}
                  </span>
                  <input
                    value={excludePattern}
                    onChange={(e) => setExcludePattern(e.target.value)}
                    placeholder="e.g. *.min.js, dist/**"
                    spellCheck={false}
                    className="h-7 rounded-md border border-white/[0.09] bg-white/[0.03] px-2 text-xs text-[#f0f0f0] placeholder:text-[#737373] focus:outline-none focus:border-white/30"
                  />
                </label>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Results Body */}
      {viewMode === 'names' ? (
        <div className="flex-1 min-h-0 overflow-y-auto py-1">
          {!cwd && (
            <div className="text-xs text-[#737373] text-center py-8 px-3">
              {t('inspector.selectWorkspaceHint', 'Select a project or workspace to browse files.')}
            </div>
          )}
          {cwd && normalizedFilter ? (
            nameMatches.length === 0 && !nameSearching ? (
              <div className="text-xs text-[#737373] text-center py-8 px-3">
                {t('inspector.noMatchingFiles', 'No matching files.')}
              </div>
            ) : (
              <div>
                {nameMatches.map((m) => {
                  const st = gitStatusMap.get(m.path) ?? null;
                  const stColor = st ? gitExplorerStatusColor(st) : null;
                  const isSel = selectedPath === m.path;
                  return (
                    <button
                      key={m.path}
                      type="button"
                      title={m.path}
                      onClick={() => {
                        setSelectedPath(m.path);
                        handleOpenFile(m.path, { preview: true });
                      }}
                      className={`w-full flex items-center gap-1.5 px-2.5 py-1 rounded-sm text-xs text-left transition-colors cursor-pointer ${
                        isSel
                          ? 'bg-[#404040]/70 text-[#f0f0f0]'
                          : 'text-[#f0f0f0] hover:bg-[#404040]/50 hover:text-white'
                      }`}
                    >
                      <FileTypeGlyph filePath={m.path} className="size-3 text-[#acacac] shrink-0" />
                      <span className="min-w-0 flex-1 truncate">
                        <span style={stColor ? { color: stColor } : undefined}>{m.name}</span>
                        {m.dir && <span className="ml-1.5 text-[11px] text-[#737373]">{m.dir}</span>}
                      </span>
                      {st && (
                        <span
                          className="ml-auto shrink-0 text-[10px] font-semibold tracking-wide"
                          style={{ color: stColor ?? undefined }}
                        >
                          {st}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            )
          ) : (
            <>
              {cwd && rootQ.isLoading && (
                <div className="text-xs text-[#737373] text-center py-6">
                  {t('inspector.loadingFiles', 'Loading workspace files...')}
                </div>
              )}
              {cwd &&
                (rootQ.data?.items ?? []).map((entry) => (
                  <ExplorerDirectoryNode
                    key={entry.path}
                    cwd={cwd}
                    entry={entry}
                    depth={0}
                    filter=""
                    showDotfiles={showDotfiles}
                    showIgnored={showIgnored}
                    collapseRev={collapseRev}
                    selectedPath={selectedPath}
                    gitStatusMap={gitStatusMap}
                    onSelectPath={setSelectedPath}
                    onOpenFile={handleOpenFile}
                  />
                ))}
            </>
          )}
        </div>
      ) : (
        <div className="flex-1 min-h-0 flex flex-col">
          {!searchError &&
            searchResult &&
            contentQuery.trim() &&
            (searchResult.total_matches > 0 || searchResult.truncated) && (
              <div className="px-2.5 py-1 text-[11px] text-[#acacac] border-b border-white/[0.06] shrink-0 tabular-nums">
                {searchResult.total_matches}{' '}
                {searchResult.total_matches === 1 ? 'result' : 'results'} in {searchResult.total_files}{' '}
                {searchResult.total_files === 1 ? 'file' : 'files'}
                {searchResult.truncated ? ' (results truncated)' : ''}
              </div>
            )}
          <div className="flex-1 min-h-0 overflow-y-auto pb-2">
            {!cwd && (
              <div className="flex h-32 items-center justify-center text-xs text-[#acacac]/75 px-3 text-center">
                {t('inspector.selectWorkspaceHint', 'Select a workspace to search')}
              </div>
            )}
            {cwd && !contentQuery.trim() && (
              <div className="flex h-32 items-center justify-center text-xs text-[#acacac]/75 px-3 text-center">
                {t('inspector.typeToSearchContents', 'Type to search in files')}
              </div>
            )}
            {cwd && searchError && (
              <div
                role="alert"
                className="mx-2 mt-2 rounded-md border border-rose-500/30 bg-rose-500/10 px-2.5 py-2 text-[11px] text-rose-300 whitespace-pre-wrap break-words"
              >
                {searchError}
              </div>
            )}
            {cwd && contentQuery.trim() && !searchLoading && !searchError && searchResult && searchResult.files.length === 0 && (
              <div className="px-3 py-6 text-xs text-[#acacac]">
                {t('inspector.noResultsFound', 'No results. Try another search or adjust your filters.')}
              </div>
            )}
            {cwd &&
              searchResult?.files.map((file) => (
                <SearchFileGroup
                  key={file.path}
                  file={file}
                  collapsed={Boolean(collapsedSearchFiles[file.path])}
                  onToggle={() =>
                    setCollapsedSearchFiles((prev) => ({
                      ...prev,
                      [file.path]: !prev[file.path],
                    }))
                  }
                  onOpenMatch={(path, line) => handleOpenFile(path, { line, preview: false })}
                />
              ))}
          </div>
        </div>
      )}

      {cwd && previewTarget && (
        <FilePreviewModal
          cwd={cwd}
          filePath={previewTarget.path}
          highlightLine={previewTarget.line}
          onClose={() => setPreviewTarget(null)}
        />
      )}
    </div>
  );
};

/* ============================================================================
 * 2. SOURCE CONTROL (GIT) TAB PANEL
 * ============================================================================ */

const DiffViewerModal: React.FC<{
  cwd: string;
  filePath: string;
  staged: boolean;
  untracked: boolean;
  committed?: boolean;
  onClose: () => void;
}> = ({ cwd, filePath, staged, untracked, committed, onClose }) => {
  const { t } = useTranslation();
  const diffQ = useQuery({
    queryKey: ['workspace-git-diff', cwd, filePath, staged, untracked, committed],
    queryFn: () => api.workspaceGitDiff(cwd, filePath, { staged, untracked, committed }),
  });

  const lines = useMemo(() => (diffQ.data?.diff ?? '').split(/\r?\n/), [diffQ.data?.diff]);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center tako-backdrop p-3 md:p-6"
      onClick={onClose}
    >
      <div
        className="w-full max-w-4xl h-[82vh] flex flex-col rounded-[10px] tako-dialog overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-4 py-2.5 border-b border-white/[0.08]">
          <div className="flex items-center gap-2 min-w-0">
            <GitBranchIcon className="w-3.5 h-3.5 text-[#acacac] shrink-0" />
            <span className="font-mono text-xs text-[#f0f0f0] truncate">{filePath || diffQ.data?.path || 'Diff'}</span>
            <span className="px-1.5 py-0.5 rounded bg-white/[0.07] text-[10px] text-[#acacac]">
              {committed
                ? t('inspector.committedBadge', 'Committed')
                : staged
                  ? t('inspector.stagedBadge', 'Staged')
                  : untracked
                    ? t('inspector.untrackedBadge', 'Untracked')
                    : t('inspector.workingTreeBadge', 'Working Tree')}
            </span>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded-md text-[#acacac] hover:text-[#f0f0f0] hover:bg-white/[0.08] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 min-h-0 overflow-auto bg-[#0a0a0a] p-2 font-mono text-[11.5px] leading-5">
          {diffQ.isLoading && (
            <div className="p-6 text-center text-[#737373]">{t('inspector.loadingDiff', 'Loading diff...')}</div>
          )}
          {diffQ.data && !diffQ.data.diff.trim() && (
            <div className="p-6 text-center text-[#737373]">{t('inspector.emptyDiff', 'No diff output.')}</div>
          )}
          {diffQ.data &&
            diffQ.data.diff.trim() &&
            lines.map((line, idx) => {
              const cls = line.startsWith('+++') || line.startsWith('---')
                ? 'text-[#acacac] font-semibold'
                : line.startsWith('@@')
                  ? 'text-sky-400 bg-sky-500/10'
                  : line.startsWith('+')
                    ? 'text-emerald-300 bg-emerald-500/12'
                    : line.startsWith('-')
                      ? 'text-rose-300 bg-rose-500/12'
                      : 'text-[#d4d4d4]';
  return (
                <div key={idx} className={`px-2 whitespace-pre ${cls}`}>
                  {line || ' '}
                </div>
              );
            })}
        </div>
      </div>
    </div>
  );
};

function gitStatusBadgeColor(st: string): string {
  switch (st) {
    case 'M':
      return 'text-[#e2c08d]';
    case 'A':
      return 'text-[#81b88b]';
    case '?':
    case 'R':
      return 'text-[#73c991]';
    case 'D':
      return 'text-[#c74e39]';
    default:
      return 'text-[#acacac]';
  }
}

function splitFilePath(fullPath: string): { fileName: string; dirPath: string } {
  const norm = fullPath.replace(/\\/g, '/');
  const idx = norm.lastIndexOf('/');
  if (idx < 0) return { fileName: norm, dirPath: '' };
  return { fileName: norm.slice(idx + 1), dirPath: norm.slice(0, idx) };
}

const SourceControlPanel: React.FC<{
  cwd?: string;
  onOpenChecksTab: () => void;
  onOpenDiff?: (
    cwd: string,
    target: { path: string; staged: boolean; untracked: boolean; committed?: boolean },
    opts?: { preview?: boolean; splitRight?: boolean },
  ) => void;
}> = ({ cwd, onOpenChecksTab, onOpenDiff }) => {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [commitMsg, setCommitMsg] = useState('');
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [isGenerating, setIsGenerating] = useState(false);
  const [generateError, setGenerateError] = useState<string | null>(null);
  const [sourceControlAi, setSourceControlAi] = useState(() => loadSettings().sourceControlAi);
  const generateAbortRef = React.useRef<AbortController | null>(null);
  const generateReqIdRef = React.useRef(0);
  const [diffTarget, setDiffTarget] = useState<{ path: string; staged: boolean; untracked: boolean; committed?: boolean } | null>(null);
  const [filterOpen, setFilterOpen] = useState(false);
  const [fileFilter, setFileFilter] = useState('');
  const [scopeMode, setScopeMode] = useState<'all' | 'staged' | 'unstaged'>('all');
  const [scopeMenuOpen, setScopeMenuOpen] = useState(false);
  const [overflowOpen, setOverflowOpen] = useState(false);
  const [splitMenuOpen, setSplitMenuOpen] = useState(false);
  const [branchMenuOpen, setBranchMenuOpen] = useState(false);
  const [branchQuery, setBranchQuery] = useState('');
  const [branchCopied, setBranchCopied] = useState(false);
  const [viewMode, setViewMode] = useState<'list' | 'tree'>(() =>
    localStorage.getItem('tako_sc_view_mode_v1') === 'tree' ? 'tree' : 'list',
  );
  const [collapsedDirs, setCollapsedDirs] = useState<Record<string, boolean>>({});
  const [stagedCollapsed, setStagedCollapsed] = useState(false);
  const [changesCollapsed, setChangesCollapsed] = useState(false);
  const [committedCollapsed, setCommittedCollapsed] = useState(false);

  const scopeMenuRef = React.useRef<HTMLDivElement>(null);
  const overflowMenuRef = React.useRef<HTMLDivElement>(null);
  const splitMenuRef = React.useRef<HTMLDivElement>(null);
  const branchMenuRef = React.useRef<HTMLDivElement>(null);

  React.useEffect(() => {
    if (!scopeMenuOpen && !overflowOpen && !splitMenuOpen && !branchMenuOpen) return;
    const onMouseDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (scopeMenuOpen && scopeMenuRef.current && !scopeMenuRef.current.contains(target)) setScopeMenuOpen(false);
      if (overflowOpen && overflowMenuRef.current && !overflowMenuRef.current.contains(target)) setOverflowOpen(false);
      if (splitMenuOpen && splitMenuRef.current && !splitMenuRef.current.contains(target)) setSplitMenuOpen(false);
      if (branchMenuOpen && branchMenuRef.current && !branchMenuRef.current.contains(target)) setBranchMenuOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setScopeMenuOpen(false);
        setOverflowOpen(false);
        setSplitMenuOpen(false);
        setBranchMenuOpen(false);
      }
    };
    window.addEventListener('mousedown', onMouseDown);
    window.addEventListener('keydown', onKeyDown);
  return () => {
      window.removeEventListener('mousedown', onMouseDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [scopeMenuOpen, overflowOpen, splitMenuOpen, branchMenuOpen]);

  const statusQ = useQuery({
    queryKey: ['workspace-git-status', cwd],
    queryFn: () => api.workspaceGitStatus(cwd!),
    enabled: !!cwd,
    // Real-time kernel FS watcher pushes updates via WebSocket in ~150ms;
    // keep a lightweight 15s fallback poll and immediate window-focus refresh.
    refetchInterval: 15000,
    refetchOnWindowFocus: true,
  });

  const branchesQ = useQuery({
    queryKey: ['workspace-git-branches', cwd],
    queryFn: () => api.workspaceGitBranches(cwd!),
    enabled: !!cwd && branchMenuOpen,
    staleTime: 5000,
  });

  const toggleViewMode = () => {
    setViewMode((prev) => {
      const next = prev === 'list' ? 'tree' : 'list';
      try {
        localStorage.setItem('tako_sc_view_mode_v1', next);
      } catch {
        // ignore storage errors
      }
      return next;
    });
  };

  const st = statusQ.data;
  const qLower = fileFilter.trim().toLowerCase();

  const stagedList = useMemo(
    () => (st?.staged ?? []).filter((f) => !qLower || f.path.toLowerCase().includes(qLower)),
    [st?.staged, qLower],
  );
  const unstagedCombined = useMemo(
    () =>
      [
        ...(st?.unstaged ?? []).map((item) => ({ item, untracked: false })),
        ...(st?.untracked ?? []).map((item) => ({ item, untracked: true })),
      ]
        .filter(({ item }) => !qLower || item.path.toLowerCase().includes(qLower))
        .sort((a, b) => a.item.path.localeCompare(b.item.path)),
    [st?.unstaged, st?.untracked, qLower],
  );

  const committedList = useMemo(
    () => (st?.committed ?? []).filter((f) => !qLower || f.path.toLowerCase().includes(qLower)),
    [st?.committed, qLower],
  );

  const totalChanges = (st?.staged.length ?? 0) + (st?.unstaged.length ?? 0) + (st?.untracked.length ?? 0);
  const totalCommitted = st?.committed?.length ?? 0;
  const hasStaged = (st?.staged.length ?? 0) > 0;
  const hasUnstaged = (st?.unstaged.length ?? 0) + (st?.untracked.length ?? 0) > 0;

  const lineTotals = useMemo(() => {
    const items = [
      ...(scopeMode === 'all' || scopeMode === 'staged' ? stagedList : []),
      ...(scopeMode === 'all' || scopeMode === 'unstaged' ? unstagedCombined.map((x) => x.item) : []),
      ...(scopeMode === 'all' ? committedList : []),
    ];
    let added = 0;
    let removed = 0;
    const uniquePaths = new Set<string>();
    for (const item of items) {
      uniquePaths.add(item.path);
      added += item.additions ?? 0;
      removed += item.deletions ?? 0;
    }
    return { added, removed, files: uniquePaths.size };
  }, [scopeMode, stagedList, unstagedCombined, committedList]);

  const branchTotals = useMemo(() => {
    const items = [
      ...(st?.staged ?? []),
      ...(st?.unstaged ?? []),
      ...(st?.untracked ?? []),
      ...(st?.committed ?? []),
    ];
    let added = 0;
    let removed = 0;
    for (const item of items) {
      added += item.additions ?? 0;
      removed += item.deletions ?? 0;
    }
    return { added, removed };
  }, [st?.staged, st?.unstaged, st?.untracked, st?.committed]);

  const refreshAll = () => {
    qc.invalidateQueries({ queryKey: ['workspace-git-status', cwd] });
    qc.invalidateQueries({ queryKey: ['workspace-pr', cwd] });
    qc.invalidateQueries({ queryKey: ['worktrees'] });
  };

  const runAction = async (label: string, fn: () => Promise<unknown>, okMsg?: string) => {
    setBusyAction(label);
    setFeedback(null);
    try {
      const result = await fn();
      // Hydrate React Query cache directly when the git mutation already returned fresh status
      // (avoids a redundant second HTTP round-trip).
      const directStatus =
        result && typeof result === 'object'
          ? 'is_git' in result
            ? result
            : 'status' in result &&
                (result as { status?: unknown }).status &&
                typeof (result as { status?: unknown }).status === 'object' &&
                'is_git' in ((result as { status?: Record<string, unknown> }).status ?? {})
              ? (result as { status: unknown }).status
              : null
          : null;
      if (directStatus && cwd) {
        qc.setQueryData(['workspace-git-status', cwd], directStatus);
      } else {
        qc.invalidateQueries({ queryKey: ['workspace-git-status', cwd] });
      }
      if (label === 'commit' || label === 'push' || label === 'pull' || label === 'sync' || label === 'publish' || label === 'checkout' || label === 'checkout-new') {
        qc.invalidateQueries({ queryKey: ['workspace-pr', cwd] });
        qc.invalidateQueries({ queryKey: ['worktrees'] });
      }
      if (okMsg) setFeedback({ kind: 'ok', text: okMsg });
    } catch (err) {
      setFeedback({ kind: 'err', text: (err as Error).message });
    } finally {
      setBusyAction(null);
    }
  };

  const handleCommit = async (andPush = false, stageAllFirst = false) => {
    if (!cwd || !commitMsg.trim() || isGenerating) return;
    setGenerateError(null);
    await runAction(
      'commit',
      async () => {
        if (stageAllFirst) {
          await api.workspaceGitStage(cwd, undefined, true);
        }
        const commitRes = await api.workspaceGitCommit(cwd, commitMsg.trim());
        setCommitMsg('');
        if (andPush) {
          return await api.workspaceGitSync(cwd, 'push');
        }
        return commitRes;
      },
      andPush
        ? t('inspector.pushSuccess', 'Committed and pushed to remote.')
        : t('inspector.commitSuccess', 'Changes committed.'),
    );
  };

  const handleDiscard = async (item: GitFileChange, untracked: boolean, trigger: HTMLButtonElement) => {
    if (!cwd) return;
    const ok = await showConfirm({
      title: t('inspector.discardTitle', 'Discard changes?'),
      description: untracked
        ? t('inspector.discardUntrackedDesc', 'Delete untracked file "{{path}}"? This cannot be undone.', { path: item.path })
        : t('inspector.discardTrackedDesc', 'Discard unstaged changes in "{{path}}"?', { path: item.path }),
      confirmLabel: t('inspector.discardBtn', 'Discard'),
      danger: true,
    });
    if (!ok) {
      trigger.focus({ preventScroll: true });
      return;
    }
    await runAction('discard', () => api.workspaceGitDiscard(cwd, item.path, untracked));
  };

  const handleDiscardAllUnstaged = async () => {
    if (!cwd || unstagedCombined.length === 0) return;
    const ok = await showConfirm({
      title: t('inspector.discardAllTitle', 'Discard all changes?'),
      description: t(
        'inspector.discardAllDesc',
        'Discard all {{count}} unstaged and untracked changes? This cannot be undone.',
        { count: unstagedCombined.length },
      ),
      confirmLabel: t('inspector.discardBtn', 'Discard'),
      danger: true,
    });
    if (!ok) return;
    await runAction('discard-all', async () => {
      for (const { item, untracked } of unstagedCombined) {
        await api.workspaceGitDiscard(cwd, item.path, untracked);
      }
    });
  };

  React.useEffect(() => {
    const onSettingsUpdated = (e: Event) => {
      const detail = (e as CustomEvent<TakoSettings>).detail;
      if (detail?.sourceControlAi) {
        setSourceControlAi(detail.sourceControlAi);
      } else {
        setSourceControlAi(loadSettings().sourceControlAi);
      }
    };
    window.addEventListener('tako:settings-updated', onSettingsUpdated);
    return () => window.removeEventListener('tako:settings-updated', onSettingsUpdated);
  }, []);

  React.useEffect(() => {
    // Abort any in-flight commit message generation when switching workspace or unmounting.
    return () => {
      generateReqIdRef.current += 1;
      generateAbortRef.current?.abort();
      generateAbortRef.current = null;
      setIsGenerating(false);
      setGenerateError(null);
    };
  }, [cwd]);

  const handleGenerateCommitMessage = async () => {
    if (!cwd || isGenerating || busyAction || !hasStaged || commitMsg.trim().length > 0) return;
    const reqId = ++generateReqIdRef.current;
    const controller = new AbortController();
    generateAbortRef.current = controller;
    setIsGenerating(true);
    setGenerateError(null);
    setFeedback(null);

    try {
      const res = await api.workspaceGitGenerateCommitMessage(
        { cwd },
        controller.signal,
      );
      if (generateReqIdRef.current !== reqId || controller.signal.aborted) {
        return;
      }
      // Preserve typed edits if user somehow entered text; otherwise fill the generated message.
      setCommitMsg((current) => (current.trim().length > 0 ? current : res.message));
      setGenerateError(null);
    } catch (err) {
      if (
        generateReqIdRef.current !== reqId ||
        controller.signal.aborted ||
        (err instanceof DOMException && err.name === 'AbortError') ||
        (err instanceof Error && err.name === 'AbortError')
      ) {
        // Cancellation is intentional and must not surface as failure.
        return;
      }
      setGenerateError(err instanceof Error ? err.message : 'Failed to generate commit message.');
    } finally {
      if (generateReqIdRef.current === reqId) {
        generateAbortRef.current = null;
        setIsGenerating(false);
      }
    }
  };

  const handleCancelGenerate = () => {
    if (!isGenerating) return;
    generateReqIdRef.current += 1;
    generateAbortRef.current?.abort();
    generateAbortRef.current = null;
    setIsGenerating(false);
    setGenerateError(null);
  };

  const renderFileRow = (
    item: GitFileChange,
    opts: { staged: boolean; untracked: boolean; committed?: boolean; hideDir?: boolean; indentPx?: number },
  ) => {
    const { fileName, dirPath } = splitFilePath(item.path);
    const statusChar = opts.untracked ? 'U' : item.status;
    const adds = item.additions ?? 0;
    const dels = item.deletions ?? 0;

    return (
      <div
        key={`${opts.committed ? 'c' : opts.staged ? 's' : opts.untracked ? 'u' : 'm'}-${item.path}`}
        onClick={(e) => {
          const target = {
            path: item.path,
            staged: opts.staged,
            untracked: opts.untracked,
            committed: opts.committed,
          };
          if (onOpenDiff && cwd) {
            onOpenDiff(cwd, target, {
              preview: true,
              splitRight: e.ctrlKey || e.metaKey,
            });
          } else {
            setDiffTarget(target);
          }
        }}
        style={opts.indentPx !== undefined ? { paddingLeft: opts.indentPx } : undefined}
        className={`group relative flex cursor-pointer items-center gap-1.5 ${opts.indentPx !== undefined ? '' : 'pl-3.5'} pr-3 py-1 transition-colors hover:bg-white/[0.06]`}
      >
        <FileTypeGlyph filePath={item.path} className={`size-3.5 shrink-0 ${gitStatusBadgeColor(item.status)}`} />
        <div className="min-w-0 flex-1 text-xs">
          <span className="min-w-0 block truncate">
            <span className="font-normal text-[#f0f0f0]">{fileName}</span>
            {!opts.hideDir && dirPath && (
              <span className="ml-1.5 text-[11px] font-normal text-[#acacac]">{dirPath}</span>
            )}
          </span>
        </div>

        {/* +add -del diff stats + status letter */}
        <span className="shrink-0 tabular-nums font-mono text-[10px]">
          {adds > 0 && <span className="text-[#81b88b]">+{adds}</span>}
          {adds > 0 && dels > 0 && <span> </span>}
          {dels > 0 && <span className="text-[#c74e39]">-{dels}</span>}
        </span>
        <span className={`w-4 shrink-0 text-center text-[10px] font-bold ${gitStatusBadgeColor(item.status)}`}>
          {statusChar}
        </span>

        {/* Hover action overlay — zero layout shift (read-only for committed rows) */}
        {!opts.committed && (
          <div className="absolute right-0 top-0 bottom-0 flex shrink-0 items-center gap-1 bg-[#222222] pr-3 pl-2 opacity-0 pointer-events-none transition-opacity group-hover:opacity-100 group-hover:pointer-events-auto focus-within:opacity-100 focus-within:pointer-events-auto">
            {opts.staged ? (
              <TakoTooltip content={t('inspector.unstage', 'Unstage')} side="top">
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    if (cwd) runAction('unstage', () => api.workspaceGitUnstage(cwd, [item.path]));
                  }}
                  className="p-0.5 rounded hover:bg-white/[0.12] text-[#acacac] hover:text-white cursor-pointer"
                >
                  <Minus className="size-3.5" />
                </button>
              </TakoTooltip>
            ) : (
              <>
                <TakoTooltip
                  content={opts.untracked ? t('inspector.deleteUntracked', 'Delete untracked file') : t('inspector.discardBtn', 'Discard changes')}
                  side="top"
                >
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      void handleDiscard(item, opts.untracked, e.currentTarget);
                    }}
                    className="p-0.5 rounded hover:bg-white/[0.12] text-[#acacac] hover:text-rose-400 cursor-pointer"
                  >
                    {opts.untracked ? <Trash2 className="size-3.5" /> : <Undo2 className="size-3.5" />}
                  </button>
                </TakoTooltip>
                <TakoTooltip content={t('inspector.stage', 'Stage')} side="top">
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      if (cwd) runAction('stage', () => api.workspaceGitStage(cwd, [item.path]));
                    }}
                    className="p-0.5 rounded hover:bg-white/[0.12] text-[#acacac] hover:text-white cursor-pointer"
                  >
                    <Plus className="size-3.5" />
                  </button>
                </TakoTooltip>
              </>
            )}
          </div>
        )}
      </div>
    );
  };

  const renderSectionItems = (
    rows: { item: GitFileChange; untracked: boolean }[],
    sectionKey: 'staged' | 'changes' | 'committed',
  ) => {
    const isStaged = sectionKey === 'staged';
    const isCommitted = sectionKey === 'committed';
    if (viewMode === 'list') {
      return rows.map(({ item, untracked }) =>
        renderFileRow(item, { staged: isStaged, untracked, committed: isCommitted }),
      );
    }
    const groups = new Map<string, { item: GitFileChange; untracked: boolean }[]>();
    for (const row of rows) {
      const { dirPath } = splitFilePath(row.item.path);
      const key = dirPath || '.';
      const arr = groups.get(key) ?? [];
      arr.push(row);
      groups.set(key, arr);
    }
    const sortedDirs = Array.from(groups.keys()).sort((a, b) => (a === '.' ? -1 : b === '.' ? 1 : a.localeCompare(b)));
    return sortedDirs.map((dir) => {
      const items = groups.get(dir)!;
      if (dir === '.') {
        return items.map(({ item, untracked }) =>
          renderFileRow(item, { staged: isStaged, untracked, committed: isCommitted, hideDir: true, indentPx: 20 }),
        );
      }
      const dirKey = `${sectionKey}:${dir}`;
      const isDirCollapsed = !!collapsedDirs[dirKey];
      return (
        <div key={dirKey}>
          <button
            type="button"
            onClick={() => setCollapsedDirs((prev) => ({ ...prev, [dirKey]: !prev[dirKey] }))}
            className="w-full flex items-center gap-1.5 pl-4 pr-3 py-1 text-left text-xs text-[#acacac] hover:text-[#f0f0f0] hover:bg-white/[0.05] cursor-pointer"
          >
            <ChevronDown className={`size-3 shrink-0 transition-transform ${isDirCollapsed ? '-rotate-90' : ''}`} />
            {isDirCollapsed ? (
              <Folder className="size-3.5 shrink-0 text-[#acacac]" />
            ) : (
              <FolderOpen className="size-3.5 shrink-0 text-[#acacac]" />
            )}
            <span className="truncate font-normal">{dir}</span>
          </button>
          {!isDirCollapsed &&
            items.map(({ item, untracked }) =>
              renderFileRow(item, { staged: isStaged, untracked, committed: isCommitted, hideDir: true, indentPx: 32 }),
            )}
        </div>
      );
    });
  };

  // Exact Git commit eligibility & primary action state machine
  const hasMessage = commitMsg.trim().length > 0;
  const isCommitFieldDisabled = !!busyAction || !hasStaged || isGenerating;
  const isGenerateDisabled = isGenerating || !!busyAction || !hasStaged || hasMessage;
  const generateTooltip = isGenerating
    ? t('inspector.generatingCommitMsgStop', 'Generating commit message. Click to stop.')
    : busyAction === 'commit'
      ? t('inspector.committing', 'Commit in progress…')
      : !hasStaged
        ? t('inspector.stageToGenerateHint', 'Stage at least one file to generate a message.')
        : hasMessage
          ? t('inspector.clearToRegenerateHint', 'Clear the message to regenerate.')
          : t('inspector.generateCommitMsg', 'Generate commit message with AI');

  const hasUpstream = Boolean(st?.upstream);
  const ahead = st?.ahead ?? 0;
  const behind = st?.behind ?? 0;

  type PrimaryActionDef = {
    kind: 'commit' | 'stage' | 'publish' | 'sync' | 'pull' | 'push';
    label: string;
    tooltip: string;
    disabled: boolean;
    onClick: () => void;
  };

  const primaryAction: PrimaryActionDef = (() => {
    if (busyAction === 'commit') {
      return {
        kind: 'commit',
        label: t('inspector.committing', 'Committing...'),
        tooltip: t('inspector.committing', 'Commit in progress…'),
        disabled: true,
        onClick: () => {},
      };
    }
    if (hasStaged && hasMessage) {
      return {
        kind: 'commit',
        label: t('inspector.commitBtn', 'Commit'),
        tooltip: t('inspector.commitStagedTooltip', 'Commit staged changes (Ctrl+Enter)'),
        disabled: !!busyAction || isGenerating,
        onClick: () => void handleCommit(false, false),
      };
    }
    if (hasStaged && !hasMessage) {
      return {
        kind: 'commit',
        label: t('inspector.commitBtn', 'Commit'),
        tooltip: isGenerating
          ? t('inspector.generatingCommitMsg', 'Generating commit message…')
          : t('inspector.enterCommitMsgTooltip', 'Enter a commit message to commit'),
        disabled: true,
        onClick: () => {},
      };
    }
    if (!hasStaged && hasUnstaged) {
      return {
        kind: 'stage',
        label: t('inspector.stageAll', 'Stage All'),
        tooltip: t('inspector.stageAllTooltip', 'Stage all changes'),
        disabled: !!busyAction || isGenerating,
        onClick: () => cwd && void runAction('stage-all', () => api.workspaceGitStage(cwd, undefined, true)),
      };
    }
    if (!hasUpstream && st?.branch) {
      return {
        kind: 'publish',
        label: t('inspector.publishBranch', 'Publish Branch'),
        tooltip: t('inspector.publishBranchTooltip', 'Publish branch to origin'),
        disabled: !!busyAction || isGenerating,
        onClick: () =>
          cwd &&
          void runAction(
            'publish',
            () => api.workspaceGitSync(cwd, 'publish'),
            t('inspector.publishSuccess', 'Branch published to origin.'),
          ),
      };
    }
    if (ahead > 0 && behind > 0) {
      return {
        kind: 'sync',
        label: t('inspector.syncChanges', 'Sync Changes (↓{{behind}} ↑{{ahead}})', { behind, ahead }),
        tooltip: t('inspector.syncChangesTooltip', 'Pull {{behind}} and push {{ahead}} commits', { behind, ahead }),
        disabled: !!busyAction || isGenerating,
        onClick: () =>
          cwd &&
          void runAction(
            'sync',
            () => api.workspaceGitSync(cwd, 'sync'),
            t('inspector.syncSuccess', 'Synced with remote.'),
          ),
      };
    }
    if (behind > 0) {
      return {
        kind: 'pull',
        label: `${t('inspector.gitPull', 'Pull')} (${behind})`,
        tooltip: t('inspector.pullCountTooltip', 'Pull {{count}} incoming commits', { count: behind }),
        disabled: !!busyAction || isGenerating,
        onClick: () =>
          cwd &&
          void runAction(
            'pull',
            () => api.workspaceGitSync(cwd, 'pull'),
            t('inspector.pullSuccess', 'Pulled latest changes.'),
          ),
      };
    }
    if (ahead > 0) {
      return {
        kind: 'push',
        label: `${t('inspector.gitPush', 'Push')} (${ahead})`,
        tooltip: t('inspector.pushCountTooltip', 'Push {{count}} outgoing commits', { count: ahead }),
        disabled: !!busyAction || isGenerating,
        onClick: () =>
          cwd &&
          void runAction(
            'push',
            () => api.workspaceGitSync(cwd, 'push'),
            t('inspector.pushSuccess', 'Pushed to remote.'),
          ),
      };
    }
    return {
      kind: 'commit',
      label: t('inspector.commitBtn', 'Commit'),
      tooltip: t('inspector.nothingToCommitTooltip', 'Nothing to commit, up to date'),
      disabled: true,
      onClick: () => {},
    };
  })();

  const filteredBranches = useMemo(() => {
    const q = branchQuery.trim().toLowerCase();
    const list = branchesQ.data?.branches ?? [];
    if (!q) return list;
    return list.filter((b) => b.name.toLowerCase().includes(q));
  }, [branchesQ.data?.branches, branchQuery]);

  const canCreateBranchFromQuery = useMemo(() => {
    const q = branchQuery.trim();
    if (!q || /\s/.test(q) || q.startsWith('-')) return false;
    const list = branchesQ.data?.branches ?? [];
    return !list.some((b) => b.name === q);
  }, [branchesQ.data?.branches, branchQuery]);

  return (
    <div className="flex flex-col h-full bg-[#171717] select-none">
      {/* Compact Top Header: Branch Picker + Create PR + Quiet Diffstat Line */}
      {st?.is_git && (
        <div className="flex flex-col border-b border-white/[0.07] px-3 py-1 shrink-0">
          <div className="flex min-w-0 flex-col text-[11px] text-[#acacac]">
            <div className="flex min-h-7 min-w-0 items-center gap-2">
              <div ref={branchMenuRef} className="relative flex min-w-0 flex-1 items-center">
                <button
                  type="button"
                  onClick={() => {
                    setBranchQuery('');
                    setBranchMenuOpen((v) => !v);
                  }}
                  className="flex min-w-0 items-center gap-1 rounded-sm font-mono text-[10.5px] font-medium text-[#f0f0f0] hover:bg-white/[0.07] px-1 -ml-1 py-0.5 cursor-pointer"
                >
                  <GitBranchIcon className="size-3 shrink-0" />
                  <span className="truncate">{st.branch || 'HEAD'}</span>
                  <ChevronDown className="size-3 shrink-0" />
                </button>
                {branchMenuOpen && cwd && (
                  <div className="absolute left-0 top-6 z-40 w-64 rounded-[10px] p-1.5 tako-menu text-xs text-[#e5e5e5]">
                    <div className="flex items-center gap-1.5 rounded-md border border-white/[0.1] bg-[#171717] px-2 h-7 mb-1">
                      <Search className="size-3 text-[#737373] shrink-0" />
                      <input
                        autoFocus
                        value={branchQuery}
                        onChange={(e) => setBranchQuery(e.target.value)}
                        placeholder={t('inspector.searchBranches', 'Search branches')}
                        className="min-w-0 flex-1 bg-transparent text-xs text-[#f0f0f0] placeholder:text-[#737373] outline-none"
                      />
                      {branchQuery && (
                        <button
                          type="button"
                          onClick={() => setBranchQuery('')}
                          className="text-[#737373] hover:text-[#f0f0f0] cursor-pointer"
                        >
                          <X className="size-3" />
                        </button>
                      )}
                    </div>
                    <div className="max-h-52 overflow-y-auto space-y-0.5">
                      {branchesQ.isLoading && (
                        <div className="px-2 py-2 text-[11px] text-[#737373] text-center">Loading…</div>
                      )}
                      {filteredBranches.map((b) => (
                        <div
                          key={b.name}
                          className="flex items-center gap-1 rounded-md px-2 py-1 hover:bg-white/[0.08]"
                        >
                          <button
                            type="button"
                            disabled={b.current || !!busyAction}
                            onClick={() => {
                              setBranchMenuOpen(false);
                              void runAction(
                                'checkout',
                                () => api.workspaceGitCheckout(cwd, b.name, false),
                                `Switched to branch ${b.name}.`,
                              );
                            }}
                            className="flex-1 min-w-0 flex items-center gap-1.5 text-left font-mono text-[11px] cursor-pointer disabled:cursor-default"
                          >
                            <Check className={`size-3 shrink-0 ${b.current ? 'text-[#f0f0f0]' : 'opacity-0'}`} />
                            <span className={`truncate ${b.current ? 'text-[#f0f0f0] font-medium' : 'text-[#d4d4d4]'}`}>
                              {b.name}
                            </span>
                          </button>
                          {b.current && (
                            <TakoTooltip content={branchCopied ? 'Copied' : 'Copy branch name'} side="top">
                              <button
                                type="button"
                                onClick={() => {
                                  navigator.clipboard.writeText(b.name).catch(() => {});
                                  setBranchCopied(true);
                                  setTimeout(() => setBranchCopied(false), 1200);
                                }}
                                className="p-0.5 rounded text-[#acacac] hover:text-[#f0f0f0] cursor-pointer"
                              >
                                {branchCopied ? <Check className="size-3 text-[#81b88b]" /> : <Copy className="size-3" />}
                              </button>
                            </TakoTooltip>
                          )}
                        </div>
                      ))}
                      {canCreateBranchFromQuery && (
                        <button
                          type="button"
                          disabled={!!busyAction}
                          onClick={() => {
                            const name = branchQuery.trim();
                            setBranchMenuOpen(false);
                            void runAction(
                              'checkout-new',
                              () => api.workspaceGitCheckout(cwd, name, true),
                              `Created and switched to ${name}.`,
                            );
                          }}
                          className="w-full flex items-center gap-1.5 rounded-md px-2 py-1.5 text-left text-xs text-[#f0f0f0] hover:bg-white/[0.08] cursor-pointer border-t border-white/[0.07] mt-1 pt-1.5"
                        >
                          <Plus className="size-3.5 text-[#81b88b] shrink-0" />
                          <span className="truncate">
                            Create branch <span className="font-mono">{branchQuery.trim()}</span>
                          </span>
                        </button>
                      )}
                    </div>
                  </div>
                )}
              </div>

              <TakoTooltip content={t('inspector.createPrTooltip', 'Create pull request on remote')} side="bottom">
                <button
                  type="button"
                  disabled={!cwd || !st?.is_git || !!busyAction}
                  onClick={() => {
                    const br = (st?.branch || '').trim();
                    if (br === 'main' || br === 'master') {
                      setFeedback({
                        kind: 'err',
                        text: t(
                          'inspector.createPrFeatureBranchErr',
                          'Create PR failed: choose a feature branch before creating a pull request.',
                        ),
                      });
                      return;
                    }
                    const prUrl = buildCreatePrUrl(st?.remote_url, br);
                    if (prUrl) {
                      window.open(prUrl, '_blank', 'noopener,noreferrer');
                    } else {
                      setFeedback({
                        kind: 'err',
                        text: t('inspector.noRemoteForPr', 'No remote origin URL configured for this repository.'),
                      });
                    }
                  }}
                  className="inline-flex h-6 shrink-0 items-center rounded-md bg-[#e5e5e5] hover:bg-white disabled:opacity-40 px-2 text-[11px] font-medium text-[#0a0a0a] transition-colors cursor-pointer"
                >
                  <span>{t('inspector.createPr', 'Create PR')}</span>
                </button>
              </TakoTooltip>
            </div>

            {(st.ahead > 0 || st.behind > 0 || branchTotals.added > 0 || branchTotals.removed > 0) && (
              <div className="flex h-5 min-w-0 items-center gap-1.5">
                {st.ahead > 0 && (
                  <span className="shrink-0 tabular-nums text-[#acacac]">↑{st.ahead}</span>
                )}
                {st.behind > 0 && (
                  <span className="shrink-0 tabular-nums text-[#acacac]">↓{st.behind}</span>
                )}
                <span className="min-w-0 flex-1" aria-hidden="true" />
                {(branchTotals.added > 0 || branchTotals.removed > 0) && (
                  <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap text-[11px] tabular-nums">
                    {branchTotals.added > 0 && (
                      <span className="text-[#81b88b]">+{branchTotals.added.toLocaleString()}</span>
                    )}
                    {branchTotals.removed > 0 && (
                      <span className="text-[#c74e39]">-{branchTotals.removed.toLocaleString()}</span>
                    )}
                  </span>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Scrollable Body: Empty State + Commit Surface + Sticky Scope/Tools Header + Collapsible Change Sections */}
      <div className="flex-1 min-h-0 overflow-y-auto pt-1 pb-3">
        {(() => {
          const normalizedFilter = fileFilter.trim();
          const hasVisibleChanges =
            stagedList.length > 0 ||
            unstagedCombined.length > 0 ||
            (scopeMode === 'all' && committedList.length > 0);
          const showGenericEmptyState =
            Boolean(cwd && st?.is_git) &&
            scopeMode === 'all' &&
            totalChanges === 0 &&
            totalCommitted === 0 &&
            ahead === 0;
          const showComposer = !showGenericEmptyState;
          const scopeLabel =
            scopeMode === 'all'
              ? t('inspector.allChanges', 'All changes')
              : scopeMode === 'staged'
                ? t('inspector.stagedChanges', 'Staged')
                : t('inspector.changes', 'Changes');
          const scopeCountTitle =
            lineTotals.files > 0 && (lineTotals.added > 0 || lineTotals.removed > 0)
              ? `${lineTotals.files === 1 ? t('inspector.filesCountOne', '1 file') : t('inspector.filesCount', '{{count}} files', { count: lineTotals.files })} · +${lineTotals.added.toLocaleString()} -${lineTotals.removed.toLocaleString()}`
              : lineTotals.files === 1
                ? t('inspector.filesCountOne', '1 file')
                : t('inspector.filesCount', '{{count}} files', { count: lineTotals.files });

          return (
            <>
              {showGenericEmptyState && !normalizedFilter && (
                <div className="px-4 py-6">
                  <div className="text-sm font-medium text-[#f0f0f0]">
                    {t('inspector.noChangesOnBranch', 'No changes on this branch')}
                  </div>
                  <div className="mt-1 text-xs text-[#acacac] leading-relaxed">
                    {t(
                      'inspector.noChangesOnBranchDesc',
                      'This workspace is clean and this branch has no changes ahead of {{base}}',
                      { base: st?.upstream || 'base' },
                    )}
                  </div>
                </div>
              )}

              {/* Commit Composer + Smart Split Button */}
              {cwd && st?.is_git && (
                <div className="px-3 pb-2">
                  {showComposer && (
                    <div className="relative">
                      <textarea
                        rows={Math.min(12, Math.max(2, commitMsg.split('\n').length))}
                        value={commitMsg}
                        disabled={isCommitFieldDisabled}
                        aria-describedby={generateError ? 'commit-area-generate-error' : undefined}
                        onChange={(e) => {
                          setCommitMsg(e.target.value);
                          if (generateError) setGenerateError(null);
                        }}
                        onKeyDown={(e) => {
                          if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && hasStaged && hasMessage && !busyAction && !isGenerating) {
                            e.preventDefault();
                            void handleCommit(false, false);
                          }
                        }}
                        placeholder={t('inspector.commitPlaceholder', 'Message')}
                        className="mt-0.5 min-h-14 w-full resize-none rounded-md bg-[#1f1f1f]/60 border border-white/[0.12] px-2 py-1.5 pr-8 text-xs text-[#f0f0f0] placeholder:text-[#acacac]/75 focus:outline-none focus:border-white/25 disabled:cursor-not-allowed disabled:border-white/[0.12] disabled:bg-[#1f1f1f]/60"
                      />
                      {sourceControlAi.enabled && (
                        <TakoTooltip content={generateTooltip} side="top">
                          {isGenerating ? (
                            <button
                              type="button"
                              aria-label={t('inspector.stopGeneratingCommitMsg', 'Stop generating commit message')}
                              onClick={handleCancelGenerate}
                              className="group absolute right-1.5 top-2 inline-flex size-5 items-center justify-center rounded text-[#acacac] transition-colors hover:bg-rose-500/15 hover:text-[#f14c4c] cursor-pointer"
                            >
                              <RefreshCw className="size-3.5 animate-spin group-hover:hidden group-focus-visible:hidden" />
                              <Square className="hidden size-3.5 fill-current group-hover:block group-focus-visible:block" />
                            </button>
                          ) : (
                            <button
                              type="button"
                              aria-label={t('inspector.generateCommitMsg', 'Generate commit message with AI')}
                              aria-disabled={isGenerateDisabled}
                              onClick={(e) => {
                                if (isGenerateDisabled) {
                                  e.preventDefault();
                                  return;
                                }
                                void handleGenerateCommitMessage();
                              }}
                              className={`absolute right-1.5 top-2 inline-flex size-5 items-center justify-center rounded transition-colors ${
                                isGenerateDisabled
                                  ? 'text-[#acacac] opacity-40 cursor-not-allowed'
                                  : 'text-[#acacac] hover:text-[#f0f0f0] hover:bg-white/[0.08] cursor-pointer'
                              }`}
                            >
                              <Sparkles className="size-3.5" />
                            </button>
                          )}
                        </TakoTooltip>
                      )}
                    </div>
                  )}

                  <div ref={splitMenuRef} className={`relative ${showComposer ? 'mt-1' : ''} flex items-center`}>
              <TakoTooltip content={primaryAction.tooltip} side="top">
                <span className="flex min-w-0 flex-1">
                  <button
                    type="button"
                    disabled={primaryAction.disabled}
                    onClick={primaryAction.onClick}
                    className={`flex-1 h-6 flex items-center justify-center gap-1.5 rounded-l-md border border-white/[0.12] text-[11px] font-medium transition-colors ${
                      primaryAction.kind === 'commit' && !primaryAction.disabled
                        ? 'bg-[#f0f0f0] hover:bg-white text-[#0a0a0a] font-semibold cursor-pointer'
                        : primaryAction.disabled
                          ? 'bg-[#1f1f1f]/60 text-[#e5e5e5] opacity-50 cursor-not-allowed'
                          : 'bg-[#1f1f1f] hover:bg-white/[0.08] text-[#f0f0f0] cursor-pointer'
                    }`}
                  >
                    {primaryAction.kind === 'stage' && <Plus className="size-3.5" />}
                    {primaryAction.kind === 'commit' && <Check className="size-3.5" />}
                    {primaryAction.kind === 'publish' && <CloudUpload className="size-3.5" />}
                    {primaryAction.kind === 'sync' && <ArrowDownUp className="size-3.5" />}
                    {primaryAction.kind === 'push' && <ArrowUp className="size-3.5" />}
                    <span className="truncate">{primaryAction.label}</span>
                  </button>
                </span>
              </TakoTooltip>
              <button
                type="button"
                disabled={!!busyAction || isGenerating}
                onClick={() => setSplitMenuOpen((v) => !v)}
                className={`h-6 px-1.5 rounded-r-md bg-[#1f1f1f] hover:bg-white/[0.08] border border-l-0 border-white/[0.12] text-[#acacac] hover:text-[#f0f0f0] cursor-pointer ${
                  primaryAction.disabled ? 'opacity-50' : ''
                }`}
              >
                <ChevronDown className="size-3.5" />
              </button>

              {splitMenuOpen && (() => {
                type MenuItemDef = {
                  id: string;
                  label: string;
                  badge?: string;
                  onClick: () => void;
                };
                const primaryRows: MenuItemDef[] = [];
                if (hasStaged && hasMessage) {
                  if (primaryAction.kind !== 'commit') {
                    primaryRows.push({
                      id: 'commit',
                      label: t('inspector.commitBtn', 'Commit'),
                      onClick: () => void handleCommit(false, false),
                    });
                  }
                  if (hasUpstream) {
                    primaryRows.push({
                      id: 'commit_push',
                      label: t('inspector.commitAndPush', 'Commit & Push'),
                      onClick: () => void handleCommit(true, false),
                    });
                    primaryRows.push({
                      id: 'commit_sync',
                      label: t('inspector.commitAndSync', 'Commit & Sync'),
                      onClick: () =>
                        void runAction(
                          'commit',
                          async () => {
                            await api.workspaceGitCommit(cwd, commitMsg.trim());
                            setCommitMsg('');
                            await api.workspaceGitSync(cwd, 'sync');
                          },
                          t('inspector.syncSuccess', 'Committed and synced with remote.'),
                        ),
                    });
                  }
                }
                if (ahead > 0 && primaryAction.kind !== 'push') {
                  primaryRows.push({
                    id: 'push',
                    label: t('inspector.gitPush', 'Push'),
                    badge: `↑${ahead}`,
                    onClick: () =>
                      void runAction('push', () => api.workspaceGitSync(cwd, 'push'), t('inspector.pushSuccess', 'Pushed to remote.')),
                  });
                }
                if (behind > 0 && primaryAction.kind !== 'pull') {
                  primaryRows.push({
                    id: 'pull',
                    label: t('inspector.gitPull', 'Pull'),
                    badge: `↓${behind}`,
                    onClick: () =>
                      void runAction('pull', () => api.workspaceGitSync(cwd, 'pull'), t('inspector.pullSuccess', 'Pulled latest changes.')),
                  });
                }
                if (ahead > 0 && behind > 0 && primaryAction.kind !== 'sync') {
                  primaryRows.push({
                    id: 'sync',
                    label: t('inspector.syncChangesShort', 'Sync'),
                    badge: `↓${behind} ↑${ahead}`,
                    onClick: () =>
                      void runAction('sync', () => api.workspaceGitSync(cwd, 'sync'), t('inspector.syncSuccess', 'Synced with remote.')),
                  });
                }
                if (!hasUpstream && st?.branch && primaryAction.kind !== 'publish') {
                  primaryRows.push({
                    id: 'publish',
                    label: t('inspector.publishBranch', 'Publish Branch'),
                    onClick: () =>
                      void runAction(
                        'publish',
                        () => api.workspaceGitSync(cwd, 'publish'),
                        t('inspector.publishSuccess', 'Branch published to origin.'),
                      ),
                  });
                }
                if (st?.remote_url) {
                  primaryRows.push({
                    id: 'create_pr',
                    label: t('inspector.createPr', 'Create PR'),
                    onClick: () => {
                      const br = (st?.branch || '').trim();
                      if (br === 'main' || br === 'master') {
                        setFeedback({
                          kind: 'err',
                          text: t(
                            'inspector.createPrFeatureBranchErr',
                            'Create PR failed: choose a feature branch before creating a pull request.',
                          ),
                        });
                        return;
                      }
                      const prUrl = buildCreatePrUrl(st?.remote_url, br);
                      if (prUrl) window.open(prUrl, '_blank', 'noopener,noreferrer');
                    },
                  });
                }

                const trailingRows: MenuItemDef[] = [
                  {
                    id: 'force_push',
                    label: t('inspector.forcePush', 'Force Push'),
                    onClick: async () => {
                      const ok = await showConfirm({
                        title: t('inspector.forcePushTitle', 'Force push with lease?'),
                        description: t(
                          'inspector.forcePushDesc',
                          'Force push branch "{{branch}}" with --force-with-lease to update remote?',
                          { branch: st?.branch || 'HEAD' },
                        ),
                        confirmLabel: t('inspector.forcePush', 'Force Push'),
                        danger: true,
                      });
                      if (!ok) return;
                      void runAction(
                        'push',
                        () => api.workspaceGitSync(cwd, 'force_push'),
                        t('inspector.pushSuccess', 'Force pushed to remote.'),
                      );
                    },
                  },
                  {
                    id: 'fetch',
                    label: t('inspector.gitFetch', 'Fetch'),
                    onClick: () =>
                      void runAction('fetch', () => api.workspaceGitSync(cwd, 'fetch'), 'Fetched remote.'),
                  },
                ];

                return (
                  <div className="absolute right-0 top-7 z-40 w-52 rounded-[10px] p-[5px] tako-menu text-xs text-[#e5e5e5] space-y-0.5">
                    {primaryRows.map((row) => (
                      <button
                        key={row.id}
                        type="button"
                        onClick={() => {
                          setSplitMenuOpen(false);
                          row.onClick();
                        }}
                        className="w-full flex items-center justify-between px-2 py-1.5 rounded-md hover:bg-white/[0.08] text-left cursor-pointer"
                      >
                        <span className="truncate">{row.label}</span>
                        {row.badge && <span className="font-mono text-[10.5px] text-[#f0f0f0]">{row.badge}</span>}
                      </button>
                    ))}
                    {primaryRows.length > 0 && <div className="-mx-[5px] my-1 h-px bg-white/10" />}
                    {trailingRows.map((row) => (
                      <button
                        key={row.id}
                        type="button"
                        onClick={() => {
                          setSplitMenuOpen(false);
                          row.onClick();
                        }}
                        className="w-full flex items-center justify-between px-2 py-1.5 rounded-md hover:bg-white/[0.08] text-left cursor-pointer"
                      >
                        <span className="truncate">{row.label}</span>
                      </button>
                    ))}
                  </div>
                );
              })()}
            </div>

            {feedback && (
              <p
                role={feedback.kind === 'err' ? 'alert' : 'status'}
                aria-live="polite"
                className={`mt-1 text-[11px] leading-4 break-words [overflow-wrap:anywhere] ${
                  feedback.kind === 'ok' ? 'text-[#acacac]' : 'text-[#f14c4c]'
                }`}
              >
                {feedback.text}
              </p>
            )}
            {generateError && (
              <p
                id="commit-area-generate-error"
                role="alert"
                aria-live="polite"
                className="mt-1 text-[11px] leading-4 text-[#f14c4c] break-words [overflow-wrap:anywhere]"
              >
                {generateError}
              </p>
            )}
          </div>
        )}

        {/* Sticky File-List Header: Change Scope + File Count + Search Filter + Overflow Menu */}
        {cwd && st?.is_git && (
          <div className="sticky -top-1 z-10 bg-[#171717] border-t border-white/[0.07]">
            <div className="flex h-[34px] shrink-0 items-center px-3">
              {filterOpen ? (
                <div className="flex min-w-0 flex-1 items-center gap-1.5">
                  <div className="flex min-w-0 w-full flex-1 items-center gap-1.5">
                    <Search className="size-3.5 shrink-0 text-[#acacac]" />
                    <input
                      autoFocus
                      value={fileFilter}
                      onChange={(e) => setFileFilter(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Escape') {
                          e.preventDefault();
                          setFilterOpen(false);
                        }
                      }}
                      placeholder={t('inspector.filterFilesPlaceholder', 'Filter files…')}
                      className="min-w-0 w-full flex-1 bg-transparent text-xs text-[#f0f0f0] placeholder:text-[#acacac] outline-none"
                    />
                  </div>
                  <button
                    type="button"
                    aria-label={t('inspector.clearFilter', 'Clear and close filter')}
                    onClick={() => {
                      setFileFilter('');
                      setFilterOpen(false);
                    }}
                    className="inline-flex size-6 shrink-0 items-center justify-center rounded-md text-[#acacac] hover:text-[#f0f0f0] hover:bg-white/[0.08] cursor-pointer"
                  >
                    <X className="size-3.5" />
                  </button>
                </div>
              ) : (
                <div className="flex min-w-0 flex-1 items-center gap-0.5">
                  <div ref={scopeMenuRef} className="relative flex min-w-0 shrink items-center">
                    <TakoTooltip content={`${scopeLabel} · ${scopeCountTitle}`} side="bottom">
                      <button
                        type="button"
                        onClick={() => setScopeMenuOpen((v) => !v)}
                        className="-ml-0.5 inline-flex h-6 min-w-0 shrink items-center gap-0.5 rounded-md px-0.5 text-xs font-medium text-[#f0f0f0] outline-none transition-colors hover:bg-white/[0.08] cursor-pointer"
                      >
                        <span className="min-w-0 truncate">{scopeLabel}</span>
                        <ChevronDown className="size-3 shrink-0 text-[#acacac]" />
                      </button>
                    </TakoTooltip>
                    {scopeMenuOpen && (
                      <div className="absolute left-0 top-7 z-40 w-48 rounded-[10px] p-[5px] tako-menu text-xs text-[#e5e5e5] space-y-0.5">
                        {(
                          [
                            {
                              id: 'all',
                              label: t('inspector.allChanges', 'All changes'),
                              detail:
                                ahead > 0
                                  ? `${totalChanges + totalCommitted === 1 ? t('inspector.filesCountOne', '1 file') : t('inspector.filesCount', '{{count}} files', { count: totalChanges + totalCommitted })} · ${ahead === 1 ? t('inspector.commitsCountOne', '1 commit') : t('inspector.commitsCount', '{{count}} commits', { count: ahead })}`
                                  : totalChanges + totalCommitted === 1
                                    ? t('inspector.filesCountOne', '1 file')
                                    : t('inspector.filesCount', '{{count}} files', { count: totalChanges + totalCommitted }),
                            },
                            {
                              id: 'staged',
                              label: t('inspector.stagedChanges', 'Staged'),
                              detail:
                                stagedList.length === 1
                                  ? t('inspector.filesCountOne', '1 file')
                                  : t('inspector.filesCount', '{{count}} files', { count: stagedList.length }),
                            },
                            {
                              id: 'unstaged',
                              label: t('inspector.changes', 'Changes'),
                              detail:
                                unstagedCombined.length === 1
                                  ? t('inspector.filesCountOne', '1 file')
                                  : t('inspector.filesCount', '{{count}} files', { count: unstagedCombined.length }),
                            },
                          ] as const
                        ).map((opt) => (
                          <button
                            key={opt.id}
                            type="button"
                            onClick={() => {
                              setScopeMode(opt.id);
                              setScopeMenuOpen(false);
                            }}
                            className="w-full flex items-start justify-between gap-2 px-2 py-1.5 rounded-md hover:bg-white/[0.08] text-left cursor-pointer"
                          >
                            <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                              <span className="truncate">{opt.label}</span>
                              <span className="truncate text-[10px] text-[#acacac]">{opt.detail}</span>
                            </span>
                            {scopeMode === opt.id && <Check className="size-3 shrink-0 mt-0.5 text-[#f0f0f0]" />}
                          </button>
                        ))}
                        <div className="-mx-[5px] my-1 h-px bg-white/10" />
                        <button
                          type="button"
                          onClick={() => {
                            setScopeMenuOpen(false);
                            onOpenChecksTab?.();
                          }}
                          className="w-full flex items-center gap-2 px-2 py-1.5 rounded-md hover:bg-white/[0.08] text-left cursor-pointer"
                        >
                          <GitGraph className="size-3.5 text-[#acacac] shrink-0" />
                          <span className="truncate">{t('inspector.gitGraph', 'Commit graph & history')}</span>
                        </button>
                      </div>
                    )}
                  </div>

                  {scopeMode !== 'all' && (
                    <TakoTooltip content={t('inspector.showAllChanges', 'Show all changes')} side="bottom">
                      <button
                        type="button"
                        onClick={() => setScopeMode('all')}
                        className="-ml-0.5 inline-flex size-5 shrink-0 items-center justify-center rounded-sm text-[#acacac] hover:bg-white/[0.08] hover:text-[#f0f0f0] cursor-pointer"
                      >
                        <X className="size-3" />
                      </button>
                    </TakoTooltip>
                  )}

                  <span
                    aria-hidden="true"
                    className="ml-0.5 shrink-0 text-[10px] tabular-nums text-[#acacac]"
                  >
                    {lineTotals.files.toLocaleString()}
                  </span>

                  <div className="ml-auto flex shrink-0 items-center gap-0.5">
                    <TakoTooltip content={t('inspector.filterFilesPlaceholder', 'Filter files by name')} side="bottom">
                      <button
                        type="button"
                        onClick={() => setFilterOpen(true)}
                        className={`relative inline-flex size-5 shrink-0 items-center justify-center rounded-sm transition-colors cursor-pointer ${
                          fileFilter
                            ? 'bg-white/[0.12] text-[#f0f0f0]'
                            : 'text-[#acacac] hover:text-[#f0f0f0] hover:bg-white/[0.08]'
                        }`}
                      >
                        <Search className="size-3.5" />
                        {fileFilter.trim() && (
                          <span className="absolute right-0.5 top-0.5 size-1.5 rounded-full bg-[#f0f0f0]" />
                        )}
                      </button>
                    </TakoTooltip>

                    <div ref={overflowMenuRef} className="relative">
                      <TakoTooltip content={t('inspector.moreSourceControlActions', 'More source control actions')} side="bottom">
                        <button
                          type="button"
                          onClick={() => setOverflowOpen((v) => !v)}
                          className={`inline-flex size-5 shrink-0 items-center justify-center rounded-sm transition-colors cursor-pointer ${
                            overflowOpen
                              ? 'bg-white/[0.12] text-[#f0f0f0]'
                              : 'text-[#acacac] hover:text-[#f0f0f0] hover:bg-white/[0.08]'
                          }`}
                        >
                          <Ellipsis className="size-3.5" />
                        </button>
                      </TakoTooltip>
                      {overflowOpen && (
                        <div className="absolute right-0 top-6 z-40 w-48 rounded-[10px] p-[5px] tako-menu text-xs text-[#e5e5e5] space-y-0.5">
                          <button
                            type="button"
                            onClick={() => {
                              setOverflowOpen(false);
                              toggleViewMode();
                            }}
                            className="w-full flex items-center gap-2 text-left px-2 py-1.5 rounded-md hover:bg-white/[0.08] cursor-pointer"
                          >
                            {viewMode === 'tree' ? (
                              <List className="size-3.5 text-[#acacac]" />
                            ) : (
                              <ListTree className="size-3.5 text-[#acacac]" />
                            )}
                            <span>
                              {viewMode === 'tree'
                                ? t('inspector.viewAsList', 'View as list')
                                : t('inspector.viewAsTree', 'View as tree')}
                            </span>
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setOverflowOpen(false);
                              onOpenChecksTab?.();
                            }}
                            className="w-full flex items-center gap-2 text-left px-2 py-1.5 rounded-md hover:bg-white/[0.08] cursor-pointer"
                          >
                            <GitGraph className="size-3.5 text-[#acacac]" />
                            <span>Graph</span>
                          </button>
                          <button
                            type="button"
                            disabled={lineTotals.files === 0}
                            onClick={() => {
                              setOverflowOpen(false);
                              const target = {
                                path: '',
                                staged: scopeMode === 'staged',
                                untracked: false,
                                committed: scopeMode === 'all' && totalChanges === 0 && totalCommitted > 0,
                              };
                              if (onOpenDiff && cwd) {
                                onOpenDiff(cwd, target, { preview: false });
                              } else {
                                setDiffTarget(target);
                              }
                            }}
                            className="w-full flex items-center gap-2 text-left px-2 py-1.5 rounded-md hover:bg-white/[0.08] disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
                          >
                            <FileDiff className="size-3.5 text-[#acacac]" />
                            <span>{t('inspector.openDiff', 'Open diff')}</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setOverflowOpen(false);
                              refreshAll();
                            }}
                            className="w-full flex items-center gap-2 text-left px-2 py-1.5 rounded-md hover:bg-white/[0.08] cursor-pointer"
                          >
                            <RefreshCw className="size-3.5 text-[#acacac]" />
                            <span>{t('common.refresh', 'Refresh')}</span>
                          </button>
                          <div className="-mx-[5px] my-1 h-px bg-white/10" />
                          <button
                            type="button"
                            onClick={() => {
                              setOverflowOpen(false);
                              runAction('fetch', () => api.workspaceGitSync(cwd, 'fetch'), 'Fetched remote.');
                            }}
                            className="w-full text-left px-2 py-1.5 rounded-md hover:bg-white/[0.08] cursor-pointer"
                          >
                            {t('inspector.gitFetch', 'Fetch remote')}
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setOverflowOpen(false);
                              runAction('pull', () => api.workspaceGitSync(cwd, 'pull'), t('inspector.pullSuccess', 'Pulled latest changes.'));
                            }}
                            className="w-full text-left px-2 py-1.5 rounded-md hover:bg-white/[0.08] cursor-pointer"
                          >
                            {t('inspector.gitPull', 'Pull')}
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setOverflowOpen(false);
                              runAction(
                                hasUpstream ? 'push' : 'publish',
                                () => api.workspaceGitSync(cwd, hasUpstream ? 'push' : 'publish'),
                                t('inspector.pushSuccess', 'Pushed to remote.'),
                              );
                            }}
                            className="w-full text-left px-2 py-1.5 rounded-md hover:bg-white/[0.08] cursor-pointer"
                          >
                            {hasUpstream ? t('inspector.gitPush', 'Push') : t('inspector.publishBranch', 'Publish Branch')}
                          </button>
                          {st.remote_url && (
                            <>
                              <div className="-mx-[5px] my-1 h-px bg-white/10" />
                              <button
                                type="button"
                                onClick={() => {
                                  setOverflowOpen(false);
                                  const url = buildCreatePrUrl(st.remote_url, st.branch)?.replace(/\/compare\/.*$/, '');
                                  if (url) window.open(url, '_blank', 'noopener,noreferrer');
                                }}
                                className="w-full flex items-center gap-2 text-left px-2 py-1.5 rounded-md hover:bg-white/[0.08] cursor-pointer"
                              >
                                <ExternalLink className="size-3.5 text-[#acacac]" />
                                <span className="truncate">{t('inspector.openRemoteRepo', 'Open remote repository')}</span>
                              </button>
                            </>
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>
        )}

        {Boolean(cwd && st?.is_git) && normalizedFilter && !hasVisibleChanges && (
          <div className="px-4 py-6">
            <div className="text-sm font-medium text-[#f0f0f0]">
              {t('inspector.noMatchingFiles', 'No matching files')}
            </div>
            <div className="mt-1 text-xs text-[#acacac]">
              {t('inspector.noMatchingFilesDesc', 'No changed files match "{{query}}"', {
                query: fileFilter,
              })}
            </div>
          </div>
        )}

        {!cwd && (
          <div className="text-xs text-[#737373] text-center py-8 px-3">
            {t('inspector.selectWorkspaceGitHint', 'Select a Git workspace to view changes.')}
          </div>
        )}
        {cwd && st && !st.is_git && (
          <div className="text-xs text-[#737373] text-center py-8 px-3">
            {t('inspector.notGitRepoDesc', 'This folder is not a Git repository.')}
          </div>
        )}
        {cwd && st?.is_git && scopeMode !== 'all' && totalChanges === 0 && !normalizedFilter && (
          <div className="px-4 py-3 text-xs text-[#acacac]">
            {t('inspector.noUncommittedChanges', 'No uncommitted changes.')}
          </div>
        )}
            </>
          );
        })()}

        {/* STAGED CHANGES */}
        {cwd && st && (scopeMode === 'all' || scopeMode === 'staged') && stagedList.length > 0 && (
          <div>
            <div className="pl-1 pr-3 pt-2 pb-1">
              <div className="group/section flex items-center gap-x-1 rounded-md pr-1 hover:bg-white/[0.05]">
                <button
                  type="button"
                  onClick={() => setStagedCollapsed((v) => !v)}
                  className="flex min-h-6 min-w-0 flex-1 items-center gap-1 px-1.5 text-left cursor-pointer"
                >
                  <ChevronDown
                    className={`size-3.5 shrink-0 text-[#acacac] transition-transform ${stagedCollapsed ? '-rotate-90' : ''}`}
                  />
                  <span className="text-[11px] font-semibold uppercase tracking-wider text-[#acacac] group-hover/section:text-[#f0f0f0] truncate">
                    {t('inspector.stagedChanges', 'STAGED CHANGES')}
                  </span>
                  <span className="shrink-0 text-[10.5px] font-medium tabular-nums text-[#acacac]">
                    {stagedList.length}
                  </span>
                </button>
                <div className="ml-auto flex shrink-0 items-center gap-1">
                  <TakoTooltip content={t('inspector.unstageAll', 'Unstage all')} side="top">
                    <button
                      type="button"
                      onClick={() => runAction('unstage-all', () => api.workspaceGitUnstage(cwd, undefined, true))}
                      className="p-1 rounded hover:bg-white/[0.08] text-[#acacac] hover:text-[#f0f0f0] cursor-pointer"
                    >
                      <Minus className="size-3.5" />
                    </button>
                  </TakoTooltip>
                  <button
                    type="button"
                    onClick={() => {
                      const target = { path: '', staged: true, untracked: false };
                      if (onOpenDiff && cwd) onOpenDiff(cwd, target, { preview: false });
                      else setDiffTarget(target);
                    }}
                    className="px-1.5 py-0.5 rounded hover:bg-white/[0.08] text-xs font-medium text-[#acacac] hover:text-[#f0f0f0] cursor-pointer"
                  >
                    {t('inspector.viewAll', 'View all')}
                  </button>
                </div>
              </div>
            </div>
            {!stagedCollapsed && (
              <div>
                {renderSectionItems(
                  stagedList.map((item) => ({ item, untracked: false })),
                  'staged',
                )}
              </div>
            )}
          </div>
        )}

        {/* CHANGES (Unstaged + Untracked) */}
        {cwd && st && (scopeMode === 'all' || scopeMode === 'unstaged') && unstagedCombined.length > 0 && (
          <div>
            <div className="pl-1 pr-3 pt-2 pb-1">
              <div className="group/section flex items-center gap-x-1 rounded-md pr-1 hover:bg-white/[0.05]">
                <button
                  type="button"
                  onClick={() => setChangesCollapsed((v) => !v)}
                  className="flex min-h-6 min-w-0 flex-1 items-center gap-1 px-1.5 text-left cursor-pointer"
                >
                  <ChevronDown
                    className={`size-3.5 shrink-0 text-[#acacac] transition-transform ${changesCollapsed ? '-rotate-90' : ''}`}
                  />
                  <span className="text-[11px] font-semibold uppercase tracking-wider text-[#acacac] group-hover/section:text-[#f0f0f0] truncate">
                    {t('inspector.changes', 'CHANGES')}
                  </span>
                  <span className="shrink-0 text-[10.5px] font-medium tabular-nums text-[#acacac]">
                    {unstagedCombined.length}
                  </span>
                </button>
                <div className="ml-auto flex shrink-0 items-center gap-1">
                  <TakoTooltip content={t('inspector.discardAllTitle', 'Discard all changes')} side="top">
                    <button
                      type="button"
                      onClick={handleDiscardAllUnstaged}
                      className="p-1 rounded hover:bg-white/[0.08] text-[#acacac] hover:text-[#f0f0f0] cursor-pointer"
                    >
                      <Undo2 className="size-3.5" />
                    </button>
                  </TakoTooltip>
                  <TakoTooltip content={t('inspector.stageAll', 'Stage all')} side="top">
                    <button
                      type="button"
                      onClick={() => runAction('stage-all', () => api.workspaceGitStage(cwd, undefined, true))}
                      className="p-1 rounded hover:bg-white/[0.08] text-[#acacac] hover:text-[#f0f0f0] cursor-pointer"
                    >
                      <Plus className="size-3.5" />
                    </button>
                  </TakoTooltip>
                  <button
                    type="button"
                    onClick={() => {
                      const target = { path: '', staged: false, untracked: false };
                      if (onOpenDiff && cwd) onOpenDiff(cwd, target, { preview: false });
                      else setDiffTarget(target);
                    }}
                    className="px-1.5 py-0.5 rounded hover:bg-white/[0.08] text-xs font-medium text-[#acacac] hover:text-[#f0f0f0] cursor-pointer"
                  >
                    {t('inspector.viewAll', 'View all')}
                  </button>
                </div>
              </div>
            </div>
            {!changesCollapsed && <div>{renderSectionItems(unstagedCombined, 'changes')}</div>}
          </div>
        )}

        {/* COMMITTED ON BRANCH (ahead of upstream) */}
        {cwd && st && scopeMode === 'all' && committedList.length > 0 && (
          <div>
            <div className="pl-1 pr-3 pt-2 pb-1">
              <div className="group/section flex items-center gap-x-1 rounded-md pr-1 hover:bg-white/[0.05]">
                <button
                  type="button"
                  onClick={() => setCommittedCollapsed((v) => !v)}
                  className="flex min-h-6 min-w-0 flex-1 items-center gap-1 px-1.5 text-left cursor-pointer"
                >
                  <ChevronDown
                    className={`size-3.5 shrink-0 text-[#acacac] transition-transform ${committedCollapsed ? '-rotate-90' : ''}`}
                  />
                  <span className="text-[11px] font-semibold uppercase tracking-wider text-[#acacac] group-hover/section:text-[#f0f0f0] truncate">
                    {t('inspector.committedOnBranch', 'COMMITTED ON BRANCH')}
                  </span>
                  <span className="shrink-0 text-[10.5px] font-medium tabular-nums text-[#acacac]">
                    {committedList.length}
                  </span>
                </button>
                <div className="ml-auto flex shrink-0 items-center gap-1">
                  <button
                    type="button"
                    onClick={() => {
                      const target = { path: '', staged: false, untracked: false, committed: true };
                      if (onOpenDiff && cwd) onOpenDiff(cwd, target, { preview: false });
                      else setDiffTarget(target);
                    }}
                    className="px-1.5 py-0.5 rounded hover:bg-white/[0.08] text-xs font-medium text-[#acacac] hover:text-[#f0f0f0] cursor-pointer"
                  >
                    {t('inspector.viewAll', 'View all')}
                  </button>
                </div>
              </div>
            </div>
            {!committedCollapsed && (
              <div>
                {renderSectionItems(
                  committedList.map((item) => ({ item, untracked: false })),
                  'committed',
                )}
              </div>
            )}
          </div>
        )}
      </div>

      {cwd && diffTarget && (
        <DiffViewerModal
          cwd={cwd}
          filePath={diffTarget.path}
          staged={diffTarget.staged}
          untracked={diffTarget.untracked}
          committed={diffTarget.committed}
          onClose={() => setDiffTarget(null)}
        />
      )}
    </div>
  );
};

/* ============================================================================
 * 4. RIGHT INSPECTOR SIDEBAR SHELL (TOP ACTIVITY BAR + 4 TABS)
 * ============================================================================ */

interface RightInspectorSidebarProps {
  activeProjectId?: string;
  activeWorktreePath?: string;
  workspaceTabs: TerminalInfo[];
  focusExplorerSearchNonce?: number;
  onExplorerSearchFocused?: () => void;
  onSelectTab: (tabId: string) => void;
  onOpenFile?: (
    cwd: string,
    filePath: string,
    opts?: { line?: number; preview?: boolean; splitRight?: boolean },
  ) => void;
  onOpenDiff?: (
    cwd: string,
    target: { path: string; staged: boolean; untracked: boolean; committed?: boolean },
    opts?: { preview?: boolean; splitRight?: boolean },
  ) => void;
  onJumpToWorkspace?: (projectId?: string, cwd?: string) => void;
  onRequestResume: (sessionId: string) => void;
}

export const RightInspectorSidebar: React.FC<RightInspectorSidebarProps> = ({
  activeProjectId,
  activeWorktreePath,
  workspaceTabs,
  focusExplorerSearchNonce = 0,
  onExplorerSearchFocused,
  onSelectTab,
  onOpenFile,
  onOpenDiff,
  onJumpToWorkspace,
  onRequestResume,
}) => {
  const { t } = useTranslation();
  const [activeTab, setActiveTab] = useState<RightInspectorTabId>(() => loadSavedTab());
  const [tabOrder, setTabOrder] = useState<RightInspectorTabId[]>(() => loadTabOrder());
  const [draggingTab, setDraggingTab] = useState<RightInspectorTabId | null>(null);
  const selectTab = (id: RightInspectorTabId) => {
    setActiveTab(id);
    localStorage.setItem(TAB_STORAGE_KEY, id);
  };

  React.useEffect(() => {
    if (!focusExplorerSearchNonce) return;
    selectTab('explorer');
  }, [focusExplorerSearchNonce]);

  const reorderTabs = (sourceId: RightInspectorTabId, targetId: RightInspectorTabId) => {
    if (sourceId === targetId) return;
    setTabOrder((prev) => {
      const next = prev.filter((id) => id !== sourceId);
      const idx = next.indexOf(targetId);
      next.splice(idx >= 0 ? idx : next.length, 0, sourceId);
      try {
        localStorage.setItem(TAB_ORDER_KEY, JSON.stringify(next));
      } catch {
        // ignore storage errors
      }
      return next;
    });
  };

  const tabMeta: Record<
    RightInspectorTabId,
    { label: string; icon: React.ReactNode; badge?: number }
  > = {
    explorer: {
      label: t('inspector.tabExplorer', 'Explorer'),
      icon: <Files className="w-4 h-4" />,
    },
    sessions: {
      label: t('inspector.tabAgents', 'Agents'),
      icon: <AgentSessionHistoryIcon size={16} />,
    },
    'source-control': {
      label: t('inspector.tabSourceControl', 'Source Control'),
      icon: <GitBranchIcon className="w-4 h-4" />,
    },
    checks: {
      label: t('inspector.tabChecks', 'Checks'),
      icon: <ListChecks className="w-4 h-4" />,
    },
  };

  return (
    <div className="flex-1 min-h-0 flex flex-col bg-[#171717] text-[#f0f0f0]">
      {/* Top Activity Bar (4 sortable icon tabs + crisp bottom active indicator) */}
      <div className="h-[36px] min-h-[36px] shrink-0 flex items-center px-1.5 border-b border-white/[0.07] bg-[#171717] select-none">
        {tabOrder.map((id) => {
          const meta = tabMeta[id];
          const isActive = activeTab === id;
  return (
            <TakoTooltip key={id} content={meta.label}>
              <button
                type="button"
                draggable
                onDragStart={() => setDraggingTab(id)}
                onDragEnd={() => setDraggingTab(null)}
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => {
                  e.preventDefault();
                  if (draggingTab && draggingTab !== id) {
                    reorderTabs(draggingTab, id);
                  }
                  setDraggingTab(null);
                }}
                onClick={() => selectTab(id)}
                className={`relative flex h-[36px] w-9 shrink-0 items-center justify-center transition-colors cursor-pointer ${
                  isActive
                    ? 'text-[#f0f0f0]'
                    : 'text-[#acacac]/75 hover:text-[#f0f0f0]'
                } ${draggingTab === id ? 'opacity-40' : ''}`}
              >
                {meta.icon}
                {meta.badge !== undefined && (
                  <span className="absolute top-1 right-0.5 min-w-[14px] h-[14px] px-1 rounded-full bg-white/[0.14] text-[#f0f0f0] text-[9px] font-semibold flex items-center justify-center leading-none">
                    {meta.badge > 99 ? '99+' : meta.badge}
                  </span>
                )}
                {isActive && (
                  <span className="absolute bottom-0 left-2 right-2 h-[2px] rounded-full bg-[#f0f0f0]" />
                )}
              </button>
            </TakoTooltip>
          );
        })}
      </div>

      {/* Active Tab Panel */}
      <div className="flex-1 min-h-0 flex flex-col">
        {activeTab === 'explorer' && (
          <FileExplorerPanel
            cwd={activeWorktreePath}
            focusContentsNonce={focusExplorerSearchNonce}
            onContentsFocused={onExplorerSearchFocused}
            onOpenFile={onOpenFile}
          />
        )}
        {activeTab === 'sessions' && (
          <HistoryPanel
            activeProjectId={activeProjectId}
            activeWorktreePath={activeWorktreePath}
            workspaceTabs={workspaceTabs}
            onSelectTab={onSelectTab}
            onJumpToWorkspace={onJumpToWorkspace}
            onRequestResume={onRequestResume}
          />
        )}
        {activeTab === 'source-control' && (
          <SourceControlPanel
            cwd={activeWorktreePath}
            onOpenChecksTab={() => selectTab('checks')}
            onOpenDiff={onOpenDiff}
          />
        )}
        {activeTab === 'checks' && <PullRequestPanel cwd={activeWorktreePath} />}
      </div>
    </div>
  );
};
