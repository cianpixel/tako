import React, { useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  api,
  GitFileChange,
  TerminalInfo,
  WorkspaceTreeEntry,
} from '../api/client';
import { HistoryPanel } from './HistoryPanel';
import { TakoTooltip } from './TakoTooltip';
import { showConfirm } from './AppDialog';
import { useTranslation } from '../i18n';
import {
  AlertCircle,
  ArrowDownUp,
  ArrowUp,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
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
  GitPullRequestArrow,
  List,
  ListChecks,
  ListCollapse,
  ListTree,
  Loader2,
  Minus,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
  Undo2,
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

const FilePreviewModal: React.FC<{
  cwd: string;
  filePath: string;
  onClose: () => void;
}> = ({ cwd, filePath, onClose }) => {
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);
  const fileQ = useQuery({
    queryKey: ['workspace-file', cwd, filePath],
    queryFn: () => api.workspaceFile(cwd, filePath),
  });

  const lines = useMemo(() => (fileQ.data?.content ?? '').split(/\r?\n/), [fileQ.data?.content]);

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
            <FileIcon className="w-3.5 h-3.5 text-[#a1a1aa] shrink-0" />
            <span className="font-mono text-xs text-[#f4f4f5] truncate">{filePath}</span>
            {fileQ.data && (
              <span className="text-[10.5px] text-[#73737a] shrink-0">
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
              className="flex items-center gap-1 px-2 py-1 rounded-md text-[11px] text-[#a1a1aa] hover:text-[#f4f4f5] hover:bg-white/[0.07] cursor-pointer"
            >
              {copied ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
              <span>{copied ? t('common.copied', 'Copied') : t('inspector.copyPath', 'Copy path')}</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              className="p-1 rounded-md text-[#8a8a90] hover:text-[#f4f4f5] hover:bg-white/[0.08] cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div className="flex-1 min-h-0 overflow-auto bg-[#0c0c0e] font-mono text-[11.5px] leading-5">
          {fileQ.isLoading && (
            <div className="p-6 text-center text-[#73737a]">{t('inspector.loadingFile', 'Loading file...')}</div>
          )}
          {fileQ.isError && (
            <div className="p-6 text-center text-rose-400">{(fileQ.error as Error).message}</div>
          )}
          {fileQ.data?.is_binary && (
            <div className="p-8 text-center text-[#8a8a90]">
              {t('inspector.binaryFile', 'Binary file cannot be previewed.')}
            </div>
          )}
          {fileQ.data && !fileQ.data.is_binary && (
            <table className="w-full border-collapse">
              <tbody>
                {lines.map((line, i) => (
                  <tr key={i} className="hover:bg-white/[0.03]">
                    <td className="w-11 select-none text-right pr-3 pl-2 text-[#52525b] border-r border-white/[0.05] align-top">
                      {i + 1}
                    </td>
                    <td className="pl-3 pr-4 whitespace-pre text-[#e4e4e7]">{line || ' '}</td>
                  </tr>
                ))}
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

const ExplorerDirectoryNode: React.FC<{
  cwd: string;
  entry: WorkspaceTreeEntry;
  depth: number;
  filter: string;
  showDotfiles: boolean;
  collapseRev: number;
  onOpenFile: (path: string) => void;
}> = ({ cwd, entry, depth, filter, showDotfiles, collapseRev, onOpenFile }) => {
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

  if (!entry.is_dir) {
    if (filter && !entry.name.toLowerCase().includes(filter) && !entry.path.toLowerCase().includes(filter)) {
      return null;
    }
  return (
      <button
        type="button"
        onClick={() => onOpenFile(entry.path)}
        style={{ paddingLeft: 8 + depth * 16 }}
        className="w-full flex items-center gap-1 pr-2 py-1 rounded-sm text-xs text-[#d4d4d8] hover:text-white hover:bg-white/[0.06] text-left transition-colors cursor-pointer"
      >
        <FileTypeGlyph filePath={entry.path} className="size-3.5 text-[#8a8a90] shrink-0" />
        <span className="truncate flex-1">{entry.name}</span>
      </button>
    );
  }

  return (
    <div>
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        style={{ paddingLeft: 8 + depth * 16 }}
        className="w-full flex items-center gap-1 pr-2 py-1 rounded-sm text-xs text-[#e4e4e7] hover:text-white hover:bg-white/[0.06] text-left transition-colors cursor-pointer"
      >
        <ChevronRight
          className={`size-3 text-[#73737a] shrink-0 transition-transform ${expanded ? 'rotate-90' : ''}`}
        />
        {expanded ? (
          <FolderOpen className="size-3.5 text-[#a1a1aa] shrink-0" />
        ) : (
          <Folder className="size-3.5 text-[#8a8a90] shrink-0" />
        )}
        <span className="truncate flex-1 font-medium">{entry.name}</span>
      </button>
      {expanded && (
        <div>
          {childrenQ.isLoading && (
            <div style={{ paddingLeft: 24 + depth * 14 }} className="py-1 text-[11px] text-[#73737a]">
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
              collapseRev={collapseRev}
              onOpenFile={onOpenFile}
            />
          ))}
        </div>
      )}
    </div>
  );
};

const FileExplorerPanel: React.FC<{ cwd?: string }> = ({ cwd }) => {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [filter, setFilter] = useState('');
  const [showDotfiles, setShowDotfiles] = useState(true);
  const [collapseRev, setCollapseRev] = useState(0);
  const [moreOpen, setMoreOpen] = useState(false);
  const [previewPath, setPreviewPath] = useState<string | null>(null);
  const moreMenuRef = React.useRef<HTMLDivElement>(null);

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

  const normalizedFilter = filter.trim().toLowerCase();
  const repoLabel = cwd ? cwd.split(/[\\/]/).filter(Boolean).pop() : t('inspector.noWorkspace', 'No workspace');

  return (
    <div className="flex flex-col h-full bg-[#141416] select-none">
      {/* Exact h-8 FileExplorerToolbar: repoName + Collapse All + Refresh + More (...) */}
      <div className="flex h-8 min-h-8 items-center gap-1 border-b border-white/[0.07] px-2 shrink-0">
        <span className="min-w-0 flex-1 truncate text-xs font-medium text-[#f4f4f5]" title={cwd}>
          {repoLabel}
        </span>
        <TakoTooltip content={t('inspector.collapseAll', 'Collapse All')}>
          <button
            type="button"
            disabled={!cwd}
            onClick={() => setCollapseRev((n) => n + 1)}
            className="flex size-6 items-center justify-center rounded-md text-[#8a8a90] hover:text-[#f4f4f5] hover:bg-white/[0.08] disabled:opacity-40 cursor-pointer"
          >
            <ListCollapse className="size-3" />
          </button>
        </TakoTooltip>
        <TakoTooltip content={t('inspector.refreshExplorer', 'Refresh Explorer')}>
          <button
            type="button"
            disabled={!cwd}
            onClick={() => qc.invalidateQueries({ queryKey: ['workspace-tree', cwd] })}
            className="flex size-6 items-center justify-center rounded-md text-[#8a8a90] hover:text-[#f4f4f5] hover:bg-white/[0.08] disabled:opacity-40 cursor-pointer"
          >
            <RefreshCw className={`size-3 ${rootQ.isFetching ? 'animate-spin text-[#f4f4f5]' : ''}`} />
          </button>
        </TakoTooltip>
        <div ref={moreMenuRef} className="relative">
          <TakoTooltip content={t('inspector.moreExplorerActions', 'More Explorer Actions')}>
            <button
              type="button"
              onClick={() => setMoreOpen((v) => !v)}
              className={`flex size-6 items-center justify-center rounded-md transition-colors cursor-pointer ${
                moreOpen
                  ? 'bg-white/[0.12] text-[#f4f4f5]'
                  : 'text-[#8a8a90] hover:text-[#f4f4f5] hover:bg-white/[0.08]'
              }`}
            >
              <Ellipsis className="size-3" />
            </button>
          </TakoTooltip>
          {moreOpen && (
            <div className="absolute right-0 top-7 z-40 w-44 rounded-[10px] p-[5px] tako-menu text-xs text-[#e4e4e7]">
              <button
                type="button"
                onClick={() => {
                  setShowDotfiles((v) => !v);
                  setMoreOpen(false);
                }}
                className="w-full flex items-center justify-between px-2 py-1.5 rounded-md hover:bg-white/[0.08] text-left cursor-pointer"
              >
                <span>{t('inspector.showDotfiles', 'Show Dotfiles')}</span>
                {showDotfiles && <Check className="w-3.5 h-3.5 text-[#f4f4f5]" />}
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Compact Query Strip */}
      <div className="px-2 py-1.5 border-b border-white/[0.06] shrink-0">
        <div className="flex h-7 items-center gap-1.5 rounded-md border border-white/[0.09] bg-[#161618] px-2 focus-within:border-white/25">
          <Search className="w-3 h-3 text-[#73737a] shrink-0" />
          <input
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder={t('inspector.filterFilesPlaceholder', 'Filter files by name...')}
            className="flex-1 min-w-0 bg-transparent text-xs text-[#f0f0f0] placeholder:text-[#73737a] focus:outline-none"
          />
          {filter && (
            <button
              type="button"
              onClick={() => setFilter('')}
              className="p-0.5 text-[#73737a] hover:text-[#f4f4f5] cursor-pointer"
            >
              <X className="w-3 h-3" />
            </button>
          )}
        </div>
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto p-1.5">
        {!cwd && (
          <div className="text-xs text-[#73737a] text-center py-8 px-3">
            {t('inspector.selectWorkspaceHint', 'Select a project or workspace to browse files.')}
          </div>
        )}
        {cwd && rootQ.isLoading && (
          <div className="text-xs text-[#73737a] text-center py-6">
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
              filter={normalizedFilter}
              showDotfiles={showDotfiles}
              collapseRev={collapseRev}
              onOpenFile={setPreviewPath}
            />
          ))}
      </div>

      {cwd && previewPath && (
        <FilePreviewModal cwd={cwd} filePath={previewPath} onClose={() => setPreviewPath(null)} />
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
  onClose: () => void;
}> = ({ cwd, filePath, staged, untracked, onClose }) => {
  const { t } = useTranslation();
  const diffQ = useQuery({
    queryKey: ['workspace-git-diff', cwd, filePath, staged, untracked],
    queryFn: () => api.workspaceGitDiff(cwd, filePath, { staged, untracked }),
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
            <GitBranchIcon className="w-3.5 h-3.5 text-[#a1a1aa] shrink-0" />
            <span className="font-mono text-xs text-[#f4f4f5] truncate">{filePath}</span>
            <span className="px-1.5 py-0.5 rounded bg-white/[0.07] text-[10px] text-[#a1a1aa]">
              {staged
                ? t('inspector.stagedBadge', 'Staged')
                : untracked
                  ? t('inspector.untrackedBadge', 'Untracked')
                  : t('inspector.workingTreeBadge', 'Working Tree')}
            </span>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded-md text-[#8a8a90] hover:text-[#f4f4f5] hover:bg-white/[0.08] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 min-h-0 overflow-auto bg-[#0c0c0e] p-2 font-mono text-[11.5px] leading-5">
          {diffQ.isLoading && (
            <div className="p-6 text-center text-[#73737a]">{t('inspector.loadingDiff', 'Loading diff...')}</div>
          )}
          {diffQ.data && !diffQ.data.diff.trim() && (
            <div className="p-6 text-center text-[#73737a]">{t('inspector.emptyDiff', 'No diff output.')}</div>
          )}
          {diffQ.data &&
            diffQ.data.diff.trim() &&
            lines.map((line, idx) => {
              const cls = line.startsWith('+++') || line.startsWith('---')
                ? 'text-[#a1a1aa] font-semibold'
                : line.startsWith('@@')
                  ? 'text-sky-400 bg-sky-500/10'
                  : line.startsWith('+')
                    ? 'text-emerald-300 bg-emerald-500/12'
                    : line.startsWith('-')
                      ? 'text-rose-300 bg-rose-500/12'
                      : 'text-[#d4d4d8]';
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
}> = ({ cwd, onOpenChecksTab }) => {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [commitMsg, setCommitMsg] = useState('');
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [diffTarget, setDiffTarget] = useState<{ path: string; staged: boolean; untracked: boolean } | null>(null);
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
    refetchInterval: 8000,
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

  const totalChanges = (st?.staged.length ?? 0) + (st?.unstaged.length ?? 0) + (st?.untracked.length ?? 0);
  const hasStaged = (st?.staged.length ?? 0) > 0;
  const hasUnstaged = (st?.unstaged.length ?? 0) + (st?.untracked.length ?? 0) > 0;

  const lineTotals = useMemo(() => {
    const items = [
      ...(scopeMode === 'all' || scopeMode === 'staged' ? stagedList : []),
      ...(scopeMode === 'all' || scopeMode === 'unstaged' ? unstagedCombined.map((x) => x.item) : []),
    ];
    let added = 0;
    let removed = 0;
    for (const item of items) {
      added += item.additions ?? 0;
      removed += item.deletions ?? 0;
    }
    return { added, removed, files: items.length };
  }, [scopeMode, stagedList, unstagedCombined]);

  const branchTotals = useMemo(() => {
    const items = [...(st?.staged ?? []), ...(st?.unstaged ?? []), ...(st?.untracked ?? [])];
    let added = 0;
    let removed = 0;
    for (const item of items) {
      added += item.additions ?? 0;
      removed += item.deletions ?? 0;
    }
    return { added, removed };
  }, [st?.staged, st?.unstaged, st?.untracked]);

  const refreshAll = () => {
    qc.invalidateQueries({ queryKey: ['workspace-git-status', cwd] });
    qc.invalidateQueries({ queryKey: ['workspace-pr', cwd] });
    qc.invalidateQueries({ queryKey: ['worktrees'] });
  };

  const runAction = async (label: string, fn: () => Promise<unknown>, okMsg?: string) => {
    setBusyAction(label);
    setFeedback(null);
    try {
      await fn();
      refreshAll();
      if (okMsg) setFeedback({ kind: 'ok', text: okMsg });
    } catch (err) {
      setFeedback({ kind: 'err', text: (err as Error).message });
    } finally {
      setBusyAction(null);
    }
  };

  const handleCommit = async (andPush = false, stageAllFirst = false) => {
    if (!cwd || !commitMsg.trim()) return;
    await runAction(
      'commit',
      async () => {
        if (stageAllFirst) {
          await api.workspaceGitStage(cwd, undefined, true);
        }
        await api.workspaceGitCommit(cwd, commitMsg.trim());
        setCommitMsg('');
        if (andPush) {
          await api.workspaceGitSync(cwd, 'push');
        }
      },
      andPush
        ? t('inspector.pushSuccess', 'Committed and pushed to remote.')
        : t('inspector.commitSuccess', 'Changes committed.'),
    );
  };

  const handleDiscard = async (item: GitFileChange, untracked: boolean) => {
    if (!cwd) return;
    const ok = await showConfirm({
      title: t('inspector.discardTitle', 'Discard changes?'),
      description: untracked
        ? t('inspector.discardUntrackedDesc', 'Delete untracked file "{{path}}"? This cannot be undone.', { path: item.path })
        : t('inspector.discardTrackedDesc', 'Discard unstaged changes in "{{path}}"?', { path: item.path }),
      confirmLabel: t('inspector.discardBtn', 'Discard'),
      danger: true,
    });
    if (!ok) return;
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

  const suggestCommitMessage = () => {
    const names = [
      ...(st?.staged ?? []).map((x) => splitFilePath(x.path).fileName),
      ...(st?.unstaged ?? []).map((x) => splitFilePath(x.path).fileName),
      ...(st?.untracked ?? []).map((x) => splitFilePath(x.path).fileName),
    ];
    const unique = Array.from(new Set(names)).slice(0, 3);
    if (unique.length === 0) return;
    setCommitMsg(`chore: update ${unique.join(', ')}${names.length > 3 ? ` (+${names.length - 3})` : ''}`);
  };

  const renderFileRow = (
    item: GitFileChange,
    opts: { staged: boolean; untracked: boolean; hideDir?: boolean; indentPx?: number },
  ) => {
    const { fileName, dirPath } = splitFilePath(item.path);
    const statusChar = opts.untracked ? 'U' : item.status;
    const adds = item.additions ?? 0;
    const dels = item.deletions ?? 0;

  return (
      <div
        key={`${opts.staged ? 's' : opts.untracked ? 'u' : 'm'}-${item.path}`}
        onClick={() => setDiffTarget({ path: item.path, staged: opts.staged, untracked: opts.untracked })}
        style={opts.indentPx !== undefined ? { paddingLeft: opts.indentPx } : undefined}
        className={`group relative flex cursor-pointer items-center gap-1.5 ${opts.indentPx !== undefined ? '' : 'pl-5'} pr-3 py-1 transition-colors hover:bg-white/[0.06]`}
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

        {/* Hover action overlay — zero layout shift */}
        <div className="absolute right-0 top-0 bottom-0 flex shrink-0 items-center gap-1 bg-[#1e1e22] pr-3 pl-2 opacity-0 pointer-events-none transition-opacity group-hover:opacity-100 group-hover:pointer-events-auto focus-within:opacity-100 focus-within:pointer-events-auto">
          {opts.staged ? (
            <TakoTooltip content={t('inspector.unstage', 'Unstage')} side="top">
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  if (cwd) runAction('unstage', () => api.workspaceGitUnstage(cwd, [item.path]));
                }}
                className="p-0.5 rounded hover:bg-white/[0.12] text-[#a1a1aa] hover:text-white cursor-pointer"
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
                    handleDiscard(item, opts.untracked);
                  }}
                  className="p-0.5 rounded hover:bg-white/[0.12] text-[#a1a1aa] hover:text-rose-400 cursor-pointer"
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
                  className="p-0.5 rounded hover:bg-white/[0.12] text-[#a1a1aa] hover:text-white cursor-pointer"
                >
                  <Plus className="size-3.5" />
                </button>
              </TakoTooltip>
            </>
          )}
        </div>
      </div>
    );
  };

  const renderSectionItems = (
    rows: { item: GitFileChange; untracked: boolean }[],
    sectionKey: 'staged' | 'changes',
  ) => {
    const isStaged = sectionKey === 'staged';
    if (viewMode === 'list') {
      return rows.map(({ item, untracked }) => renderFileRow(item, { staged: isStaged, untracked }));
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
          renderFileRow(item, { staged: isStaged, untracked, hideDir: true, indentPx: 20 }),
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
              <Folder className="size-3.5 shrink-0 text-[#8a8a90]" />
            ) : (
              <FolderOpen className="size-3.5 shrink-0 text-[#a1a1aa]" />
            )}
            <span className="truncate font-normal">{dir}</span>
          </button>
          {!isDirCollapsed &&
            items.map(({ item, untracked }) =>
              renderFileRow(item, { staged: isStaged, untracked, hideDir: true, indentPx: 32 }),
            )}
        </div>
      );
    });
  };

  // Exact Git commit eligibility & primary action state machine
  const hasMessage = commitMsg.trim().length > 0;
  const isCommitFieldDisabled = !!busyAction || !hasStaged;
  const isGenerateDisabled = !!busyAction || !hasStaged || hasMessage;
  const generateTooltip = !hasStaged
    ? t('inspector.stageToGenerateHint', 'Stage at least one file to generate a message.')
    : hasMessage
      ? t('inspector.clearToRegenerateHint', 'Clear the message to regenerate.')
      : t('inspector.generateCommitMsg', 'Generate commit message');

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
        disabled: !!busyAction,
        onClick: () => void handleCommit(false, false),
      };
    }
    if (hasStaged && !hasMessage) {
      return {
        kind: 'commit',
        label: t('inspector.commitBtn', 'Commit'),
        tooltip: t('inspector.enterCommitMsgTooltip', 'Enter a commit message to commit'),
        disabled: true,
        onClick: () => {},
      };
    }
    if (!hasStaged && hasUnstaged) {
      return {
        kind: 'stage',
        label: t('inspector.stageAll', 'Stage All'),
        tooltip: t('inspector.stageAllTooltip', 'Stage all changes'),
        disabled: !!busyAction,
        onClick: () => cwd && void runAction('stage-all', () => api.workspaceGitStage(cwd, undefined, true)),
      };
    }
    if (!hasUpstream && st?.branch) {
      return {
        kind: 'publish',
        label: t('inspector.publishBranch', 'Publish Branch'),
        tooltip: t('inspector.publishBranchTooltip', 'Publish branch to origin'),
        disabled: !!busyAction,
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
        disabled: !!busyAction,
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
        disabled: !!busyAction,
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
        disabled: !!busyAction,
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
    <div className="flex flex-col h-full bg-[#141416] select-none">
      {/* Header Toolbar + Branch Context Row */}
      <div className="border-b border-white/[0.07] px-3 pt-1.5 pb-1.5 shrink-0">
        {filterOpen ? (
          <div className="flex min-w-0 w-full items-center gap-1.5 h-7">
            <Search className="size-3.5 shrink-0 text-[#8a8a90]" />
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
              className="min-w-0 w-full flex-1 bg-transparent text-xs text-[#f0f0f0] placeholder:text-[#73737a] outline-none"
            />
            <button
              type="button"
              onClick={() => {
                setFileFilter('');
                setFilterOpen(false);
              }}
              className="inline-flex size-6 shrink-0 items-center justify-center rounded-sm text-[#8a8a90] hover:text-[#f4f4f5] hover:bg-white/[0.08] cursor-pointer"
            >
              <X className="size-3.5" />
            </button>
          </div>
        ) : (
          <div className="flex min-w-0 items-center gap-1">
            <TakoTooltip content={t('inspector.createPrTooltip', 'Create pull request on remote')}>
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
                className="inline-flex h-6 items-center gap-1.5 rounded-md bg-[#e4e4e7] hover:bg-white disabled:opacity-40 px-2.5 text-[11px] font-medium text-[#09090b] transition-colors cursor-pointer shrink-0"
              >
                <GitPullRequestArrow className="size-3.5" />
                <span>{t('inspector.createPr', 'Create PR')}</span>
              </button>
            </TakoTooltip>

            <span className="min-w-0 flex-1" aria-hidden="true" />

            <TakoTooltip content={t('inspector.gitGraph', 'Commit graph & history')}>
              <button
                type="button"
                onClick={onOpenChecksTab}
                className="inline-flex h-6 items-center gap-1 rounded-md px-2 text-xs font-medium text-[#f4f4f5] hover:bg-white/[0.08] transition-colors cursor-pointer shrink-0"
              >
                <GitGraph className="size-3.5" />
                <span>Graph</span>
              </button>
            </TakoTooltip>

            <TakoTooltip content={t('inspector.filterFilesPlaceholder', 'Filter files by name')}>
              <button
                type="button"
                onClick={() => setFilterOpen(true)}
                className={`relative inline-flex size-7 shrink-0 items-center justify-center rounded-sm transition-colors cursor-pointer ${
                  fileFilter
                    ? 'bg-white/[0.12] text-[#f4f4f5]'
                    : 'text-[#a1a1aa] hover:text-[#f4f4f5] hover:bg-white/[0.08]'
                }`}
              >
                <Search className="size-3.5" />
                {fileFilter.trim() && (
                  <span className="absolute right-1 top-1 size-1.5 rounded-full bg-[#f4f4f5]" />
                )}
              </button>
            </TakoTooltip>

            <div ref={overflowMenuRef} className="relative">
              <button
                type="button"
                onClick={() => setOverflowOpen((v) => !v)}
                className={`inline-flex size-7 shrink-0 items-center justify-center rounded-sm transition-colors cursor-pointer ${
                  overflowOpen
                    ? 'bg-white/[0.12] text-[#f4f4f5]'
                    : 'text-[#a1a1aa] hover:text-[#f4f4f5] hover:bg-white/[0.08]'
                }`}
              >
                <Ellipsis className="size-3.5" />
              </button>
              {overflowOpen && cwd && st?.is_git && (
                <div className="absolute right-0 top-8 z-40 w-48 rounded-[10px] p-[5px] tako-menu text-xs text-[#e4e4e7] space-y-0.5">
                  <button
                    type="button"
                    onClick={() => {
                      setOverflowOpen(false);
                      toggleViewMode();
                    }}
                    className="w-full flex items-center gap-2 text-left px-2 py-1.5 rounded-md hover:bg-white/[0.08] cursor-pointer"
                  >
                    {viewMode === 'tree' ? (
                      <List className="size-3.5 text-[#a1a1aa]" />
                    ) : (
                      <ListTree className="size-3.5 text-[#a1a1aa]" />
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
                      refreshAll();
                    }}
                    className="w-full flex items-center gap-2 text-left px-2 py-1.5 rounded-md hover:bg-white/[0.08] cursor-pointer"
                  >
                    <RefreshCw className="size-3.5 text-[#a1a1aa]" />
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
                </div>
              )}
            </div>
          </div>
        )}

        {/* Branch Context Row + Interactive Branch Picker */}
        {st?.is_git && (
          <div className="mt-1.5 flex min-w-0 flex-col gap-0.5 text-[11px] text-[#8a8a90]">
            <div className="flex min-w-0 items-center justify-between gap-2">
              <div ref={branchMenuRef} className="relative min-w-0">
                <button
                  type="button"
                  onClick={() => {
                    setBranchQuery('');
                    setBranchMenuOpen((v) => !v);
                  }}
                  className="flex min-w-0 items-center gap-1 rounded-sm font-mono text-[10.5px] font-medium text-[#f4f4f5] hover:bg-white/[0.07] px-1 -ml-1 py-0.5 cursor-pointer"
                >
                  <GitBranchIcon className="size-3 shrink-0" />
                  <span className="truncate">{st.branch || 'HEAD'}</span>
                  <ChevronDown className="size-3 shrink-0" />
                </button>
                {branchMenuOpen && cwd && (
                  <div className="absolute left-0 top-6 z-40 w-64 rounded-[10px] p-1.5 tako-menu text-xs text-[#e4e4e7]">
                    <div className="flex items-center gap-1.5 rounded-md border border-white/[0.1] bg-[#161618] px-2 h-7 mb-1">
                      <Search className="size-3 text-[#73737a] shrink-0" />
                      <input
                        autoFocus
                        value={branchQuery}
                        onChange={(e) => setBranchQuery(e.target.value)}
                        placeholder={t('inspector.searchBranches', 'Search branches')}
                        className="min-w-0 flex-1 bg-transparent text-xs text-[#f0f0f0] placeholder:text-[#73737a] outline-none"
                      />
                      {branchQuery && (
                        <button
                          type="button"
                          onClick={() => setBranchQuery('')}
                          className="text-[#73737a] hover:text-[#f0f0f0] cursor-pointer"
                        >
                          <X className="size-3" />
                        </button>
                      )}
                    </div>
                    <div className="max-h-52 overflow-y-auto space-y-0.5">
                      {branchesQ.isLoading && (
                        <div className="px-2 py-2 text-[11px] text-[#73737a] text-center">Loading…</div>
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
                            <span className={`truncate ${b.current ? 'text-[#f0f0f0] font-medium' : 'text-[#d4d4d8]'}`}>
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
                                className="p-0.5 rounded text-[#8a8a90] hover:text-[#f0f0f0] cursor-pointer"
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
            <div className="flex min-w-0 items-center justify-between gap-1.5">
              <div className="flex min-w-0 items-center gap-1.5">
                <span className="shrink-0 text-[#acacac]/70" aria-hidden="true">→</span>
                <span className="min-w-0 truncate font-mono text-[10.5px] font-medium text-[#f0f0f0]/90 underline decoration-white/20 underline-offset-2">
                  {st.upstream || 'local'}
                </span>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                {st.remote_url && (
                  <TakoTooltip content={t('inspector.openRemoteRepo', 'Open remote repository in browser')} side="bottom">
                    <button
                      type="button"
                      onClick={() => {
                        const url = buildCreatePrUrl(st.remote_url, st.branch)?.replace(/\/compare\/.*$/, '');
                        if (url) window.open(url, '_blank', 'noopener,noreferrer');
                      }}
                      className="inline-flex size-5 items-center justify-center rounded-sm text-[#acacac]/70 hover:text-[#f0f0f0] hover:bg-white/[0.08] cursor-pointer"
                    >
                      <ExternalLink className="size-3" />
                    </button>
                  </TakoTooltip>
                )}
                <span className="shrink-0 text-[11px] tabular-nums text-[#acacac]/70">
                  {st.ahead === 0 && st.behind === 0 ? (
                    t('inspector.upToDate', 'Up to date')
                  ) : (
                    <span className="text-[#f0f0f0]">
                      {st.ahead > 0 ? `↑${st.ahead} ` : ''}
                      {st.behind > 0 ? `↓${st.behind}` : ''}
                    </span>
                  )}
                </span>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Change Scope Bar */}
      {cwd && st?.is_git && (
        <div className="flex shrink-0 flex-col gap-1 border-b border-white/[0.07] py-1.5">
          <div className="flex min-w-0 items-center gap-1 px-2.5">
            <div ref={scopeMenuRef} className="relative">
              <button
                type="button"
                onClick={() => setScopeMenuOpen((v) => !v)}
                className="inline-flex h-6 items-center gap-1 rounded-md border border-white/[0.1] bg-[#18181b] hover:bg-white/[0.08] px-2 text-xs font-medium text-[#e4e4e7] cursor-pointer"
              >
                <span className="truncate">
                  {scopeMode === 'all'
                    ? t('inspector.allChanges', 'All changes')
                    : scopeMode === 'staged'
                      ? t('inspector.stagedChanges', 'Staged')
                      : t('inspector.changes', 'Changes')}
                </span>
                <ChevronDown className="size-3 text-[#8a8a90]" />
              </button>
              {scopeMenuOpen && (
                <div className="absolute left-0 top-7 z-40 w-36 rounded-[10px] p-[5px] tako-menu text-xs text-[#e4e4e7]">
                  {(
                    [
                      { id: 'all', label: t('inspector.allChanges', 'All changes') },
                      { id: 'staged', label: t('inspector.stagedChanges', 'Staged') },
                      { id: 'unstaged', label: t('inspector.changes', 'Changes') },
                    ] as const
                  ).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => {
                        setScopeMode(opt.id);
                        setScopeMenuOpen(false);
                      }}
                      className="w-full flex items-center justify-between px-2 py-1 rounded-md hover:bg-white/[0.08] text-left cursor-pointer"
                    >
                      <span>{opt.label}</span>
                      {scopeMode === opt.id && <Check className="size-3 text-[#f4f4f5]" />}
                    </button>
                  ))}
                </div>
              )}
            </div>

            <div className="ml-auto flex shrink-0">
              <button
                type="button"
                disabled={totalChanges === 0}
                onClick={() => setDiffTarget({ path: '', staged: false, untracked: false })}
                className="inline-flex h-6 items-center gap-1.5 rounded-md border border-white/[0.1] bg-[#18181b] hover:bg-white/[0.08] disabled:opacity-40 px-2 text-xs font-medium text-[#f4f4f5] cursor-pointer"
              >
                <FileDiff className="size-3.5" />
                <span>{t('inspector.openDiff', 'Open diff')}</span>
              </button>
            </div>
          </div>

          <div className="truncate px-2.5 text-[11px] text-[#8a8a90] tabular-nums">
            <span>
              {lineTotals.files === 1
                ? t('inspector.filesCountOne', '1 file')
                : t('inspector.filesCount', '{{count}} files', { count: lineTotals.files })}
            </span>
            {(lineTotals.added > 0 || lineTotals.removed > 0) && (
              <>
                {lineTotals.added > 0 && (
                  <>
                    {' '}
                    <span className="font-mono text-[10.5px] text-[#81b88b]">+{lineTotals.added}</span>
                  </>
                )}
                {lineTotals.removed > 0 && (
                  <>
                    {' '}
                    <span className="font-mono text-[10.5px] text-[#c74e39]">-{lineTotals.removed}</span>
                  </>
                )}
              </>
            )}
          </div>
        </div>
      )}

      {/* Scrollable Body: Commit Composer + Collapsible Change Sections */}
      <div className="flex-1 min-h-0 overflow-y-auto pt-2 pb-3">
        {/* Commit Composer + Smart Split Button */}
        {cwd && st?.is_git && (
          <div className="px-3 pb-2">
            <div className="relative">
              <textarea
                rows={Math.min(5, Math.max(2, commitMsg.split('\n').length))}
                value={commitMsg}
                disabled={isCommitFieldDisabled}
                onChange={(e) => setCommitMsg(e.target.value)}
                onKeyDown={(e) => {
                  if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && hasStaged && hasMessage && !busyAction) {
                    e.preventDefault();
                    void handleCommit(false, false);
                  }
                }}
                placeholder={t('inspector.commitPlaceholder', 'Message')}
                className="mt-0.5 min-h-14 w-full resize-none rounded-md bg-[#1c1c1e]/60 border border-white/[0.12] px-2 py-1.5 pr-8 text-xs text-[#f0f0f0] placeholder:text-[#acacac]/75 focus:outline-none focus:border-white/25 disabled:cursor-not-allowed disabled:border-white/[0.12] disabled:bg-[#1c1c1e]/60"
              />
              <TakoTooltip content={generateTooltip} side="top">
                <button
                  type="button"
                  aria-disabled={isGenerateDisabled}
                  onClick={(e) => {
                    if (isGenerateDisabled) {
                      e.preventDefault();
                      return;
                    }
                    suggestCommitMessage();
                  }}
                  className={`absolute right-1.5 top-2 inline-flex size-5 items-center justify-center rounded transition-colors ${
                    isGenerateDisabled
                      ? 'text-[#acacac] opacity-40 cursor-not-allowed'
                      : 'text-[#acacac] hover:text-[#f0f0f0] hover:bg-white/[0.08] cursor-pointer'
                  }`}
                >
                  <Sparkles className="size-3.5" />
                </button>
              </TakoTooltip>
            </div>

            <div ref={splitMenuRef} className="relative mt-1 flex items-center">
              <TakoTooltip content={primaryAction.tooltip} side="top">
                <span className="flex min-w-0 flex-1">
                  <button
                    type="button"
                    disabled={primaryAction.disabled}
                    onClick={primaryAction.onClick}
                    className={`flex-1 h-6 flex items-center justify-center gap-1.5 rounded-l-md border border-white/[0.12] text-[11px] font-medium transition-colors ${
                      primaryAction.kind === 'commit' && !primaryAction.disabled
                        ? 'bg-[#f4f4f5] hover:bg-white text-[#09090b] font-semibold cursor-pointer'
                        : primaryAction.disabled
                          ? 'bg-[#18181b] text-[#73737a] opacity-55 cursor-not-allowed'
                          : 'bg-[#1c1c1e] hover:bg-white/[0.08] text-[#f0f0f0] cursor-pointer'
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
                disabled={!!busyAction}
                onClick={() => setSplitMenuOpen((v) => !v)}
                className={`h-6 px-1.5 rounded-r-md bg-[#1c1c1e] hover:bg-white/[0.08] border border-l-0 border-white/[0.12] text-[#acacac] hover:text-[#f0f0f0] cursor-pointer ${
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
                  <div className="absolute right-0 top-7 z-40 w-52 rounded-[10px] p-[5px] tako-menu text-xs text-[#e4e4e7] space-y-0.5">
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
              <div
                className={`px-2.5 py-1.5 rounded-md text-[11px] border ${
                  feedback.kind === 'ok'
                    ? 'bg-emerald-500/10 border-emerald-500/20 text-emerald-300'
                    : 'bg-rose-500/10 border-rose-500/20 text-rose-300'
                }`}
              >
                {feedback.text}
              </div>
            )}
          </div>
        )}

        {!cwd && (
          <div className="text-xs text-[#73737a] text-center py-8 px-3">
            {t('inspector.selectWorkspaceGitHint', 'Select a Git workspace to view changes.')}
          </div>
        )}
        {cwd && st && !st.is_git && (
          <div className="text-xs text-[#73737a] text-center py-8 px-3">
            {t('inspector.notGitRepoDesc', 'This folder is not a Git repository.')}
          </div>
        )}
        {cwd && st?.is_git && totalChanges === 0 && (
          <div className="text-xs text-[#73737a] text-center py-8 px-3 flex flex-col items-center gap-1.5">
            <CheckCircle2 className="w-5 h-5 text-emerald-500/70" />
            <span>{t('inspector.workingTreeClean', 'Working tree clean.')}</span>
          </div>
        )}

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
                    className={`size-3.5 shrink-0 text-[#a1a1aa] transition-transform ${stagedCollapsed ? '-rotate-90' : ''}`}
                  />
                  <span className="text-[11px] font-semibold uppercase tracking-wider text-[#a1a1aa] group-hover/section:text-[#f4f4f5] truncate">
                    {t('inspector.stagedChanges', 'STAGED CHANGES')}
                  </span>
                  <span className="shrink-0 text-[10.5px] font-medium tabular-nums text-[#8a8a90]">
                    {stagedList.length}
                  </span>
                </button>
                <div className="ml-auto flex shrink-0 items-center gap-1">
                  <TakoTooltip content={t('inspector.unstageAll', 'Unstage all')} side="top">
                    <button
                      type="button"
                      onClick={() => runAction('unstage-all', () => api.workspaceGitUnstage(cwd, undefined, true))}
                      className="p-1 rounded hover:bg-white/[0.08] text-[#a1a1aa] hover:text-[#f4f4f5] cursor-pointer"
                    >
                      <Minus className="size-3.5" />
                    </button>
                  </TakoTooltip>
                  <button
                    type="button"
                    onClick={() => setDiffTarget({ path: '', staged: true, untracked: false })}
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
                    className={`size-3.5 shrink-0 text-[#a1a1aa] transition-transform ${changesCollapsed ? '-rotate-90' : ''}`}
                  />
                  <span className="text-[11px] font-semibold uppercase tracking-wider text-[#a1a1aa] group-hover/section:text-[#f4f4f5] truncate">
                    {t('inspector.changes', 'CHANGES')}
                  </span>
                  <span className="shrink-0 text-[10.5px] font-medium tabular-nums text-[#8a8a90]">
                    {unstagedCombined.length}
                  </span>
                </button>
                <div className="ml-auto flex shrink-0 items-center gap-1">
                  <TakoTooltip content={t('inspector.discardAllTitle', 'Discard all changes')} side="top">
                    <button
                      type="button"
                      onClick={handleDiscardAllUnstaged}
                      className="p-1 rounded hover:bg-white/[0.08] text-[#a1a1aa] hover:text-[#f4f4f5] cursor-pointer"
                    >
                      <Undo2 className="size-3.5" />
                    </button>
                  </TakoTooltip>
                  <TakoTooltip content={t('inspector.stageAll', 'Stage all')} side="top">
                    <button
                      type="button"
                      onClick={() => runAction('stage-all', () => api.workspaceGitStage(cwd, undefined, true))}
                      className="p-1 rounded hover:bg-white/[0.08] text-[#a1a1aa] hover:text-[#f4f4f5] cursor-pointer"
                    >
                      <Plus className="size-3.5" />
                    </button>
                  </TakoTooltip>
                  <button
                    type="button"
                    onClick={() => setDiffTarget({ path: '', staged: false, untracked: false })}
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
      </div>

      {cwd && diffTarget && (
        <DiffViewerModal
          cwd={cwd}
          filePath={diffTarget.path}
          staged={diffTarget.staged}
          untracked={diffTarget.untracked}
          onClose={() => setDiffTarget(null)}
        />
      )}
    </div>
  );
};

/* ============================================================================
 * 3. PULL REQUESTS & CI CHECKS PANEL (TAB 4)
 * ============================================================================ */

const ChecksPanel: React.FC<{
  cwd?: string;
  workspaceTabs: TerminalInfo[];
  onSelectTab: (tabId: string) => void;
}> = ({ cwd }) => {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const prQ = useQuery({
    queryKey: ['workspace-pr', cwd],
    queryFn: () => api.workspacePR(cwd),
    enabled: !!cwd,
    refetchInterval: 15000,
  });

  const data = prQ.data;
  const [prTitle, setPrTitle] = useState('');
  const [prBody, setPrBody] = useState('');
  const [prDraft, setPrDraft] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionSuccess, setActionSuccess] = useState<string | null>(null);

  const defaultPrTitle = useMemo(() => {
    if (data?.recent_commits?.[0]?.subject) return data.recent_commits[0].subject;
    if (data?.branch) {
      return data.branch
        .replace(/^(feat|fix|chore|refactor|docs|test)[/-]/i, '')
        .replace(/[-_/]+/g, ' ')
        .trim();
    }
    return '';
  }, [data?.recent_commits, data?.branch]);

  const effectiveTitle = prTitle || defaultPrTitle;

  const handleCreatePR = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!cwd || !effectiveTitle.trim()) return;
    setSubmitting(true);
    setActionError(null);
    setActionSuccess(null);
    try {
      const res = await api.workspacePRCreate({
        cwd,
        title: effectiveTitle.trim(),
        body: prBody.trim(),
        base: data?.default_branch,
        draft: prDraft,
      });
      setPrTitle('');
      setPrBody('');
      setActionSuccess(res.url ? 'Pull request created' : 'Pull request created');
      await prQ.refetch();
      qc.invalidateQueries({ queryKey: ['workspace-git-status', cwd] });
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  const handleMergePR = async () => {
    if (!cwd || !data?.pr) return;
    const ok = await showConfirm({
      title: t('inspector.mergePrConfirmTitle', 'Squash & Merge Pull Request #{{num}}?', { num: data.pr.number }),
      description: data.pr.title,
      confirmLabel: t('inspector.mergePrBtn', 'Squash & Merge'),
    });
    if (!ok) return;
    setSubmitting(true);
    setActionError(null);
    setActionSuccess(null);
    try {
      await api.workspacePRMerge(cwd, 'squash');
      setActionSuccess(t('inspector.prMergedSuccess', 'Pull request merged.'));
      await prQ.refetch();
      qc.invalidateQueries({ queryKey: ['workspace-git-status', cwd] });
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  const handlePublishBranch = async () => {
    if (!cwd) return;
    setSubmitting(true);
    setActionError(null);
    try {
      await api.workspaceGitSync(cwd, 'publish');
      await prQ.refetch();
      qc.invalidateQueries({ queryKey: ['workspace-git-status', cwd] });
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  if (!cwd) {
    return (
      <div className="flex flex-col h-full bg-[#141416] select-none px-4 pt-6">
        <div className="text-[13px] font-semibold text-[#f4f4f5]">
          {t('inspector.prNoWorkspaceTitle', 'No workspace selected')}
        </div>
        <div className="mt-1.5 text-[12px] leading-[1.45] text-[#8a8a90]">
          {t('inspector.prNoWorkspaceDesc', 'Select a Git workspace to view pull requests and CI checks.')}
        </div>
      </div>
    );
  }

  if (prQ.isLoading && !data) {
    return (
      <div className="flex flex-col h-full bg-[#141416] select-none items-center justify-center gap-2 text-[#8a8a90] text-xs">
        <Loader2 className="w-4 h-4 animate-spin" />
        <span>{t('inspector.loadingChecks', 'Checking pull request status...')}</span>
      </div>
    );
  }

  if (data && !data.is_git) {
    return (
      <div className="flex flex-col h-full bg-[#141416] select-none px-4 pt-6">
        <div className="text-[13px] font-semibold text-[#f4f4f5]">
          {t('inspector.prNotGitTitle', 'Not a Git repository')}
        </div>
        <div className="mt-1.5 text-[12px] leading-[1.45] text-[#8a8a90]">
          {t('inspector.prNotGitDesc', 'Initialize a Git repository to create pull requests and track CI checks.')}
        </div>
      </div>
    );
  }

  if (data?.is_default_branch) {
    return (
      <div className="flex flex-col h-full bg-[#141416] select-none px-4 pt-6">
        <div className="text-[13px] font-semibold text-[#f4f4f5]">
          {t('inspector.onDefaultBranchTitle', 'On the default branch')}
        </div>
        <div className="mt-1.5 text-[12px] leading-[1.45] text-[#8a8a90]">
          {t(
            'inspector.onDefaultBranchDesc',
            'Switch to a feature branch before creating a pull request.',
          )}
        </div>
      </div>
    );
  }

  const pr = data?.pr;
  const checks = pr?.checks ?? [];
  const passedChecks = checks.filter((c) => c.conclusion === 'SUCCESS').length;
  const failedChecks = checks.filter(
    (c) => c.conclusion === 'FAILURE' || c.conclusion === 'TIMED_OUT' || c.conclusion === 'CANCELLED',
  ).length;
  const pendingChecks = checks.length - passedChecks - failedChecks;

  const prStateBadge = (state: string, isDraft: boolean) => {
    if (isDraft) return 'bg-white/[0.08] text-[#a1a1aa] border-white/[0.1]';
    if (state === 'MERGED') return 'bg-purple-500/15 text-purple-300 border-purple-500/25';
    if (state === 'CLOSED') return 'bg-rose-500/15 text-rose-300 border-rose-500/25';
    return 'bg-emerald-500/15 text-emerald-300 border-emerald-500/25';
  };

  return (
    <div className="flex flex-col h-full bg-[#141416] select-none">
      {/* Header */}
      <div className="px-3 py-2.5 border-b border-white/[0.06] flex items-center justify-between gap-2 shrink-0">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-[#f4f4f5]">
            <GitPullRequestArrow className="w-3.5 h-3.5 text-[#a1a1aa] shrink-0" />
            <span className="truncate">{pr ? `PR #${pr.number}` : t('inspector.pullRequest', 'Pull Request')}</span>
          </div>
          {data?.branch && (
            <div className="text-[10.5px] text-[#73737a] truncate font-mono mt-0.5">
              {data.branch} → {data.default_branch}
            </div>
          )}
        </div>
        <div className="flex items-center gap-0.5 shrink-0">
          {(pr?.url || data?.compare_url) && (
            <TakoTooltip content={t('inspector.openOnGitHub', 'Open on GitHub')}>
              <a
                href={pr?.url || data?.compare_url}
                target="_blank"
                rel="noreferrer"
                className="p-1.5 rounded-md text-[#8a8a90] hover:text-[#f0f0f0] hover:bg-white/[0.06] cursor-pointer"
              >
                <ExternalLink className="w-3.5 h-3.5" />
              </a>
            </TakoTooltip>
          )}
          <TakoTooltip content={t('common.refresh', 'Refresh')}>
            <button
              type="button"
              onClick={() => prQ.refetch()}
              className="p-1.5 rounded-md text-[#8a8a90] hover:text-[#f0f0f0] hover:bg-white/[0.06] cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${prQ.isFetching ? 'animate-spin text-[#f0f0f0]' : ''}`} />
            </button>
          </TakoTooltip>
        </div>
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto p-3 space-y-3.5">
        {actionError && (
          <div className="px-2.5 py-2 rounded-lg bg-rose-500/10 border border-rose-500/25 text-[11.5px] text-rose-300 flex items-start gap-2">
            <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
            <span className="break-words">{actionError}</span>
          </div>
        )}
        {actionSuccess && (
          <div className="px-2.5 py-2 rounded-lg bg-emerald-500/10 border border-emerald-500/25 text-[11.5px] text-emerald-300 flex items-center gap-2">
            <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
            <span>{actionSuccess}</span>
          </div>
        )}

        {pr ? (
          <>
            {/* Active PR Summary Card */}
            <div className="p-2.5 rounded-lg bg-[#101012] border border-white/[0.07] space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span
                  className={`inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-semibold uppercase tracking-wide border ${prStateBadge(
                    pr.state,
                    pr.is_draft,
                  )}`}
                >
                  {pr.is_draft ? 'Draft' : pr.state}
                </span>
                <span className="text-[11px] font-mono text-[#8a8a90]">
                  <span className="text-emerald-400">+{pr.additions}</span>{' '}
                  <span className="text-rose-400">-{pr.deletions}</span>
                  {pr.changed_files > 0 && ` · ${pr.changed_files}f`}
                </span>
              </div>
              <a
                href={pr.url}
                target="_blank"
                rel="noreferrer"
                className="block text-[12.5px] font-semibold text-[#f4f4f5] hover:underline leading-snug"
              >
                {pr.title}
              </a>
              <div className="flex flex-wrap items-center gap-1.5 text-[10.5px]">
                {pr.review_decision === 'APPROVED' && (
                  <span className="px-1.5 py-0.5 rounded bg-emerald-500/10 text-emerald-300 border border-emerald-500/20">
                    Approved
                  </span>
                )}
                {pr.review_decision === 'CHANGES_REQUESTED' && (
                  <span className="px-1.5 py-0.5 rounded bg-rose-500/10 text-rose-300 border border-rose-500/20">
                    Changes requested
                  </span>
                )}
                {pr.review_decision === 'REVIEW_REQUIRED' && (
                  <span className="px-1.5 py-0.5 rounded bg-amber-500/10 text-amber-300 border border-amber-500/20">
                    Review required
                  </span>
                )}
                {pr.mergeable === 'CONFLICTING' && (
                  <span className="px-1.5 py-0.5 rounded bg-rose-500/10 text-rose-300 border border-rose-500/20">
                    Merge conflicts
                  </span>
                )}
              </div>
            </div>

            {/* CI Checks List */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-[10.5px] font-semibold uppercase tracking-wider text-[#8a8a90]">
                <span>{t('inspector.ciChecks', 'Checks')} ({checks.length})</span>
                {checks.length > 0 && (
                  <span className="font-mono text-[10px] normal-case">
                    {failedChecks > 0
                      ? `${failedChecks} failed`
                      : pendingChecks > 0
                        ? `${pendingChecks} running`
                        : `${passedChecks} passed`}
                  </span>
                )}
              </div>
              {checks.length === 0 ? (
                <div className="text-[11.5px] text-[#73737a] px-2.5 py-2 rounded-lg bg-[#101012] border border-white/[0.06]">
                  {t('inspector.noCiChecks', 'No CI checks reported for this pull request.')}
                </div>
              ) : (
                <div className="space-y-1">
                  {checks.map((chk, idx) => {
                    const isPass = chk.conclusion === 'SUCCESS';
                    const isFail =
                      chk.conclusion === 'FAILURE' ||
                      chk.conclusion === 'TIMED_OUT' ||
                      chk.conclusion === 'CANCELLED';
                    const rowContent = (
                      <div className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-[#101012] hover:bg-white/[0.06] border border-white/[0.06] transition-colors">
                        <div className="flex items-center gap-2 min-w-0">
                          {isPass ? (
                            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                          ) : isFail ? (
                            <XCircle className="w-3.5 h-3.5 text-rose-400 shrink-0" />
                          ) : (
                            <Loader2 className="w-3.5 h-3.5 text-amber-400 animate-spin shrink-0" />
                          )}
                          <div className="min-w-0">
                            <div className="text-xs text-[#e4e4e7] truncate">{chk.name}</div>
                            {chk.workflow && (
                              <div className="text-[10px] text-[#73737a] truncate">{chk.workflow}</div>
                            )}
                          </div>
                        </div>
                        {chk.details_url && <ExternalLink className="w-3 h-3 text-[#73737a] shrink-0" />}
                      </div>
                    );
                    return chk.details_url ? (
                      <a key={`${chk.name}-${idx}`} href={chk.details_url} target="_blank" rel="noreferrer" className="block">
                        {rowContent}
                      </a>
                    ) : (
                      <div key={`${chk.name}-${idx}`}>{rowContent}</div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* PR Actions */}
            {pr.state === 'OPEN' && !pr.is_draft && (
              <div className="pt-1 flex flex-col gap-1.5">
                <button
                  type="button"
                  disabled={submitting || pr.mergeable === 'CONFLICTING'}
                  onClick={handleMergePR}
                  className="w-full flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#f4f4f5] hover:bg-white text-[#111113] disabled:opacity-45 text-xs font-semibold cursor-pointer transition-colors"
                >
                  <GitMerge className="w-3.5 h-3.5" />
                  <span>{submitting ? 'Merging...' : t('inspector.mergePrBtn', 'Squash & Merge')}</span>
                </button>
              </div>
            )}
          </>
        ) : (
          /* Feature branch with NO Pull Request yet */
          <div className="space-y-3">
            <div className="p-2.5 rounded-lg bg-[#101012] border border-white/[0.06] space-y-1">
              <div className="text-xs font-medium text-[#e4e4e7]">
                {t('inspector.noPrYet', 'No pull request for this branch yet')}
              </div>
              <div className="text-[11px] text-[#8a8a90]">
                {data && data.ahead_of_default > 0
                  ? `${data.ahead_of_default} commit${data.ahead_of_default === 1 ? '' : 's'} ahead of ${data.default_branch}`
                  : `Up to date with ${data?.default_branch ?? 'main'}`}
                {data && data.dirty_count > 0 ? ` · ${data.dirty_count} uncommitted` : ''}
              </div>
            </div>

            {data?.gh_installed && data.gh_authenticated ? (
              <form onSubmit={handleCreatePR} className="space-y-2">
                <div>
                  <label className="block text-[10.5px] font-medium text-[#8a8a90] mb-1">
                    {t('inspector.prTitleLabel', 'Title')}
                  </label>
                  <input
                    type="text"
                    value={effectiveTitle}
                    onChange={(e) => setPrTitle(e.target.value)}
                    placeholder="Pull request title..."
                    className="w-full px-2.5 py-1.5 rounded-lg bg-[#101012] border border-white/[0.1] focus:border-white/[0.25] outline-none text-xs text-[#f4f4f5] placeholder:text-[#63636a]"
                  />
                </div>
                <div>
                  <label className="block text-[10.5px] font-medium text-[#8a8a90] mb-1">
                    {t('inspector.prBodyLabel', 'Description')}
                  </label>
                  <textarea
                    rows={4}
                    value={prBody}
                    onChange={(e) => setPrBody(e.target.value)}
                    placeholder="Summary of changes..."
                    className="w-full px-2.5 py-1.5 rounded-lg bg-[#101012] border border-white/[0.1] focus:border-white/[0.25] outline-none text-xs text-[#f4f4f5] placeholder:text-[#63636a] resize-y"
                  />
                </div>
                <label className="flex items-center gap-2 text-xs text-[#a1a1aa] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={prDraft}
                    onChange={(e) => setPrDraft(e.target.checked)}
                    className="rounded border-white/20 bg-[#101012]"
                  />
                  <span>{t('inspector.prDraftLabel', 'Create as draft pull request')}</span>
                </label>
                <button
                  type="submit"
                  disabled={submitting || !effectiveTitle.trim()}
                  className="w-full flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#f4f4f5] hover:bg-white text-[#111113] disabled:opacity-45 text-xs font-semibold cursor-pointer transition-colors"
                >
                  <GitPullRequestArrow className="w-3.5 h-3.5" />
                  <span>{submitting ? 'Creating...' : t('inspector.createPrBtn', 'Create Pull Request')}</span>
                </button>
              </form>
            ) : (
              <div className="space-y-2">
                {!data?.upstream && (
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={handlePublishBranch}
                    className="w-full flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg bg-white/[0.08] hover:bg-white/[0.13] border border-white/[0.1] text-[#f4f4f5] disabled:opacity-45 text-xs font-medium cursor-pointer transition-colors"
                  >
                    <CloudUpload className="w-3.5 h-3.5" />
                    <span>{submitting ? 'Publishing...' : t('inspector.publishBranch', 'Publish Branch')}</span>
                  </button>
                )}
                {data?.compare_url && (
                  <a
                    href={data.compare_url}
                    target="_blank"
                    rel="noreferrer"
                    className="w-full flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#f4f4f5] hover:bg-white text-[#111113] text-xs font-semibold cursor-pointer transition-colors"
                  >
                    <GitPullRequestArrow className="w-3.5 h-3.5" />
                    <span>{t('inspector.createPrOnGitHub', 'Create Pull Request on GitHub')}</span>
                    <ExternalLink className="w-3 h-3" />
                  </a>
                )}
                <div className="text-[11px] leading-relaxed text-[#73737a] px-0.5">
                  {data?.gh_error
                    ? data.gh_error
                    : t(
                        'inspector.ghCliHint',
                        'Install GitHub CLI (gh) and run "gh auth login" to view live CI checks and merge pull requests inside Tako.',
                      )}
                </div>
              </div>
            )}

            {/* Branch Commits Preview */}
            {data && data.recent_commits.length > 0 && (
              <div className="space-y-1.5 pt-1">
                <div className="text-[10.5px] font-semibold uppercase tracking-wider text-[#8a8a90]">
                  {t('inspector.branchCommits', 'Commits on branch')} ({data.recent_commits.length})
                </div>
                <div className="space-y-1">
                  {data.recent_commits.map((c) => (
                    <div
                      key={c.hash}
                      className="px-2.5 py-1.5 rounded-lg bg-[#101012] border border-white/[0.06] space-y-0.5"
                    >
                      <div className="flex items-center gap-1.5 text-xs text-[#e4e4e7]">
                        <GitCommitHorizontal className="w-3.5 h-3.5 text-[#73737a] shrink-0" />
                        <span className="truncate font-medium">{c.subject}</span>
                      </div>
                      <div className="flex items-center justify-between text-[10px] text-[#73737a] pl-5 font-mono">
                        <span>{c.hash}</span>
                        <span>{c.rel_time}</span>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
      </div>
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
  onSelectTab: (tabId: string) => void;
  onJumpToWorkspace?: (projectId?: string, cwd?: string) => void;
  onRequestResume: (sessionId: string) => void;
}

export const RightInspectorSidebar: React.FC<RightInspectorSidebarProps> = ({
  activeProjectId,
  activeWorktreePath,
  workspaceTabs,
  onSelectTab,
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
    <div className="flex-1 min-h-0 flex flex-col bg-[#141416]">
      {/* Top Activity Bar (4 sortable icon tabs + crisp bottom active indicator) */}
      <div className="h-[36px] min-h-[36px] shrink-0 flex items-center px-1.5 border-b border-white/[0.07] bg-[#141416] select-none">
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
                    ? 'text-[#f4f4f5]'
                    : 'text-[#8a8a90]/75 hover:text-[#d4d4d8]'
                } ${draggingTab === id ? 'opacity-40' : ''}`}
              >
                {meta.icon}
                {meta.badge !== undefined && (
                  <span className="absolute top-1 right-0.5 min-w-[14px] h-[14px] px-1 rounded-full bg-white/[0.14] text-[#f4f4f5] text-[9px] font-semibold flex items-center justify-center leading-none">
                    {meta.badge > 99 ? '99+' : meta.badge}
                  </span>
                )}
                {isActive && (
                  <span className="absolute bottom-0 left-2 right-2 h-[2px] rounded-full bg-[#f4f4f5]" />
                )}
              </button>
            </TakoTooltip>
          );
        })}
      </div>

      {/* Active Tab Panel */}
      <div className="flex-1 min-h-0 flex flex-col">
        {activeTab === 'explorer' && <FileExplorerPanel cwd={activeWorktreePath} />}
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
          />
        )}
        {activeTab === 'checks' && (
          <ChecksPanel
            cwd={activeWorktreePath}
            workspaceTabs={workspaceTabs}
            onSelectTab={onSelectTab}
          />
        )}
      </div>
    </div>
  );
};
