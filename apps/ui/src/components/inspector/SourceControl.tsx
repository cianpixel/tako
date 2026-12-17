import { RetainedOverlay, ModalSurface } from '../overlays/RadixOverlays';
import { useInspectorActive } from './InspectorActivity';
import {warmEditorOnIntent,cancelEditorPrewarm} from '../../utils/editorPrewarm';
import {useDocumentVisible} from '../../hooks/useDocumentVisible';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { useVirtualizer } from '@tanstack/react-virtual';
import {
  AlertTriangle,
  ArrowDownToLine,
  ArrowUpFromLine,
  Check,
  ChevronDown,
  Copy,
  ExternalLink,
  Eye,
  FileText,
  Folder,
  FolderOpen,
  GitBranch,
  GitPullRequestArrow,
  Loader2,
  Minus,
  Plus,
  RefreshCw,
  Trash,
  Undo2,
  X,
} from 'lucide-react';
import { api, type GitActionResponse, type GitHistoryCommit, type GitStatusResponse, type WorkspaceDiffTarget } from '../../api/client';
import { useTranslation } from '../../i18n';
import { pathsMatch } from '../../utils/workspaceNames';
import { copyTextToClipboard } from '../../utils/clipboard';
import { canRevealLocalFile, fileManagerRevealLabel } from '../../utils/localFileReveal';
import { showConfirm, showPrompt } from '../AppDialog';
import { ExplorerContextMenu, type ExplorerMenuItem, type ExplorerMenuTarget } from './ExplorerContextMenu';
import { SourceControlBranchPicker } from './SourceControlBranchPicker';
import { SourceControlComposer } from './SourceControlComposer';
import { SourceControlFileIcon } from './SourceControlFileIcon';
import { SourceControlHistory } from './SourceControlHistory';
import { SourceControlOperationRow } from './SourceControlOperationRow';
import { SourceControlScopeBar } from './SourceControlScopeBar';
import {
  dedupeFileCount,
  formatRefLabel,
  shouldShowSectionBulkActions,
} from './sourceControlLogic';
import {
  hydrateSourceControlStatus,
  runSourceControlAction,
  setSourceControlState,
  useSourceControlField,
} from './sourceControlState';
import { projectSourceRows, type ChangeArea, type SourceEntry, type SourceRow } from './sourceControlTree';

export type ActiveOpenDiffInfo = {
  cwd: string;
  filePath: string;
  mode: 'edit' | 'diff' | 'combined-diff' | 'git-graph';
  diffSource?: 'unstaged' | 'staged' | 'untracked' | 'committed' | 'all';
  commit?: string;
};

export type SourceControlPanelProps = {
  cwd?: string;
  activeOpenFile?: ActiveOpenDiffInfo | null;
  onOpenDiff?: (cwd: string, target: WorkspaceDiffTarget, opts?: { preview?: boolean; splitRight?: boolean }) => void;
  onOpenFile?: (cwd: string, path: string, opts?: { preview?: boolean }) => void;
  onOpenGitGraph?: (cwd: string) => void;
  onRevealInExplorer?: (path: string) => void;
  onBeforeDiscard?: (cwd: string, paths: string[]) => void | Promise<void>;
  onOpenPullRequests?: () => void;
  onJumpToWorktree?: (worktreePath: string) => void;
};

const DRAG_MIME = 'application/x-tako-files';
const TREE_INDENT_PX = 12;
const TREE_DIRECTORY_PADDING_PX = 8;
const TREE_FILE_PADDING_PX = 20;

// Exact Orca row hover action overlay (row-layout.ts)
const ROW_ACTION_OVERLAY_CLASS =
  'absolute right-0 top-0 bottom-0 flex shrink-0 items-center gap-1.5 bg-[#404040] pr-3 pl-2 opacity-0 pointer-events-none transition-opacity group-hover:opacity-100 group-hover:pointer-events-auto focus-within:opacity-100 focus-within:pointer-events-auto [@media(hover:none)]:opacity-100 [@media(hover:none)]:pointer-events-auto';

const ROW_ACTION_BTN_CLASS =
  'inline-flex size-6 items-center justify-center rounded-md text-[#acacac] transition-colors hover:bg-[#0a0a0a]/70 hover:text-[#f0f0f0] disabled:opacity-50 disabled:cursor-not-allowed';

const areaLabels: Record<ChangeArea, [string, string]> = {
  conflicts: ['sc.conflicts', 'Conflicts'],
  staged: ['inspector.stagedChanges', 'Staged Changes'],
  changes: ['inspector.changes', 'Changes'],
  branch: ['inspector.committedOnBranch', 'Committed on Branch'],
};
const parentPath = (path: string) => (path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '');
const fileName = (path: string) => path.split('/').pop() || path;

// Exact Orca dark git decoration palette (main.css lines 623-628)
function resolveStatusColor(area: ChangeArea, entry?: SourceEntry): string {
  if (area === 'conflicts') return 'var(--git-decoration-modified)';
  if (!entry) return 'var(--git-decoration-modified)';
  if (entry.untracked || entry.status === '?') return 'var(--git-decoration-untracked)';
  switch (entry.status) {
    case 'A':
      return 'var(--git-decoration-added)';
    case 'D':
      return 'var(--git-decoration-deleted)';
    case 'R':
      return 'var(--git-decoration-renamed)';
    case 'C':
      return 'var(--git-decoration-copied)';
    default:
      return 'var(--git-decoration-modified)';
  }
}

type RowActions = {
  toggle: (row: SourceRow) => void;
  select: (row: SourceRow, event: React.MouseEvent) => void;
  open: (entry: SourceEntry, permanent?: boolean, split?: boolean) => void;
  stage: (entries: SourceEntry[]) => void;
  unstage: (entries: SourceEntry[]) => void;
  discard: (entries: SourceEntry[]) => void;
  resolveConflict: (entry: SourceEntry, resolution: 'ours' | 'theirs' | 'resolved' | 'delete') => void;
  menu: (row: SourceRow, event: React.MouseEvent<HTMLElement>) => void;
  expandModule: (entry: SourceEntry) => void;
  moduleExpanded: (key: string) => boolean;
  viewAll: (row: SourceRow) => void;
  dragStart: (entry: SourceEntry, event: React.DragEvent) => void;
};

function matchesActiveOpenFile(entry: SourceEntry, active?: ActiveOpenDiffInfo | null): boolean {
  if (!active || !active.filePath || active.mode === 'combined-diff' || active.mode === 'git-graph') return false;
  if (!pathsMatch(entry.cwd, active.cwd) || entry.path !== active.filePath) return false;
  if (active.mode === 'edit') return true;
  if (entry.area === 'staged') return active.diffSource === 'staged';
  if (entry.area === 'branch') {
    if (entry.commit && active.commit) return entry.commit === active.commit;
    return active.diffSource === 'committed';
  }
  if (entry.untracked) return active.diffSource === 'untracked';
  return active.diffSource === 'unstaged' || active.diffSource === 'all';
}

const ChangeRow = React.memo(function ChangeRow({
  row,
  view,
  selected,
  isOpenFile,
  focused,
  busy,
  allowBulkActions,
  actions,
}: {
  row: SourceRow;
  view: 'list' | 'tree';
  selected: boolean;
  isOpenFile: boolean;
  focused: boolean;
  busy: boolean;
  allowBulkActions: boolean;
  actions: RowActions;
}) {
  const { t } = useTranslation();
  const { entry, area } = row;

  if (row.kind === 'note') {
    return (
      <div
        role="status"
        className="flex h-6 items-center truncate pr-3 text-xs text-[#acacac]"
        style={{ paddingLeft: row.depth * TREE_INDENT_PX + TREE_FILE_PADDING_PX }}
      >
        {row.path}
      </div>
    );
  }

  const readOnly = area === 'branch' || area === 'conflicts';
  const actionEntries = row.entries.filter(item => !item.submodule || row.kind === 'file');

  // Exact Orca SectionHeader (listing/section-header.tsx)
  if (row.kind === 'section') {
    return (
      <div className="pl-1 pr-3 pt-3 pb-1">
        <div
          role="treeitem"
          aria-level={1}
          aria-expanded={row.expanded}
          aria-selected={false}
          data-sc-key={row.key}
          data-area={area}
          data-focused={focused || undefined}
          onContextMenu={event => actions.menu(row, event)}
          className={`group/section flex items-center gap-x-1 rounded-md pr-1 transition-colors hover:bg-[#404040] hover:text-[#f0f0f0] ${
            focused ? 'ring-1 ring-inset ring-[#737373]' : ''
          }`}
        >
          <button
            type="button"
            onClick={() => actions.toggle(row)}
            aria-expanded={row.expanded}
            className="inline-flex h-auto min-h-6 min-w-0 flex-1 cursor-pointer items-center justify-start gap-1 rounded-md px-2 text-left outline-none"
          >
            <span className="min-w-0 flex-1 text-xs font-semibold uppercase tracking-wider text-[#f0f0f0]/70 group-hover/section:text-[#f0f0f0]">
              <span className="flex min-w-0 items-center gap-1">
                <span className="min-w-0 truncate">{t(...areaLabels[area])}</span>
                <span className="shrink-0 text-[11px] font-medium tabular-nums">
                  {row.entries.length}
                </span>
                <ChevronDown className={`size-3.5 shrink-0 transition-transform ${row.expanded ? '' : '-rotate-90'}`} />
              </span>
            </span>
          </button>

          <div className="ml-auto flex shrink-0 items-center justify-end">
            {allowBulkActions && area === 'changes' && actionEntries.some(e => !e.submodule) && (
              <button
                type="button"
                disabled={busy}
                title={t('sc.discardAll', 'Discard all')}
                aria-label={t('sc.discardAll', 'Discard all')}
                onClick={event => {
                  event.stopPropagation();
                  actions.discard(actionEntries.filter(e => !e.submodule));
                }}
                className={ROW_ACTION_BTN_CLASS}
              >
                <Undo2 className="size-3.5" />
              </button>
            )}
            {allowBulkActions && !readOnly && (
              <button
                type="button"
                disabled={busy || !actionEntries.length}
                title={area === 'staged' ? t('sc.unstageAll', 'Unstage all') : t('inspector.stageAll', 'Stage all')}
                aria-label={area === 'staged' ? t('sc.unstageAll', 'Unstage all') : t('inspector.stageAll', 'Stage all')}
                onClick={event => {
                  event.stopPropagation();
                  if (area === 'staged') actions.unstage(actionEntries);
                  else actions.stage(actionEntries);
                }}
                className={ROW_ACTION_BTN_CLASS}
              >
                {area === 'staged' ? <Minus className="size-3.5" /> : <Plus className="size-3.5" />}
              </button>
            )}
            {area !== 'conflicts' && (
              <button
                type="button"
                onClick={event => {
                  event.stopPropagation();
                  actions.viewAll(row);
                }}
                className="inline-flex h-6 cursor-pointer items-center rounded-md px-1.5 text-xs font-medium text-[#acacac] transition-colors hover:bg-[#404040]/50 hover:text-[#f0f0f0]"
              >
                {t('inspector.viewAll', 'View all')}
              </button>
            )}
          </div>
        </div>
      </div>
    );
  }

  // Exact Orca TreeDirectoryRow (listing/tree-directory-rows.tsx)
  if (row.kind === 'directory') {
    const canDirBulk = allowBulkActions && !readOnly && actionEntries.length > 0;
    return (
      <div
        role="treeitem"
        aria-level={row.depth + 2}
        aria-expanded={row.expanded}
        aria-selected={false}
        data-sc-key={row.key}
        data-area={area}
        data-focused={focused || undefined}
        onContextMenu={event => actions.menu(row, event)}
        className={`group relative flex h-6 w-full items-center gap-1 pr-3 py-1 text-xs text-[#acacac] transition-colors hover:bg-[#404040]/40 hover:text-[#f0f0f0] ${
          focused ? 'ring-1 ring-inset ring-[#737373]' : ''
        }`}
        style={{ paddingLeft: row.depth * TREE_INDENT_PX + TREE_DIRECTORY_PADDING_PX }}
      >
        <button
          type="button"
          onClick={() => actions.toggle(row)}
          aria-expanded={row.expanded}
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-1 text-left outline-none"
        >
          <ChevronDown
            className={`size-3 shrink-0 transition-transform ${row.expanded ? '' : '-rotate-90'}`}
          />
          {row.expanded ? (
            <FolderOpen className="size-3 shrink-0" />
          ) : (
            <Folder className="size-3 shrink-0" />
          )}
          <span className="min-w-0 flex-1 truncate">{fileName(row.path)}</span>
        </button>

        <span className="w-4 shrink-0 text-center text-[10px] font-bold tabular-nums text-[#acacac]/80">
          {row.entries.length}
        </span>

        {canDirBulk && (
          <div className={ROW_ACTION_OVERLAY_CLASS}>
            {area === 'changes' && actionEntries.some(e => !e.submodule) && (
              <button
                type="button"
                disabled={busy}
                title={t('sc.discardFolder', 'Discard folder')}
                aria-label={t('sc.discardFolder', 'Discard folder')}
                onClick={event => {
                  event.stopPropagation();
                  actions.discard(actionEntries.filter(e => !e.submodule));
                }}
                className={ROW_ACTION_BTN_CLASS}
              >
                <Undo2 className="size-3.5" />
              </button>
            )}
            <button
              type="button"
              disabled={busy}
              title={area === 'staged' ? t('sc.unstageFolder', 'Unstage folder') : t('sc.stageFolder', 'Stage folder')}
              aria-label={area === 'staged' ? t('sc.unstageFolder', 'Unstage folder') : t('sc.stageFolder', 'Stage folder')}
              onClick={event => {
                event.stopPropagation();
                if (area === 'staged') actions.unstage(actionEntries);
                else actions.stage(actionEntries);
              }}
              className={ROW_ACTION_BTN_CLASS}
            >
              {area === 'staged' ? <Minus className="size-3.5" /> : <Plus className="size-3.5" />}
            </button>
          </div>
        )}
      </div>
    );
  }

  // Exact Orca UncommittedEntryRow / BranchEntryRow (listing/uncommitted-entry-row.tsx)
  const color = resolveStatusColor(area, entry);
  const rowHighlightClass = isOpenFile
    ? 'bg-[#404040] hover:bg-[#404040]'
    : selected
      ? 'bg-[#404040]/60 hover:bg-[#404040]/60'
      : 'hover:bg-[#404040]/40';

  const discardTitle = entry?.untracked
    ? t('sc.deleteUntracked', 'Delete untracked file')
    : entry?.status === 'D'
      ? t('sc.restoreFile', 'Restore file')
      : t('inspector.discardBtn', 'Discard changes');
  const DiscardIcon = entry?.untracked ? Trash : Undo2;
  const dirHint = entry && view === 'list' ? parentPath(entry.path) : '';

  return (
    <div
      role="treeitem"
      aria-level={row.depth + 2}
      aria-expanded={entry?.submodule ? actions.moduleExpanded(entry.key) : undefined}
      aria-selected={selected || isOpenFile}
      data-sc-key={row.key}
      data-path={entry?.path}
      onPointerEnter={()=>{if(entry&&!entry.submodule)warmEditorOnIntent(entry.path,'diff');}}
      onPointerLeave={cancelEditorPrewarm}
      onFocus={()=>{if(entry&&!entry.submodule)warmEditorOnIntent(entry.path,'diff');}}
      data-area={area}
      data-current={isOpenFile ? 'true' : undefined}
      data-focused={focused || undefined}
      draggable={Boolean(entry && !entry.submodule && !(area === 'conflicts' && entry.status === 'D'))}
      onDragStart={event => entry && actions.dragStart(entry, event)}
      onClick={event => actions.select(row, event)}
      onDoubleClick={() => entry && !entry.submodule && actions.open(entry, true)}
      onContextMenu={event => actions.menu(row, event)}
      title={entry?.orig_path ? `${entry.orig_path} → ${entry.path}` : entry?.path || row.path}
      className={`group relative flex h-6 min-w-0 cursor-pointer items-center gap-1 pr-3 py-1 transition-colors ${rowHighlightClass} ${
        focused ? 'ring-1 ring-inset ring-[#737373]' : ''
      }`}
      style={{ paddingLeft: row.depth * TREE_INDENT_PX + TREE_FILE_PADDING_PX }}
    >
      {entry?.submodule && (
        <ChevronDown
          className={`size-3 shrink-0 text-[#acacac] transition-transform ${
            actions.moduleExpanded(entry.key) ? '' : '-rotate-90'
          }`}
        />
      )}

      {entry?.submodule ? (
        <GitBranch className="size-3.5 shrink-0 text-[#acacac]" />
      ) : entry ? (
        <SourceControlFileIcon path={entry.path} color={color} className="size-3.5 shrink-0" />
      ) : null}

      <div className="min-w-0 flex-1 text-xs">
        <span className="block min-w-0 truncate">
          <span className="text-[#f0f0f0]">{fileName(row.path)}</span>
          {dirHint && <span className="ml-1.5 text-[11px] text-[#acacac]">{dirHint}</span>}
          {entry?.submodule && (
            <span className="ml-1.5 text-[11px] text-[#acacac]">{t('sc.submodule', 'submodule')}</span>
          )}
        </span>
      </div>

      {entry && (
        <>
          {(Boolean(entry.additions) || Boolean(entry.deletions)) && (
            <span className="shrink-0 text-[10px] tabular-nums">
              {Boolean(entry.additions) && (
                <span style={{ color: 'var(--git-decoration-added)' }}>+{entry.additions}</span>
              )}
              {Boolean(entry.additions) && Boolean(entry.deletions) && <span> </span>}
              {Boolean(entry.deletions) && (
                <span style={{ color: 'var(--git-decoration-deleted)' }}>-{entry.deletions}</span>
              )}
            </span>
          )}
          <span className="w-4 shrink-0 text-center text-[10px] font-bold" style={{ color }}>
            {entry.conflict_kind || (entry.untracked ? 'U' : entry.status)}
          </span>
        </>
      )}

      {((!readOnly && actionEntries.length > 0) || (area === 'conflicts' && entry)) && (
        <div className={ROW_ACTION_OVERLAY_CLASS}>
          {area === 'conflicts' && entry && (
            <>
              <button
                type="button"
                disabled={busy}
                title={t('sc.acceptOurs', 'Accept current version')}
                aria-label={t('sc.acceptOurs', 'Accept current version')}
                onClick={event => {
                  event.stopPropagation();
                  actions.resolveConflict(entry, 'ours');
                }}
                className={ROW_ACTION_BTN_CLASS}
              >
                <ArrowUpFromLine className="size-3.5" />
              </button>
              <button
                type="button"
                disabled={busy}
                title={t('sc.acceptTheirs', 'Accept incoming version')}
                aria-label={t('sc.acceptTheirs', 'Accept incoming version')}
                onClick={event => {
                  event.stopPropagation();
                  actions.resolveConflict(entry, 'theirs');
                }}
                className={ROW_ACTION_BTN_CLASS}
              >
                <ArrowDownToLine className="size-3.5" />
              </button>
              <button
                type="button"
                disabled={busy}
                title={t('sc.markResolved', 'Mark resolved')}
                aria-label={t('sc.markResolved', 'Mark resolved')}
                onClick={event => {
                  event.stopPropagation();
                  actions.resolveConflict(entry, 'resolved');
                }}
                className={ROW_ACTION_BTN_CLASS}
              >
                <Check className="size-3.5" />
              </button>
            </>
          )}

          {area === 'changes' && !entry?.submodule && actionEntries.some(e => !e.submodule) && (
            <button
              type="button"
              disabled={busy}
              title={discardTitle}
              aria-label={discardTitle}
              onClick={event => {
                event.stopPropagation();
                actions.discard(actionEntries.filter(e => !e.submodule));
              }}
              className={ROW_ACTION_BTN_CLASS}
            >
              <DiscardIcon className="size-3.5" />
            </button>
          )}

          {!readOnly && (
            <button
              type="button"
              disabled={busy || !actionEntries.length}
              title={area === 'staged' ? t('inspector.unstage', 'Unstage') : t('inspector.stage', 'Stage')}
              aria-label={area === 'staged' ? t('inspector.unstage', 'Unstage') : t('inspector.stage', 'Stage')}
              onClick={event => {
                event.stopPropagation();
                if (area === 'staged') actions.unstage(actionEntries);
                else actions.stage(actionEntries);
              }}
              className={ROW_ACTION_BTN_CLASS}
            >
              {area === 'staged' ? <Minus className="size-3.5" /> : <Plus className="size-3.5" />}
            </button>
          )}
        </div>
      )}
    </div>
  );
});

export function SourceControl(props: SourceControlPanelProps) {
  const { t } = useTranslation();
  return props.cwd ? (
    <WorkspaceSourceControl key={props.cwd} {...props} cwd={props.cwd} />
  ) : (
    <p className="p-4 text-center text-xs text-[#acacac]">
      {t('inspector.selectWorkspaceGitHint', 'Select a Git workspace to view changes.')}
    </p>
  );
}

function WorkspaceSourceControl({
  cwd,
  activeOpenFile,
  onOpenDiff,
  onOpenFile,
  onOpenGitGraph,
  onRevealInExplorer,
  onBeforeDiscard,
  onOpenPullRequests,
  onJumpToWorktree,
}: SourceControlPanelProps & { cwd: string }) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const root = useRef<HTMLDivElement>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const listWrapperRef = useRef<HTMLDivElement>(null);
  const [listOffsetTop, setListOffsetTop] = useState(0);

  const busy = useSourceControlField(cwd, 'busy');
  const error = useSourceControlField(cwd, 'error');
  const notice = useSourceControlField(cwd, 'notice');
  const view = useSourceControlField(cwd, 'view');
  const base = useSourceControlField(cwd, 'base');
  const scope = useSourceControlField(cwd, 'scope');
  const pickedCommit = useSourceControlField(cwd, 'commit');
  const commitMeta = useSourceControlField(cwd, 'commitMeta');
  const collapsedPaths = useSourceControlField(cwd, 'collapsed');
  const selectedKeys = useSourceControlField(cwd, 'selected');
  const graphOpen = useSourceControlField(cwd, 'graph');

  const [filter, setFilter] = useState('');
  const [filterOpen, setFilterOpen] = useState(false);
  const [focused, setFocused] = useState('');
  const anchor = useRef('');
  const [entryMenu, setEntryMenu] = useState<{ target: ExplorerMenuTarget; row: SourceRow } | null>(null);
  const [modules, setModules] = useState<string[]>([]);
  const [fallback, setFallback] = useState<WorkspaceDiffTarget | null>(null);
  const [selectionMode, setSelectionMode] = useState(false);

  const visible=useDocumentVisible();
  const active = useInspectorActive();
  const statusQ = useQuery({
    enabled:visible,
    queryKey: ['workspace-git-status', cwd],
    queryFn: () => api.workspaceGitStatus(cwd),
    staleTime: 15_000,
    refetchInterval: active ? 60_000 : false,
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: true,
  });
  const status = statusQ.data;

  const compareQ = useQuery({
    queryKey: ['workspace-git-compare', cwd, scope === 'commit' ? pickedCommit : base, scope === 'commit'],
    queryFn: () => api.workspaceGitCompare(cwd, scope === 'commit' ? { commit: pickedCommit } : { base }),
    enabled: visible && Boolean(status?.is_git) && (scope !== 'commit' || Boolean(pickedCommit)),
    staleTime: 15_000,
  });

  const fileHistoryQ = useQuery({
    queryKey: ['workspace-file-history', cwd],
    queryFn: () => api.workspaceHistory(cwd),
    enabled: notice === 'discard',
    staleTime: 60_000,
  });

  const childQueries = useQueries({
    queries: modules.map(path => ({
      queryKey: ['workspace-git-status', `${cwd.replace(/[\\/]$/, '')}/${path}`],
      queryFn: () => api.workspaceGitStatus(`${cwd.replace(/[\\/]$/, '')}/${path}`),
      staleTime: 15_000,
    })),
  });

  const collapsed = useMemo(() => new Set(collapsedPaths), [collapsedPaths]);
  const selected = useMemo(() => new Set(selectedKeys), [selectedKeys]);
  const remote = Boolean(localStorage.getItem('tako_device_token'));
  const abs = (owner: string, path: string) => `${owner.replace(/[\\/]$/, '')}/${path}`;
  const modulePath = (entry: SourceEntry) => {
    const owner = entry.cwd.replace(/\\/g, '/').replace(/\/+$/, '');
    const workspace = cwd.replace(/\\/g, '/').replace(/\/+$/, '');
    return pathsMatch(owner, workspace) ? entry.path : owner.slice(workspace.length + 1) + '/' + entry.path;
  };

  const showError = (reason: unknown) =>
    setSourceControlState(cwd, { error: reason instanceof Error ? reason.message : String(reason) });
  const attempt = (fn: () => void | Promise<unknown>) => {
    Promise.resolve().then(fn).catch(showError);
  };
  const run = (label: string, fn: () => Promise<GitStatusResponse | GitActionResponse | void>, owner = cwd) =>
    runSourceControlAction(
      client,
      cwd,
      label,
      pathsMatch(owner, cwd)
        ? fn
        : async () => {
            const result = await fn();
            if (result) {
              const nextStatus = 'is_git' in result ? result : result.status;
              if (nextStatus) hydrateSourceControlStatus(client, owner, nextStatus);
              if ('history' in result && result.history) client.setQueryData(['workspace-file-history', owner], result.history);
              if ('warning' in result && result.warning) showError(result.warning);
            }
            await client.invalidateQueries({ queryKey: ['workspace-git-status', owner] });
          },
    );

  const refresh = () => {
    for (const key of [
      'workspace-git-status',
      'workspace-git-compare',
      'workspace-git-history',
      'workspace-git-branch-commits',
      'workspace-git-branches',
    ]) {
      void client.invalidateQueries({ queryKey: [key, cwd] }, { cancelRefetch: false });
    }
  };

  useEffect(() => {
    if(!visible || !active)return;
    const renew = () => {
      if (document.visibilityState === 'visible') {
        void api.workspaceWatch(cwd).catch(() => {});
        for (const path of modules) void api.workspaceWatch(abs(cwd, path)).catch(() => {});
      }
    };
    renew();
    void client.refetchQueries({queryKey:['workspace-git-status',cwd],exact:true,type:'active',stale:true},{cancelRefetch:false});
    void client.refetchQueries({queryKey:['workspace-git-compare',cwd],type:'active',stale:true},{cancelRefetch:false});
    const interval = setInterval(renew, 60_000);
    document.addEventListener('visibilitychange', renew);
    return () => {
      clearInterval(interval);
      document.removeEventListener('visibilitychange', renew);
    };
  }, [cwd, modules, visible, active]);

  useEffect(() => {
    const measure = () => {
      if (listWrapperRef.current) {
        setListOffsetTop(listWrapperRef.current.offsetTop);
      }
    };
    measure();
    const ro = new ResizeObserver(measure);
    if (scroll.current) ro.observe(scroll.current);
    if (listWrapperRef.current?.parentElement) ro.observe(listWrapperRef.current.parentElement);
    return () => ro.disconnect();
  }, [status?.is_git, status?.operation, notice, error, scope, filterOpen]);

  const unfilteredAllSections = useMemo(() => {
    const make = (items: GitStatusResponse['staged'] | undefined, area: ChangeArea, owner = cwd, untracked = false): SourceEntry[] =>
      (items ?? []).map(entry => ({
        ...entry,
        cwd: owner,
        area,
        key: `${owner}:${area}:${entry.path}`,
        untracked,
        originalPath: entry.orig_path,
      }));
    const conflicts = make(status?.conflicts, 'conflicts');
    const staged = make(status?.staged, 'staged');
    const changes = [...make(status?.unstaged, 'changes'), ...make(status?.untracked, 'changes', cwd, true)];
    const branch = make(compareQ.data?.files, 'branch').map(entry => ({
      ...entry,
      baseRef: scope === 'commit' ? undefined : compareQ.data?.base_ref,
      commit: scope === 'commit' ? pickedCommit : undefined,
      baseOID: compareQ.data?.base_oid,
      headOID: compareQ.data?.head_oid,
    }));
    return [
      { area: 'conflicts' as const, entries: conflicts },
      { area: 'staged' as const, entries: staged },
      { area: 'changes' as const, entries: changes },
      { area: 'branch' as const, entries: branch },
    ];
  }, [status, compareQ.data, scope, pickedCommit, cwd]);

  const sections = useMemo(() => {
    const query = filter.trim().toLowerCase();
    const sortFilter = (items: SourceEntry[]) =>
      items
        .filter(entry => !query || entry.path.toLowerCase().includes(query))
        .sort((a, b) => a.path.localeCompare(b.path));
    return unfilteredAllSections
      .map(section => ({ area: section.area, entries: sortFilter(section.entries) }))
      .filter(section =>
        scope === 'commit'
          ? section.area === 'branch'
          : scope === 'staged'
            ? section.area === 'staged'
            : scope === 'unstaged'
              ? section.area === 'changes' || section.area === 'conflicts'
              : scope === 'uncommitted'
                ? section.area !== 'branch'
                : true,
      );
  }, [unfilteredAllSections, filter, scope]);

  const rows = useMemo(() => {
    const projected = projectSourceRows(sections, view, collapsed);
    if (!modules.length) return projected;
    const output: SourceRow[] = [];
    const append = (row: SourceRow) => {
      output.push(row);
      const prefix = row.entry?.submodule ? modulePath(row.entry) : '';
      const index = prefix ? modules.indexOf(prefix) : -1;
      if (index < 0) return;
      const child = childQueries[index]?.data;
      const owner = abs(cwd, prefix);
      const childSections = (['conflicts', 'staged', 'changes'] as const).map(area => ({
        area,
        entries: (area === 'conflicts'
          ? child?.conflicts ?? []
          : area === 'staged'
            ? child?.staged ?? []
            : [...(child?.unstaged ?? []), ...(child?.untracked ?? [])]
        ).map(entry => ({
          ...entry,
          cwd: owner,
          area,
          untracked: entry.status === '?',
          key: `${owner}:${area}:${entry.path}`,
          originalPath: entry.orig_path,
        })),
      }));
      const namespace = `${prefix}:${row.area}:`;
      if (!child || !child.is_git || child.error || !childSections.some(s => s.entries.length)) {
        const message =
          childQueries[index]?.error?.message ||
          child?.error ||
          (!child
            ? t('sc.loadingSubmodule', 'Loading submodule changes…')
            : !child.is_git
              ? t('sc.submoduleUnavailable', 'Submodule is not initialized')
              : t('sc.cleanSubmodule', 'No changes in submodule'));
        output.push({ key: namespace + 'note', kind: 'note', path: message, depth: row.depth + 1, area: row.area, entries: [] });
      }
      const childCollapsed = new Set(
        [...collapsed].filter(key => key.startsWith(namespace)).map(key => key.slice(namespace.length)),
      );
      for (const childRow of projectSourceRows(childSections, view, childCollapsed)) {
        append({
          ...childRow,
          key: namespace + childRow.key,
          depth: childRow.kind === 'section' ? childRow.depth : childRow.depth + row.depth + 1,
        });
      }
    };
    for (const row of projected) append(row);
    return output;
  }, [sections, view, collapsed, modules, childQueries.map(q => `${q.dataUpdatedAt}:${q.status}`).join('|'), t]);

  const byKey = useMemo(
    () =>
      new Map([
        ...sections.flatMap(section => section.entries.map(entry => [entry.key, entry] as const)),
        ...rows.filter(row => row.entry).map(row => [row.key, row.entry!] as const),
      ]),
    [rows, sections],
  );

  useEffect(() => {
    const next = selectedKeys.filter(key => byKey.has(key));
    if (next.length !== selectedKeys.length) setSourceControlState(cwd, { selected: next });
  }, [byKey, selectedKeys, cwd]);

  const selectedEntries = () => selectedKeys.map(key => byKey.get(key)).filter((entry): entry is SourceEntry => Boolean(entry));

  const virtual = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scroll.current,
    scrollMargin: listOffsetTop,
    estimateSize: index => (rows[index]?.kind === 'section' ? 40 : matchMedia('(pointer: coarse)').matches ? 32 : 24),
    overscan: 14,
    getItemKey: index => rows[index].key,
  });

  const eligible = (entries: SourceEntry[], area: 'staged' | 'changes') => entries.filter(entry => entry.area === area);
  const groups = (entries: SourceEntry[]) => {
    const result = new Map<string, SourceEntry[]>();
    for (const entry of entries) result.set(entry.cwd, [...(result.get(entry.cwd) ?? []), entry]);
    return result;
  };

  const stage = async (entries: SourceEntry[]) => {
    for (const [owner, items] of groups(eligible(entries, 'changes'))) {
      if (!(await run('stage', () => api.workspaceGitStage(owner, items.map(e => e.path)), owner))) break;
    }
  };
  const unstage = async (entries: SourceEntry[]) => {
    for (const [owner, items] of groups(eligible(entries, 'staged'))) {
      if (
        !(await run(
          'unstage',
          () => api.workspaceGitUnstage(owner, items.flatMap(e => (e.orig_path ? [e.path, e.orig_path] : [e.path]))),
          owner,
        ))
      ) {
        break;
      }
    }
  };
  const discard = async (entries: SourceEntry[]) => {
    const items = eligible(entries, 'changes').filter(entry => !entry.submodule);
    if (!items.length || busy) return;
    for (const [owner, group] of groups(items)) await onBeforeDiscard?.(owner, group.map(e => e.path));
    if (
      !(await showConfirm({
        title: t('inspector.discardTitle', 'Discard changes?'),
        description: t(
          'sc.discardDescription',
          'Discard local changes in {{count}} file(s)? Untracked files go to the Recycle Bin. An undo snapshot is kept.',
          { count: items.length },
        ),
        danger: true,
        confirmLabel: t('inspector.discardBtn', 'Discard'),
      }))
    ) {
      return;
    }
    for (const [owner, group] of groups(items)) {
      if (
        !(await run(
          'discard',
          async () => {
            await onBeforeDiscard?.(owner, group.map(e => e.path));
            return api.workspaceGitDiscardMany(owner, group.map(e => ({ path: e.path, untracked: Boolean(e.untracked) })));
          },
          owner,
        ))
      ) {
        break;
      }
      if (pathsMatch(owner, cwd)) setSourceControlState(cwd, { notice: 'discard' });
    }
  };

  const resolveConflict = async (entry: SourceEntry, resolution: 'ours' | 'theirs' | 'resolved' | 'delete') => {
    const labelMap = {
      ours: t('sc.acceptOurs', 'Accept current version'),
      theirs: t('sc.acceptTheirs', 'Accept incoming version'),
      resolved: t('sc.markResolved', 'Mark resolved'),
      delete: t('sc.resolveDelete', 'Resolve by deleting file'),
    };
    if (resolution !== 'resolved') {
      const confirmed = await showConfirm({
        title: labelMap[resolution],
        description: entry.path,
        danger: resolution === 'delete',
      });
      if (!confirmed) return;
    }
    await onBeforeDiscard?.(entry.cwd, [entry.path]);
    await run('resolve', () => api.workspaceGitResolve(entry.cwd, entry.path, resolution), entry.cwd);
  };

  const undoDiscard = () =>
    run('undo-discard', async () => {
      const history = await api.workspaceHistory(cwd);
      if (history.undo?.label !== 'discard_changes') {
        throw new Error(t('sc.undoChanged', 'The latest file operation changed. Use Undo in Explorer to review it.'));
      }
      await onBeforeDiscard?.(cwd, history.undo.paths);
      const result = await api.workspaceFileOperation({ cwd, action: 'undo', path: '' });
      client.setQueryData(['workspace-file-history', cwd], result.history);
      window.dispatchEvent(new CustomEvent('tako:workspace-files-changed', { detail: { cwd, changes: result.changes } }));
      return api.workspaceGitStatus(cwd);
    });

  const toggle = (row: SourceRow) =>
    setSourceControlState(cwd, previous => ({
      collapsed: previous.collapsed.includes(row.key)
        ? previous.collapsed.filter(key => key !== row.key)
        : [...previous.collapsed, row.key],
    }));

  const expandModule = (entry: SourceEntry) => {
    const path = modulePath(entry);
    setModules(previous =>
      previous.includes(path) ? previous.filter(item => item !== path && !item.startsWith(path + '/')) : [...previous, path],
    );
  };

  const hoverPrefetchTimerRef = useRef<number | null>(null);
  useEffect(() => {
    return () => {
      if (hoverPrefetchTimerRef.current !== null) {
        window.clearTimeout(hoverPrefetchTimerRef.current);
      }
    };
  }, []);

  const scheduleHoverPrefetch = (entry: SourceEntry | undefined) => {
    if (!entry || entry.submodule || entry.area === 'conflicts') return;
    if (hoverPrefetchTimerRef.current !== null) {
      window.clearTimeout(hoverPrefetchTimerRef.current);
    }
    hoverPrefetchTimerRef.current = window.setTimeout(() => {
      hoverPrefetchTimerRef.current = null;
      const staged = entry.area === 'staged';
      const untracked = Boolean(entry.untracked);
      const committed = entry.area === 'branch';
      void client.prefetchQuery({
        queryKey: [
          'workspace-git-file-diff',
          entry.cwd,
          entry.path,
          staged,
          untracked,
          committed,
          entry.baseRef || '',
          entry.commit || '',
          'omitPatch',
        ],
        queryFn: () =>
          api.workspaceGitFileDiff(entry.cwd, entry.path, {
            staged,
            untracked,
            committed,
            originalPath: entry.orig_path,
            baseRef: entry.baseRef,
            commit: entry.commit,
            baseOID: entry.baseOID,
            headOID: entry.headOID,
            omitPatch: true,
          }),
        staleTime: committed && entry.commit ? Infinity : 20_000,
      });
    }, 45);
  };

  const cancelHoverPrefetch = () => {
    if (hoverPrefetchTimerRef.current !== null) {
      window.clearTimeout(hoverPrefetchTimerRef.current);
      hoverPrefetchTimerRef.current = null;
    };
  };

  const open = (entry: SourceEntry, permanent = false, split = false) => {
    const target: WorkspaceDiffTarget = {
      path: entry.path,
      staged: entry.area === 'staged',
      untracked: Boolean(entry.untracked),
      committed: entry.area === 'branch',
      originalPath: entry.orig_path,
      baseRef: entry.baseRef,
      commit: entry.commit,
      baseOID: entry.baseOID,
      headOID: entry.headOID,
    };
    if (onOpenDiff) onOpenDiff(entry.cwd, target, { preview: !permanent, splitRight: split });
    else setFallback(target);
  };

  const viewAll = (row: SourceRow) => {
    if (row.area === 'conflicts') return;
    const target: WorkspaceDiffTarget = {
      path: '',
      staged: row.area === 'staged',
      untracked: false,
      committed: row.area === 'branch',
      baseRef: row.area === 'branch' ? compareQ.data?.base_ref : undefined,
      commit: row.area === 'branch' && scope === 'commit' ? pickedCommit : undefined,
      baseOID: row.area === 'branch' ? compareQ.data?.base_oid : undefined,
      headOID: row.area === 'branch' ? compareQ.data?.head_oid : undefined,
      scope: row.area === 'changes' ? 'unstaged' : row.area === 'staged' ? 'staged' : 'committed',
    };
    onOpenDiff?.(row.entries[0]?.cwd ?? cwd, target, { preview: false });
  };

  const select = (row: SourceRow, event: React.MouseEvent) => {
    if (row.entry?.submodule) {
      if (event.detail > 1) return;
      setFocused(row.key);
      expandModule(row.entry);
      return;
    }
    setFocused(row.key);
    if (event.shiftKey && anchor.current) {
      const from = rows.findIndex(item => item.key === anchor.current);
      const to = rows.indexOf(row);
      if (from >= 0) {
        const range = rows
          .slice(Math.min(from, to), Math.max(from, to) + 1)
          .filter(item => item.entry)
          .map(item => item.key);
        setSourceControlState(cwd, { selected: range });
      }
    } else if (event.ctrlKey || event.metaKey || selectionMode) {
      setSourceControlState(cwd, {
        selected: selected.has(row.key) ? selectedKeys.filter(key => key !== row.key) : [...selectedKeys, row.key],
      });
    } else {
      if (selectedKeys.length > 0) setSourceControlState(cwd, { selected: [] });
      if (row.entry) open(row.entry, false, event.altKey);
    }
    if (!event.shiftKey) anchor.current = row.key;
  };

  const contextMenu = (row: SourceRow, event: React.MouseEvent<HTMLElement>) => {
    event.preventDefault();
    event.stopPropagation();
    setFocused('');
    if (row.entry && !selected.has(row.key)) {
      setSourceControlState(cwd, { selected: [row.key] });
      anchor.current = row.key;
    }
    const rect = event.currentTarget.getBoundingClientRect();
    setEntryMenu({
      row,
      target: {
        entry: null,
        anchor: scroll.current ?? event.currentTarget,
        x: event.clientX || rect.left,
        y: event.clientY || rect.bottom,
      },
    });
  };

  const dragStart = (entry: SourceEntry, event: React.DragEvent) => {
    const items = selected.has(entry.key) && selectedKeys.length > 1 ? selectedEntries() : [entry];
    const relPaths = items.map(e => e.path);
    const absPaths = items.map(e => abs(e.cwd, e.path));
    event.dataTransfer.setData(DRAG_MIME, JSON.stringify({ cwd: entry.cwd, paths: relPaths }));
    event.dataTransfer.setData('text/plain', absPaths.join('\n'));
    event.dataTransfer.effectAllowed = 'copy';
  };

  const actions: RowActions = {
    toggle,
    select,
    open,
    stage: entries => attempt(() => stage(entries)),
    unstage: entries => attempt(() => unstage(entries)),
    discard: entries => attempt(() => discard(entries)),
    resolveConflict: (entry, resolution) => attempt(() => resolveConflict(entry, resolution)),
    menu: contextMenu,
    expandModule,
    moduleExpanded: key => {
      const entry = byKey.get(key) || rows.find(row => row.entry?.key === key)?.entry;
      return Boolean(entry && modules.includes(modulePath(entry)));
    },
    viewAll,
    dragStart,
  };

  // Exact Orca SourceControlEntryContextMenu structure (listing/entry-context-menu.tsx)
  const menuItems: ExplorerMenuItem[] = [];
  if (entryMenu) {
    const row = entryMenu.row;
    const entry = row.entry;
    const items = entry && selected.has(row.key) && selectedKeys.length > 1 ? selectedEntries() : entry ? [entry] : row.entries;
    const item = (
      id: string,
      label: string,
      icon: React.ReactNode,
      fn: () => void | Promise<unknown>,
      extra: Partial<ExplorerMenuItem> = {},
    ) => menuItems.push({ id, label, icon, run: () => attempt(fn), ...extra });

    if (items.length > 1 || !entry) {
      if (items.some(e => e.area === 'changes')) item('stage', t('inspector.stage', 'Stage'), <Plus />, () => stage(items));
      if (items.some(e => e.area === 'staged')) item('unstage', t('inspector.unstage', 'Unstage'), <Minus />, () => unstage(items));
      if (items.some(e => e.area === 'changes' && !e.submodule)) {
        item('discard', t('inspector.discardBtn', 'Discard'), <Undo2 />, () => discard(items), { danger: true });
      }
      item(
        'copy-path',
        t('explorer.copyPaths', 'Copy Paths'),
        <Copy />,
        () => copyTextToClipboard(items.map(e => abs(e.cwd, e.path)).join('\n')),
        { separator: menuItems.length > 0 },
      );
      item('copy-relative', t('explorer.copyRelativePath', 'Copy Relative Path'), <Copy />, () =>
        copyTextToClipboard(items.map(e => e.path).join('\n')),
      );
    } else {
      item('view', t('sc.viewMenu', 'View'), <Eye />, () => open(entry, true));
      if (entry.area === 'conflicts') {
        const resolutions = [
          ['ours', t('sc.acceptOurs', 'Accept current version'), <ArrowUpFromLine key="ours" />],
          ['theirs', t('sc.acceptTheirs', 'Accept incoming version'), <ArrowDownToLine key="theirs" />],
          ['resolved', t('sc.markResolved', 'Mark resolved'), <Check key="resolved" />],
          ['delete', t('sc.resolveDelete', 'Resolve by deleting file'), <Trash key="del" />],
        ] as const;
        resolutions.forEach(([resolution, label, icon], idx) => {
          item(resolution, label, icon, () => resolveConflict(entry, resolution), {
            separator: idx === 0,
            danger: resolution === 'delete',
          });
        });
      }
      item('copy-path', t('explorer.copyPath', 'Copy Path'), <Copy />, () => copyTextToClipboard(abs(entry.cwd, entry.path)), {
        separator: true,
      });
      item('copy-relative', t('explorer.copyRelativePath', 'Copy Relative Path'), <Copy />, () =>
        copyTextToClipboard(entry.path),
      );
      if (entry.status !== 'D' && !entry.submodule && onOpenFile) {
        item(
          'open-file',
          t('explorer.viewFile', 'Open File'),
          <FileText />,
          () => onOpenFile(entry.cwd, entry.path, { preview: false }),
          { separator: true },
        );
      }
      {
        item(
          'reveal',
          fileManagerRevealLabel(),
          <ExternalLink />,
          () => api.workspaceReveal(entry.cwd, entry.path),
          { disabled: entry.status === 'D' || !canRevealLocalFile(), separator: !(entry.status !== 'D' && !entry.submodule && onOpenFile) },
        );
      }
      if (onRevealInExplorer) {
        item(
          'explorer',
          t('sc.openInExplorerTab', 'Open in File Explorer'),
          <FolderOpen />,
          () => onRevealInExplorer(modulePath(entry)),
          { separator: true },
        );
      }
      if (remote || matchMedia('(pointer: coarse)').matches) {
        item(
          'select',
          t('explorer.selectItems', 'Select Items'),
          <Check />,
          () => {
            setSelectionMode(true);
            if (!selected.has(row.key)) setSourceControlState(cwd, { selected: [...selectedKeys, row.key] });
          },
          { separator: true },
        );
      }
    }
  }

  const keyboard = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if ((event.target as HTMLElement).closest('button, input, textarea')) return;
    const index = rows.findIndex(row => row.key === focused);
    const row = rows[index];
    const ctrl = event.ctrlKey || event.metaKey;
    if (row && (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10'))) {
      event.preventDefault();
      const bounds = scroll.current!.getBoundingClientRect();
      setEntryMenu({ row, target: { entry: null, anchor: scroll.current!, x: bounds.left + 20, y: bounds.top + 20 } });
      return;
    }
    if (ctrl && event.key.toLowerCase() === 'a') {
      event.preventDefault();
      setSourceControlState(cwd, { selected: rows.filter(r => r.entry).map(r => r.key) });
      return;
    }
    if (ctrl && event.key.toLowerCase() === 'c') {
      const targetEntries = selectedEntries().length ? selectedEntries() : row?.entry ? [row.entry] : [];
      if (targetEntries.length) {
        event.preventDefault();
        attempt(() => copyTextToClipboard(targetEntries.map(e => e.path).join('\n')));
      }
      return;
    }
    if (ctrl && event.key === 'Enter') {
      event.preventDefault();
      root.current?.querySelector<HTMLButtonElement>('[data-sc-commit]')?.click();
      return;
    }
    if (event.key === 'Escape') {
      setSelectionMode(false);
      setSourceControlState(cwd, { selected: [] });
      return;
    }
    if (event.key === 'Delete') {
      const targetEntries = selectedEntries().length ? selectedEntries() : row?.entry ? [row.entry] : [];
      if (targetEntries.length) {
        event.preventDefault();
        attempt(() => discard(targetEntries));
      }
      return;
    }
    if (row && ['Enter', 'ArrowRight', 'ArrowLeft', ' '].includes(event.key)) {
      event.preventDefault();
      if (event.key === ' ') {
        if (row.entry) {
          setSourceControlState(cwd, {
            selected: selected.has(row.key) ? selectedKeys.filter(key => key !== row.key) : [...selectedKeys, row.key],
          });
        }
        return;
      }
      if (row.kind !== 'file') {
        if (event.key === 'Enter' || (event.key === 'ArrowRight' && !row.expanded) || (event.key === 'ArrowLeft' && row.expanded)) {
          toggle(row);
        }
      } else if (event.key === 'Enter') {
        if (row.entry?.submodule) expandModule(row.entry);
        else if (row.entry) open(row.entry, true, ctrl);
      }
      return;
    }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    let next =
      event.key === 'Home'
        ? 0
        : event.key === 'End'
          ? rows.length - 1
          : Math.max(0, Math.min(rows.length - 1, index + (event.key === 'ArrowUp' ? -1 : 1)));
    const direction = event.key === 'ArrowUp' || event.key === 'End' ? -1 : 1;
    while (rows[next]?.kind === 'note') next += direction;
    const target = rows[next];
    if (!target) return;
    setFocused(target.key);
    virtual.scrollToIndex(next, { align: 'auto' });
    if (event.shiftKey && index >= 0) {
      setSourceControlState(cwd, {
        selected: [
          ...new Set([
            ...selectedKeys,
            ...rows
              .slice(Math.min(index, next), Math.max(index, next) + 1)
              .filter(r => r.entry)
              .map(r => r.key),
          ]),
        ],
      });
    } else if (target.entry) {
      anchor.current = target.key;
    }
  };

  const changeCount = (status?.unstaged?.length ?? 0) + (status?.untracked?.length ?? 0);
  const stagedCount = status?.staged?.length ?? 0;
  const conflictCount = status?.conflicts?.length ?? 0;

  const displayedFileCount = useMemo(() => dedupeFileCount(sections), [sections]);
  const allFileCount = useMemo(() => dedupeFileCount(unfilteredAllSections), [unfilteredAllSections]);
  const uncommittedFileCount = useMemo(
    () => dedupeFileCount(unfilteredAllSections.filter(s => s.area !== 'branch')),
    [unfilteredAllSections],
  );

  const untrackedLines = useMemo(
    () => (status?.untracked ?? []).reduce((sum, f) => sum + (f.additions || 0), 0),
    [status?.untracked],
  );
  const totalBranchAdded = (compareQ.data?.total_additions ?? 0) + untrackedLines;
  const totalBranchDeleted = compareQ.data?.total_deletions ?? 0;
  const compareAhead = compareQ.data?.commits_ahead ?? 0;
  const compareBehind = compareQ.data?.commits_behind ?? 0;
  const compareBaseLabel = compareQ.data?.base_ref ? formatRefLabel(compareQ.data.base_ref) : base ? formatRefLabel(base) : '';
  const compareUnavailable = scope !== 'commit' && compareQ.data?.status === 'no-merge-base';
  const compareUnavailableMessage = compareUnavailable
    ? t('sc.noMergeBase', 'This branch and {{ref}} do not share a merge base, so compare-to-base is unavailable.', { ref: compareBaseLabel })
    : '';

  const isFeatureBranch = Boolean(status?.remote_url && status.branch && !['main', 'master', 'HEAD'].includes(status.branch) && !status.detached);
  const canCreatePr = isFeatureBranch && (compareAhead > 0 || (status?.ahead ?? 0) > 0);

  const openCreatePr = () => {
    if (!isFeatureBranch || !status?.remote_url) {
      showError(t('inspector.createPrFeatureBranchErr', 'Choose a feature branch before creating a pull request.'));
      return;
    }
    let remoteUrl = status.remote_url.replace(/\.git$/, '').replace(/^git@([^:]+):/, 'https://$1/');
    try {
      const url = new URL(remoteUrl);
      if (!['http:', 'https:'].includes(url.protocol)) {
        throw new Error(t('sc.unsupportedRemote', 'Open pull requests from the Checks tab for this remote.'));
      }
      remoteUrl = url.href.replace(/\/$/, '');
      window.open(
        url.hostname.includes('gitlab')
          ? `${remoteUrl}/-/merge_requests/new?merge_request[source_branch]=${encodeURIComponent(status.branch)}`
          : `${remoteUrl}/compare/${encodeURIComponent(status.branch)}?expand=1`,
        '_blank',
        'noopener,noreferrer',
      );
    } catch (err) {
      showError(err);
    }
  };

  const checkout = (name: string, create = false, isRemote = false) =>
    run('checkout', async () => {
      await onBeforeDiscard?.(cwd, []);
      return api.workspaceGitCheckout(cwd, name, create, isRemote);
    });

  const operation = (action: 'continue' | 'abort') =>
    run(action, async () => {
      await onBeforeDiscard?.(cwd, []);
      return api.workspaceGitOperation(cwd, action, status?.operation);
    });

  const handleChangeBase = () =>
    attempt(async () => {
      const value = await showPrompt({
        title: t('sc.changeBaseRef', 'Change Base Ref'),
        description: t('sc.baseDescription', 'Branch, remote branch, tag, or commit. Leave empty to choose automatically.'),
        defaultValue: base,
        allowEmpty: true,
      });
      if (value !== null) {
        setSourceControlState(cwd, { base: value.trim(), scope: 'all', commit: '', commitMeta: null, selected: [] });
      }
    });

  const handleOpenGraph = () => {
    if (onOpenGitGraph) {
      onOpenGitGraph(cwd);
    } else {
      setSourceControlState(cwd, { graph: !graphOpen });
    }
  };

  const handlePickCommit = (commit: GitHistoryCommit) => {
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

  const allowBulkActions = shouldShowSectionBulkActions(filter);
  const showBulkBar = selectedKeys.length >= 2 || selectionMode;
  const bulkItems = selectedEntries();
  const bulkStageable = bulkItems.filter(e => e.area === 'changes');
  const bulkUnstageable = bulkItems.filter(e => e.area === 'staged');
  const commitSurfaceShown = !conflictCount && !status?.operation && scope !== 'commit';

  const showStatusLine =
    Boolean(status?.is_git) &&
    !status?.operation &&
    !compareUnavailable &&
    (compareAhead > 0 || compareBehind > 0 || totalBranchAdded > 0 || totalBranchDeleted > 0);

  const renderActionError = error || status?.error || (statusQ.isError ? statusQ.error?.message : '');
  const actionErrorNotice = (
      renderActionError ? (
        <div role="alert" className="shrink-0 px-3 pb-2 text-[11px] leading-4 text-[#ff6568] [overflow-wrap:anywhere]">
          {error || status?.error || statusQ.error?.message}
          <button
            type="button"
            className="ml-2 underline"
            onClick={() => {
              setSourceControlState(cwd, { error: '' });
              refresh();
            }}
          >
            {t('explorer.retry', 'Retry')}
          </button>
        </div>
      ) : null
  );

  return (
    <div ref={root} className="relative flex h-full min-h-0 flex-col bg-[#171717] text-[#f0f0f0] select-none" aria-busy={Boolean(busy) || undefined}>
      {/* Exact Orca SourceControlHeaderBlock + SourceControlBranchContextRow */}
      {status?.is_git && (
        <div className="flex shrink-0 flex-col px-3 py-1">
          {status.operation ? (
            <SourceControlOperationRow
              operation={status.operation}
              branch={status.branch}
              conflictCount={conflictCount}
              busy={busy}
              onContinue={() => attempt(() => operation('continue'))}
              onAbort={() => attempt(() => operation('abort'))}
            />
          ) : (
            <div className="flex min-w-0 flex-col text-[11px] text-[#acacac]">
              <div className="flex min-h-7 min-w-0 items-center gap-2">
                <span className="flex min-w-0 flex-1 items-center">
                  <SourceControlBranchPicker
                    cwd={cwd}
                    branch={status.branch}
                    detached={status.detached}
                    disabled={Boolean(busy)}
                    onCheckout={(name, create, isRemote) => attempt(() => checkout(name, create, isRemote))}
                    onOpenWorktree={onJumpToWorktree}
                  />
                </span>
                {canCreatePr && (
                  <button
                    type="button"
                    onClick={openCreatePr}
                    title={t('inspector.createPr', 'Create Pull Request')}
                    className="inline-flex h-5 shrink-0 cursor-pointer items-center gap-1 rounded-md border border-white/[0.15] bg-white/[0.045] px-1.5 py-0.5 text-xs font-medium text-[#f0f0f0] transition-colors hover:bg-[#404040]"
                  >
                    <GitPullRequestArrow className="size-3" />
                    <span>{t('sc.createPrShort', 'Create PR')}</span>
                  </button>
                )}
              </div>

              {compareUnavailable && (
                <div role="status" className="flex min-h-5 min-w-0 items-center gap-1.5">
                  <span className="min-w-0 flex-1 truncate" title={compareUnavailableMessage}>
                    {compareUnavailableMessage}
                  </span>
                  <button
                    type="button"
                    aria-label={t('sc.retryCompare', 'Retry branch comparison')}
                    title={t('explorer.retry', 'Retry')}
                    className="inline-flex size-5 shrink-0 items-center justify-center rounded hover:bg-white/[0.06] hover:text-[#f0f0f0] focus-visible:outline focus-visible:outline-1 focus-visible:outline-offset-2"
                    disabled={compareQ.isFetching}
                    onClick={() => void compareQ.refetch()}
                  >
                    <RefreshCw className={`size-3.5 ${compareQ.isFetching ? 'animate-spin' : ''}`} aria-hidden="true" />
                  </button>
                </div>
              )}

              {showStatusLine && (
                <div className="flex h-5 min-w-0 items-center gap-1.5">
                  {compareAhead > 0 && (
                    <span className="shrink-0 tabular-nums" title={`${compareAhead} commit(s) ahead of ${compareBaseLabel || 'base'}`}>
                      ↑{compareAhead}
                    </span>
                  )}
                  {compareBehind > 0 && (
                    <span className="shrink-0 tabular-nums" title={`${compareBehind} commit(s) behind ${compareBaseLabel || 'base'}`}>
                      ↓{compareBehind}
                    </span>
                  )}
                  <span className="min-w-0 flex-1" aria-hidden="true" />
                  {(totalBranchAdded > 0 || totalBranchDeleted > 0) && (
                    <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap tabular-nums">
                      {totalBranchAdded > 0 && (
                        <span style={{ color: 'var(--git-decoration-added)' }}>+{totalBranchAdded.toLocaleString()}</span>
                      )}
                      {totalBranchDeleted > 0 && (
                        <span style={{ color: 'var(--git-decoration-deleted)' }}>-{totalBranchDeleted.toLocaleString()}</span>
                      )}
                    </span>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      )}


      {!status?.is_git && actionErrorNotice}

      {notice && (
        <div role="status" className="flex shrink-0 items-center gap-2 border-b border-white/[0.07] px-3 py-1 text-xs text-[#86efac]">
          <span>
            {notice === 'discard'
              ? t('sc.discardSuccess', 'Changes discarded.')
              : notice === 'commit'
                ? t('inspector.commitSuccess', 'Changes committed.')
                : t('sc.commitRemoteSuccess', 'Committed and remote action completed.')}
          </span>
          {notice === 'discard' && fileHistoryQ.data?.undo?.label === 'discard_changes' && (
            <button type="button" disabled={Boolean(busy)} className="underline" onClick={() => attempt(undoDiscard)}>
              {t('explorer.undo', 'Undo')}
            </button>
          )}
        </div>
      )}

      {statusQ.isPending && (
        <div role="status" className="flex items-center gap-2 p-3 text-xs text-[#acacac]">
          <Loader2 className="size-3.5 animate-spin" />
          {t('sc.loadingStatus', 'Loading changes…')}
        </div>
      )}

      {status && !status.is_git && !status.error && (
        <p className="p-4 text-center text-xs text-[#acacac]">
          {t('inspector.notGitRepoDesc', 'This folder is not a Git repository.')}
        </p>
      )}

      {/* Unified Scroll Container matching Orca panel-ready.tsx */}
      {status?.is_git && (
        <div
          ref={scroll}
          role="tree"
          aria-label={t('sc.changedFiles', 'Changed files')}
          aria-multiselectable="true"
          tabIndex={0}
          onKeyDown={keyboard}
          className="relative flex min-h-0 flex-1 flex-col overflow-auto pt-1 outline-none"
          style={{ paddingBottom: showBulkBar ? 50 : 8 }}
        >
          {conflictCount > 0 && !status.operation && (
            <div className="px-3 pb-2">
              <div className="flex items-center gap-2 rounded-md border border-[#eab308]/25 bg-[#eab308]/10 px-3 py-2 text-xs text-[#f0f0f0]">
                <AlertTriangle className="size-4 shrink-0 text-[#eab308]" />
                <span className="min-w-0 flex-1">
                  {t('sc.unresolvedCount', '{{count}} unresolved conflict(s)', { count: conflictCount })}
                </span>
              </div>
            </div>
          )}

          {commitSurfaceShown && (
            <SourceControlComposer
              cwd={cwd}
              branch={status.branch}
              staged={stagedCount}
              changes={changeCount}
              conflicts={conflictCount}
              ahead={status.ahead}
              behind={status.behind}
              upstream={status.upstream}
              hasRemote={Boolean(status.remote_url)}
              detached={Boolean(status.detached)}
              canCreatePr={canCreatePr}
              onCreatePr={openCreatePr}
              onBeforeWorkingTreeChange={() => onBeforeDiscard?.(cwd, [])}
            />
          )}

          {actionErrorNotice}

          <div className="sticky -top-1 z-10 bg-[#171717]">
            <SourceControlScopeBar
              cwd={cwd}
              scope={scope}
              baseRef={compareQ.data?.base_ref || base}
              noMergeBase={compareUnavailable}
              commitMeta={commitMeta}
              pickedCommit={pickedCommit}
              fileCount={displayedFileCount}
              allFileCount={allFileCount}
              uncommittedFileCount={uncommittedFileCount}
              commitsAhead={compareAhead}
              filter={filter}
              filterOpen={filterOpen}
              view={view}
              hasBorderTop={commitSurfaceShown}
              isRefreshing={statusQ.isFetching || compareQ.isFetching}
              onFilterChange={setFilter}
              onFilterOpenChange={setFilterOpen}
              onScopeChange={nextScope =>
                setSourceControlState(cwd, { scope: nextScope, commit: '', commitMeta: null, selected: [] })
              }
              onPickCommit={handlePickCommit}
              onChangeBase={handleChangeBase}
              onToggleView={() => setSourceControlState(cwd, { view: view === 'tree' ? 'list' : 'tree' })}
              onRefresh={refresh}
              onOpenGitGraph={handleOpenGraph}
              onOpenPullRequests={onOpenPullRequests}
            />
          </div>

          {compareQ.isError && (
            <div role="alert" className="shrink-0 px-3 py-2 text-xs text-[#ff6568]">
              {compareQ.error.message}
              <button type="button" className="ml-2 underline" onClick={() => void compareQ.refetch()}>
                {t('explorer.retry', 'Retry')}
              </button>
            </div>
          )}

          <div ref={listWrapperRef} className="relative w-full shrink-0" style={{ height: virtual.getTotalSize() }}>
            {virtual.getVirtualItems().map(item => {
              const row = rows[item.index];
              return (
                <div
                  key={item.key}
                  onMouseEnter={() => scheduleHoverPrefetch(row.entry)}
                  onMouseLeave={cancelHoverPrefetch}
                  style={{
                    position: 'absolute',
                    top: 0,
                    left: 0,
                    width: '100%',
                    height: item.size,
                    transform: `translateY(${item.start - virtual.options.scrollMargin}px)`,
                  }}
                >
                  <ChangeRow
                    row={row}
                    view={view}
                    selected={selected.has(row.key)}
                    isOpenFile={Boolean(row.entry && matchesActiveOpenFile(row.entry, activeOpenFile))}
                    focused={focused === row.key}
                    busy={Boolean(busy)}
                    allowBulkActions={allowBulkActions}
                    actions={actions}
                  />
                </div>
              );
            })}
          </div>

          {compareUnavailable && scope === 'all' && allFileCount === 0 && !filter.trim() && (
            <div className="m-3 rounded-md border border-white/[0.1] bg-white/[0.02] px-3 py-3 text-xs">
              <div className="font-medium">{t('sc.compareUnavailable', 'Branch compare unavailable')}</div>
              <div className="mt-1 break-words text-[#acacac]">{compareUnavailableMessage}</div>
              <div className="mt-3 flex flex-wrap gap-2">
                <button type="button" className="rounded border border-white/[0.1] px-2 py-1 hover:bg-white/[0.06]" onClick={handleChangeBase}>
                  {t('sc.changeBaseRef', 'Change Base Ref')}
                </button>
                <button type="button" className="rounded px-2 py-1 hover:bg-white/[0.06]" disabled={compareQ.isFetching} onClick={() => void compareQ.refetch()}>
                  {t('explorer.retry', 'Retry')}
                </button>
              </div>
            </div>
          )}

          {!rows.length && !statusQ.isPending && !(compareUnavailable && scope === 'all' && !filter.trim()) && (
            <div className="px-4 py-6 text-center text-xs text-[#acacac]">
              {compareQ.isFetching && (scope === 'commit' || scope === 'all') ? (
                <span className="inline-flex items-center gap-2">
                  <Loader2 className="size-3.5 animate-spin" />
                  {t('sc.loadingChanges', 'Loading changes…')}
                </span>
              ) : filter.trim() ? (
                t('inspector.noMatchingFiles', 'No matching files')
              ) : scope === 'uncommitted' ? (
                t('sc.noUncommitted', 'No uncommitted changes.')
              ) : (
                t('inspector.noChangesOnBranch', 'No changes on this branch')
              )}
            </div>
          )}

          {Boolean(modules.length) && childQueries.some(q => q.isPending || q.isError) && (
            <div className="shrink-0 px-3 py-1 text-xs text-[#acacac]">
              {childQueries.some(q => q.isError) ? (
                <button type="button" className="underline" onClick={() => childQueries.forEach(q => void q.refetch())}>
                  {t('sc.retrySubmodule', 'Retry loading submodule changes')}
                </button>
              ) : (
                t('sc.loadingSubmodule', 'Loading submodule changes…')
              )}
            </div>
          )}
        </div>
      )}

      {/* Exact Orca BulkActionBar (commit/bulk-action-bar.tsx) */}
      {showBulkBar && (
        <div className="absolute bottom-0 left-0 right-0 z-10 border-t border-white/[0.07] bg-[#0a0a0a]/95 p-2 shadow-lg backdrop-blur-sm">
          <div className="flex items-center justify-between gap-2 rounded-md border border-white/[0.05] bg-[#404040]/30 p-1.5 pr-2">
            <div className="ml-1 flex items-center gap-2 text-xs font-medium text-[#f0f0f0]">
              {busy ? (
                <Loader2 className="size-3.5 animate-spin text-[#acacac]" />
              ) : (
                <span className="tabular-nums">
                  {selectedKeys.length} {t('explorer.selected', 'selected')}
                </span>
              )}
            </div>
            <div className="flex items-center gap-1.5">
              {bulkStageable.length > 0 && (
                <button
                  type="button"
                  disabled={Boolean(busy)}
                  onClick={() => attempt(() => stage(bulkStageable))}
                  className="inline-flex h-7 cursor-pointer items-center rounded-md bg-[#262626] px-2 text-[11px] font-medium text-[#f0f0f0] hover:bg-[#262626]/80 disabled:opacity-50"
                >
                  <Plus className="mr-1 size-3" />
                  {t('inspector.stage', 'Stage')} ({bulkStageable.length})
                </button>
              )}
              {bulkUnstageable.length > 0 && (
                <button
                  type="button"
                  disabled={Boolean(busy)}
                  onClick={() => attempt(() => unstage(bulkUnstageable))}
                  className="inline-flex h-7 cursor-pointer items-center rounded-md bg-[#262626] px-2 text-[11px] font-medium text-[#f0f0f0] hover:bg-[#262626]/80 disabled:opacity-50"
                >
                  <Minus className="mr-1 size-3" />
                  {t('inspector.unstage', 'Unstage')} ({bulkUnstageable.length})
                </button>
              )}
              <button
                type="button"
                disabled={Boolean(busy)}
                aria-label={t('common.close', 'Clear selection')}
                onClick={() => {
                  setSelectionMode(false);
                  setSourceControlState(cwd, { selected: [] });
                }}
                className="ml-0.5 inline-flex size-7 cursor-pointer items-center justify-center rounded-md text-[#acacac] hover:bg-[#262626] hover:text-[#f0f0f0] disabled:opacity-50"
              >
                <X className="size-3.5" />
              </button>
            </div>
          </div>
        </div>
      )}

      {graphOpen && !onOpenGitGraph && (
        <SourceControlHistory cwd={cwd} onClose={() => setSourceControlState(cwd, { graph: false })} />
      )}
      <RetainedOverlay>{entryMenu && <ExplorerContextMenu target={entryMenu.target} items={menuItems} onClose={() => setEntryMenu(null)} />}</RetainedOverlay>
      {fallback && <FallbackDiff cwd={cwd} target={fallback} onClose={() => setFallback(null)} />}
    </div>
  );
}

function FallbackDiff({ cwd, target, onClose }: { cwd: string; target: WorkspaceDiffTarget; onClose: () => void }) {
  const { t } = useTranslation();
  const diff = useQuery({
    queryKey: [
      'workspace-git-file-diff',
      cwd,
      target.path,
      target.staged,
      target.untracked,
      Boolean(target.committed),
      target.baseRef,
      target.commit,
    ],
    queryFn: () => api.workspaceGitFileDiff(cwd, target.path, target),
  });
  return (
    <ModalSurface className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4" onClose={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label={target.path}
        onClick={event => event.stopPropagation()}
        className="flex max-h-[85dvh] w-full max-w-4xl flex-col rounded-lg border border-white/10 bg-[#171717]"
      >
        <div className="flex items-center gap-2 border-b border-white/10 p-3 text-xs">
          <span className="flex-1 truncate">{target.path}</span>
          <button type="button" onClick={onClose} aria-label={t('common.close', 'Close')}>
            <X className="size-3.5" />
          </button>
        </div>
        <pre className="overflow-auto p-3 text-xs">
          {diff.error?.message ||
            (diff.isPending ? t('sc.loadingChanges', 'Loading changes…') : diff.data?.unified_diff || t('inspector.noChangesOnBranch', 'No changes'))}
        </pre>
      </div>
    </ModalSurface>
  );
}
