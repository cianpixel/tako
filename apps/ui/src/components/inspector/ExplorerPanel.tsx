import { RetainedOverlay } from '../overlays/RadixOverlays';
import { useInspectorActive } from './InspectorActivity';
import {warmEditorOnIntent,cancelEditorPrewarm} from '../../utils/editorPrewarm';
import {useDocumentVisible} from '../../hooks/useDocumentVisible';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useVirtualizer } from '@tanstack/react-virtual';
import { Check, ChevronDown, ChevronRight, ClipboardPaste, Copy, Download, Ellipsis, ExternalLink, File, FilePlus, Files, Folder, FolderOpen, FolderPlus, ListCollapse, Loader2, MoveRight, Pencil, Redo2, RefreshCw, Scissors, Search, SquareTerminal, Trash2, Undo2, Upload } from 'lucide-react';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { api, type WorkspaceMutationResult, type WorkspaceSearchMatch, type WorkspaceTreeEntry, type WorkspacePathChange } from '../../api/client';
import { p2pSession, takoFetch } from '../../p2p/p2pSession';
import { useTranslation } from '../../i18n';
import { pathsMatch } from '../../utils/workspaceNames';
import { canRevealLocalFile, fileManagerRevealLabel } from '../../utils/localFileReveal';
import { showConfirm, showPrompt } from '../AppDialog';
import { ExplorerContextMenu, type ExplorerMenuItem, type ExplorerMenuTarget } from './ExplorerContextMenu';
import { SourceControlFileIcon } from './SourceControlFileIcon';
import { useExplorerState, useExplorerTree, type ExplorerRow } from './useExplorerTree';

type Operation = Parameters<typeof api.workspaceFileOperation>[0];
export type ExplorerPanelProps = {
  cwd?: string; activeFilePath?: string;
  revealRequest?: { path: string; nonce: number };
  onOpenTerminal?: (cwd: string) => void; onAddProject?: (cwd: string) => void;
  onFileOperation?: (operation: Operation) => Promise<WorkspaceMutationResult | void>;
  focusContentsNonce?: number; onContentsFocused?: () => void;
  onOpenFile?: (cwd: string, path: string, options?: { line?: number; preview?: boolean; splitRight?: boolean }) => void;
};
type Row = ExplorerRow & { match?: WorkspaceSearchMatch; group?: boolean; edit?: boolean; context?: string };
type Clipboard = { cwd: string; paths: string[]; cut: boolean };
let clipboard: Clipboard | null = null;
const parent = (path: string) => path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';
const basename = (path: string) => path.split(/[\\/]/).filter(Boolean).pop() || path;
const join = (path: string, name: string) => path ? `${path}/${name}` : name;
const entryFor = (path: string, is_dir = false): WorkspaceTreeEntry => ({ path, name: basename(path), is_dir, size: 0, hidden: basename(path).startsWith('.') });
const dragType = 'application/x-tako-files';
const rowIdentity = (row: Row) => row.entry.path + (row.match ? `:${row.match.line}:${row.match.column}` : '');
const buttonClass = 'flex size-6 shrink-0 items-center justify-center rounded text-[#acacac] hover:bg-white/[0.08] hover:text-white disabled:opacity-30 [&>svg]:size-3';

// A row receives scalar selection/status props; unrelated selection changes do not repaint it.
const TreeRow = React.memo(function TreeRow({ row, selected, focused, flashing, expanded, status, cut, onClick, onDoubleClick, onMenu, onDragStart, onDragOver, onDrop }:
  { row: Row; selected: boolean; focused: boolean; flashing: boolean; expanded: boolean; status?: string; cut: boolean } & Pick<React.HTMLAttributes<HTMLDivElement>, 'onClick' | 'onDoubleClick' | 'onContextMenu' | 'onDragStart' | 'onDragOver' | 'onDrop'> & { onMenu: (event: React.MouseEvent<HTMLElement>) => void }) {
  const { t } = useTranslation();
  const entry = row.entry;
  if (row.kind !== 'entry') return <div className="flex h-full items-center gap-2 truncate text-[11px] text-[#888]" style={{ paddingLeft: row.depth * 16 + 8 }}>
    {row.kind === 'loading' ? <Loader2 className="size-3 animate-spin" /> : row.kind === 'error' ? row.message : t('explorer.emptyFolder', 'Empty folder')}
  </div>;
  const color = status === 'D' ? '#c74e39' : status === 'M' ? '#e2c08d' : status ? '#73c991' : undefined;
  return <div role="treeitem" aria-level={row.depth} aria-selected={selected} aria-expanded={entry.is_dir || row.group ? expanded : undefined}
    data-path={entry.path} data-focused={focused || undefined} data-reveal-flash={flashing || undefined} draggable={!row.match}
    onPointerLeave={cancelEditorPrewarm}
    onPointerEnter={() => {if(!entry.is_dir && !row.group)warmEditorOnIntent(entry.path);}}
    onFocus={() => {if(!entry.is_dir && !row.group)warmEditorOnIntent(entry.path);}}
    onClick={onClick} onDoubleClick={onDoubleClick} onContextMenu={onMenu} onDragStart={onDragStart} onDragOver={onDragOver} onDrop={onDrop}
    title={row.match ? `${entry.path}:${row.match.line}` : entry.path}
    className={`group flex h-full min-w-0 cursor-default items-center gap-1.5 pr-1 text-xs ${selected ? 'bg-white/[0.08]' : 'hover:bg-white/[0.045]'} ${focused ? 'outline outline-1 -outline-offset-1 outline-white/25' : ''} ${cut || entry.ignored ? 'opacity-55' : ''}`}
    style={{ paddingLeft: row.depth * 16 + 8 }}>
    {row.match ? <span className="w-7 shrink-0 text-right text-[10px] text-[#777]">{row.match.line}</span> : <>
      <span className="flex w-3 shrink-0">{entry.is_dir || row.group ? expanded ? <ChevronDown size={12} /> : <ChevronRight size={12} /> : null}</span>
      {entry.is_dir ? expanded ? <FolderOpen size={14} className="shrink-0 text-[#acacac]" /> : <Folder size={14} className="shrink-0 text-[#acacac]" /> : <SourceControlFileIcon path={entry.path} className="size-3 shrink-0 text-[#acacac]" />}
    </>}
    <span className="min-w-0 flex-1 truncate" style={{ color }}>{row.match ? <MatchText match={row.match} /> : <>{entry.name}{row.context && <span className="ml-2 text-[10px] text-[#777]">{row.context}</span>}</>}</span>
    {status && !row.match && <span className="text-[10px]" style={{ color }}>{status}</span>}
    {row.group && <span className="text-[10px] text-[#777]">{entry.size}</span>}
    {!row.match && <button type="button" tabIndex={-1} aria-label={t('explorer.fileActions', 'Actions for {{name}}', { name: entry.name })} onClick={onMenu} className="flex h-full w-6 shrink-0 items-center justify-center text-[#999] md:opacity-0 md:group-hover:opacity-100 group-focus-within:opacity-100"><Ellipsis size={14} /></button>}
  </div>;
});
function MatchText({ match }: { match: WorkspaceSearchMatch }) {
  const text = match.line_content || '';
  const start = Math.max(0, match.column - 1);
  return <>{text.slice(0, start)}<mark className="bg-amber-400/20 text-inherit">{text.slice(start, start + match.length)}</mark>{text.slice(start + match.length)}</>;
}
function useDebounced<T>(value: T, delay: number) {
  const [settled, setSettled] = useState(value);
  useEffect(() => { const timer = window.setTimeout(() => setSettled(value), delay); return () => clearTimeout(timer); }, [value, delay]);
  return settled;
}

export function ExplorerPanel(props: ExplorerPanelProps) {
  return props.cwd ? <WorkspaceExplorer key={props.cwd} {...props} cwd={props.cwd} /> : <div className="p-4 text-xs text-[#888]">Select a workspace</div>;
}
function WorkspaceExplorer({ cwd, activeFilePath, revealRequest, onOpenFile, onOpenTerminal, onAddProject, onFileOperation, focusContentsNonce, onContentsFocused }: ExplorerPanelProps & { cwd: string }) {
  const visible=useDocumentVisible();
  const active = useInspectorActive();
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [state, update] = useExplorerState(cwd);
  const tree = useExplorerTree(cwd, state);
  const expanded = useMemo(() => new Set(state.expanded), [state.expanded]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const selectedRef = useRef(selected); selectedRef.current = selected;
  const [focused, setFocused] = useState('');
  const [focusKey, setFocusKey] = useState('');
  const anchor = useRef('');
  const [menu, setMenu] = useState<ExplorerMenuTarget | null>(null);
  const [options, setOptions] = useState<ExplorerMenuTarget | null>(null);
  const [searchOpen, setSearchOpen] = useState(() => Boolean(state.query || state.contentQuery || state.mode === 'contents'));
  const [filters, setFilters] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [mobileSelect, setMobileSelect] = useState(false);
  const [inline, setInline] = useState<{ action: 'create_file' | 'create_folder' | 'rename'; path: string; directory: string; value: string; error?: string } | null>(null);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [nameLimit, setNameLimit] = useState(150);
  const [searchLimit, setSearchLimit] = useState(2000);
  const [clipboardVersion, setClipboardVersion] = useState(0);
  const scroll = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const folderInput = useRef<HTMLInputElement>(null);
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const hoverPath = useRef<string | null>(null);
  const pendingReveal = useRef<{path: string; flash: boolean} | null>(null);
  const manualRevealSeen = useRef<number | undefined>(undefined);
  const [flashingPath, setFlashingPath] = useState<string | null>(null);
  useEffect(() => { if (!flashingPath) return; const timer = setTimeout(() => setFlashingPath(null), 2000); return () => clearTimeout(timer); }, [flashingPath, revealRequest?.nonce]);
  const absolute = (path: string) => `${cwd.replace(/[\\/]$/, '')}${path ? (cwd.includes('\\') ? '\\' + path.replace(/\//g, '\\') : '/' + path) : ''}`;
  const nameQuery = useDebounced(state.query.trim(), 150);
  const contentQuery = useDebounced(state.contentQuery.trim(), 180);
  useEffect(() => {
    setSelected(previous => {
      const next = new Set([...previous].filter(path => {
        const parts = path.split('/'); let directory = '';
        for (let index = 0;index < parts.length;index++) {
          const cached = qc.getQueryState<Awaited<ReturnType<typeof api.workspaceTree>>>(['workspace-tree', cwd, directory]);
          if (!cached?.data || cached.isInvalidated || cached.fetchStatus === 'fetching') return true;
          const current = join(directory, parts[index]);
          if (!(cached.data.items ?? []).some(entry => entry.path === current)) return false;
          directory = current;
        }
        return true;
      }));
      return next.size === previous.size ? previous : next;
    });
  }, [tree.rows, cwd, qc]);
  const nameQ = useQuery({
    queryKey: ['workspace-find', cwd, nameQuery, state.showDotfiles, state.showIgnored, nameLimit],
    queryFn: ({ signal }) => api.workspaceFindFiles(cwd, nameQuery, { showDotfiles: state.showDotfiles, showIgnored: state.showIgnored, limit: nameLimit, signal }),
    enabled: visible && state.mode === 'names' && !!nameQuery, staleTime: 15_000
  });
  const contentQ = useQuery({
    queryKey: ['workspace-search', cwd, contentQuery, state.caseSensitive, state.wholeWord, state.regex, state.include, state.exclude, searchLimit],
    queryFn: ({ signal }) => api.workspaceSearch(cwd, contentQuery, { caseSensitive: state.caseSensitive, wholeWord: state.wholeWord, regex: state.regex, include: state.include, exclude: state.exclude, maxResults: searchLimit, signal }),
    enabled: visible && state.mode === 'contents' && !!contentQuery, staleTime: 15_000
  });
  const historyQ = useQuery({ enabled:visible,refetchOnWindowFocus:true,queryKey: ['workspace-file-history', cwd], queryFn: () => api.workspaceHistory(cwd), staleTime: 60_000 });
  const gitQ = useQuery({ enabled:visible,refetchOnWindowFocus:true,queryKey: ['workspace-git-status', cwd], queryFn: () => api.workspaceGitStatus(cwd), staleTime: 15_000 });
  const git = useMemo(() => {
    const map = new Map<string, string>(); const priority: Record<string, number> = { M: 4, D: 3, A: 2, R: 2, U: 1 };
    const status = gitQ.data;
    for (const file of [...(status?.staged ?? []), ...(status?.unstaged ?? []), ...(status?.untracked ?? []).map(item => ({ ...item, status: 'U' }))]) {
      let path = file.path.replace(/\\/g, '/'); const value = file.status === '?' ? 'U' : file.status;
      while (path) { if (!map.has(path) || (priority[value] ?? 0) > (priority[map.get(path)!] ?? 0)) map.set(path, value); path = parent(path); }
    }
    return map;
  }, [gitQ.data]);

  const applyChanges = (changes: WorkspacePathChange[]) => {
    if (!changes.length) return;
    const mapPath = (path: string) => {
      for (const change of changes) if (path === change.from || path.startsWith(change.from + '/')) {
        if (change.to) return change.to + path.slice(change.from.length);
        if (change.deleted) return '';
      }
      return path;
    };
    update(previous => ({ expanded: [...new Set(previous.expanded.map(mapPath).filter(Boolean))] }));
    setSelected(previous => new Set([...previous].map(mapPath).filter(Boolean)));
    setCollapsed(previous => new Set([...previous].map(mapPath).filter(Boolean)));
    setFocused(mapPath); setFocusKey(mapPath);
  };
  useEffect(() => {
    if(!visible || !active)return;
    const renew = () => { if (document.visibilityState === 'visible') void api.workspaceWatch(cwd).catch(() => { }); };
    const catchUp = () => { renew(); if (document.visibilityState === 'visible') { void qc.refetchQueries({ queryKey: ['workspace-tree', cwd],type:'active',stale:true },{cancelRefetch:false}); void qc.refetchQueries({ queryKey: ['workspace-find', cwd],type:'active',stale:true },{cancelRefetch:false}); void qc.refetchQueries({ queryKey: ['workspace-search', cwd],type:'active',stale:true },{cancelRefetch:false}); void qc.refetchQueries({ queryKey: ['workspace-file-history', cwd],type:'active',stale:true },{cancelRefetch:false}); } };
    const refreshSearch = () => { void qc.invalidateQueries({ queryKey: ['workspace-find', cwd], refetchType: 'active' }, { cancelRefetch: false }); void qc.invalidateQueries({ queryKey: ['workspace-search', cwd], refetchType: 'active' }, { cancelRefetch: false }); };
    const changed = (event: Event) => {
      const detail = (event as CustomEvent<{ cwd?: string; changes?: WorkspacePathChange[] }>).detail;
      if (detail?.cwd && !pathsMatch(detail.cwd, cwd)) return;
      if (detail?.changes) applyChanges(detail.changes);
    };
    catchUp(); const interval = setInterval(renew, 60_000);
    document.addEventListener('visibilitychange', catchUp); window.addEventListener('tako:workspace-files-changed', changed);
    return () => { clearInterval(interval); document.removeEventListener('visibilitychange', catchUp); window.removeEventListener('tako:workspace-files-changed', changed); };
  }, [cwd, qc, visible, active]);
  useEffect(() => { setCollapsed(new Set()); setSearchLimit(2000); }, [contentQuery, state.caseSensitive, state.wholeWord, state.regex, state.include, state.exclude]);
  useEffect(() => setNameLimit(150), [nameQuery, state.showDotfiles, state.showIgnored]);
  useEffect(() => {
    if (!active || !focusContentsNonce) return;
    setSearchOpen(true); update({ mode: 'contents' }); requestAnimationFrame(() => { input.current?.focus(); input.current?.select(); onContentsFocused?.(); });
  }, [focusContentsNonce, active]);
  const reveal = (path: string, flash = false) => {
    path = path.replace(/\\/g, '/');
    pendingReveal.current = {path, flash};
    const parents: string[] = []; let dir = parent(path); while (dir) { parents.push(dir); dir = parent(dir); }
    update(prev => ({ rootOpen: true, expanded: [...new Set([...prev.expanded, ...parents])] })); setFocused(path); setFocusKey(path); setSelected(new Set([path]));
  };
  useEffect(() => { if (active && activeFilePath && state.autoReveal && !pendingReveal.current && (!revealRequest || manualRevealSeen.current === revealRequest.nonce)) reveal(activeFilePath); }, [activeFilePath, state.autoReveal, active]);
  useEffect(() => {
    if (!active || !revealRequest || manualRevealSeen.current === revealRequest.nonce) return;
    manualRevealSeen.current = revealRequest.nonce;
    setSearchOpen(false); setInline(null);
    update({ mode: 'names', query: '', contentQuery: '' });
    reveal(revealRequest.path, true);
  }, [revealRequest?.nonce, active]);
  useEffect(() => () => clearTimeout(hoverTimer.current), []);

  const rows = useMemo<Row[]>(() => {
    if (state.mode === 'contents') {
      if (!contentQuery || contentQuery !== state.contentQuery.trim() || contentQ.isError) return [];
      return (contentQ.data?.files ?? []).flatMap(file => [
        { entry: { ...entryFor(file.path), size: file.matches?.length ?? 0 }, depth: 1, kind: 'entry' as const, group: true, context: parent(file.path) },
        ...(!collapsed.has(file.path) ? (file.matches ?? []).map(match => ({ entry: entryFor(file.path), depth: 2, kind: 'entry' as const, match })) : []),
      ]);
    }
    if (state.query.trim()) {
      if (nameQuery !== state.query.trim() || nameQ.isError) return [];
      return (nameQ.data?.items ?? []).map(entry => ({ entry: { ...entry, is_dir: false, size: 0 }, depth: 1, kind: 'entry' as const, context: entry.dir }));
    }
    if (inline) {
      const result: Row[] = tree.rows.slice();
      const index = inline.action === 'rename' ? result.findIndex(row => row.entry.path === inline.path && row.kind === 'entry') : inline.directory ? result.findIndex(row => row.entry.path === inline.directory && row.kind === 'entry') + 1 : 0;
      const editing: Row = { entry: entryFor(inline.action === 'rename' ? inline.path : join(inline.directory, '.new-entry')), depth: inline.directory.split('/').filter(Boolean).length + 1, kind: 'entry', edit: true };
      if (index >= 0) result.splice(index, inline.action === 'rename' ? 1 : 0, editing);
      else result.unshift(editing);
      return result;
    }
    return tree.rows;
  }, [state.mode, state.query, state.contentQuery, nameQuery, contentQuery, nameQ.data, nameQ.isError, contentQ.data, contentQ.isError, collapsed, tree.rows, inline]);
  const virtual = useVirtualizer({
    count: rows.length, getScrollElement: () => scroll.current, useAnimationFrameWithResizeObserver: true, estimateSize: index => rows[index]?.edit ? (inline?.error ? 130 : 100) : matchMedia('(pointer: coarse)').matches ? 34 : 26, overscan: 12,
    getItemKey: index => `${rows[index].entry.path}:${rows[index].edit ? 'edit' : rows[index].kind}:${rows[index].match?.line ?? ''}:${rows[index].match?.column ?? ''}`
  });
  useEffect(() => {
    if (!inline) return;
    virtual.measure();
    const index = rows.findIndex(row => row.edit);
    if (index >= 0) virtual.scrollToIndex(index, { align: 'auto' });
  }, [inline?.action, inline?.path, inline?.directory, inline?.error, tree.rows]);
  useEffect(() => {
    const request = pendingReveal.current;
    if (!active || !request || state.mode !== 'names' || state.query) return;
    let index = rows.findIndex(row => row.entry.path === request.path && row.kind === 'entry');
    if (index < 0 && (tree.loading || rows.some(row => row.kind === 'loading'))) return;
    if (index < 0) {
      let ancestor = parent(request.path);
      while (ancestor && index < 0) { index = rows.findIndex(row => row.entry.path === ancestor && row.kind === 'entry'); ancestor = parent(ancestor); }
    }
    pendingReveal.current = null;
    if (index < 0) return;
    const path = rows[index].entry.path;
    setSelected(new Set([path])); setFocused(path); setFocusKey(path);
    if (request.flash) setFlashingPath(path);
    const frame = requestAnimationFrame(() => virtual.scrollToIndex(index, { align: request.flash ? 'center' : 'auto' }));
    return () => cancelAnimationFrame(frame);
  }, [rows, state.mode, state.query, active, tree.loading]);
  const toggle = (path: string) => update(prev => ({ expanded: prev.expanded.includes(path) ? prev.expanded.filter(item => item !== path) : [...prev.expanded, path] }));
  const toggleGroup = (path: string) => setCollapsed(prev => { const next = new Set(prev); next.has(path) ? next.delete(path) : next.add(path); return next; });
  const refresh = () => { for (const key of ['workspace-tree', 'workspace-find', 'workspace-search', 'workspace-file-history', 'workspace-git-status']) void qc.invalidateQueries({ queryKey: [key, cwd] }, { cancelRefetch: false }); };
  const operate = async (operation: Omit<Operation, 'cwd'>) => {
    if (busy) throw new Error(t('explorer.operationBusy', 'Wait for the current operation to finish.'));
    setBusy(true); setError('');
    try {
      const result = onFileOperation ? await onFileOperation({ ...operation, cwd }) : await api.workspaceFileOperation({ ...operation, cwd });
      if (result) {
        applyChanges(result.changes ?? []);
        qc.setQueryData(['workspace-file-history', cwd], result.history);
        for (const dir of result.dirs ?? []) void qc.invalidateQueries({ queryKey: ['workspace-tree', cwd, dir], exact: true }, { cancelRefetch: false });
      } else void qc.invalidateQueries({ queryKey: ['workspace-tree', cwd] });
      void qc.invalidateQueries({ queryKey: ['workspace-find', cwd] }); void qc.invalidateQueries({ queryKey: ['workspace-search', cwd] });
      return result;
    } finally { setBusy(false); }
  };
  const run = (fn: () => void | Promise<unknown>) => { Promise.resolve().then(fn).catch(reason => setError(reason instanceof Error ? reason.message : String(reason))); };
  const selectedPaths = () => [...selectedRef.current];
  const startInline = (action: 'create_file' | 'create_folder' | 'rename', entry?: WorkspaceTreeEntry | null) => {
    const directory = action === 'rename' ? parent(entry!.path) : entry?.is_dir ? entry.path : parent(entry?.path ?? '');
    const parents: string[] = []; let ancestor = directory; while (ancestor) { parents.push(ancestor); ancestor = parent(ancestor); }
    update(prev => ({ mode: 'names', query: '', rootOpen: true, expanded: [...new Set([...prev.expanded, ...parents])] }));
    setInline({ action, path: entry?.path ?? '', directory, value: action === 'rename' ? entry!.name : '' });
  };
  const submitInline = async () => {
    if (!inline || busy) return;
    const value = inline.value.trim();
    if (!value || /[\\/]/.test(value) || value === '.' || value === '..') { setInline({ ...inline, error: t('explorer.validName', 'Enter a name without slashes.') }); return; }
    const target = join(inline.directory, value);
    if (inline.action === 'rename' && target === inline.path) { setInline(null); return; }
    try { await operate({ action: inline.action, path: inline.action === 'rename' ? inline.path : target, target: inline.action === 'rename' ? target : undefined }); setInline(null); reveal(target); if (inline.action === 'create_file') onOpenFile?.(cwd, target, { preview: false }); }
    catch (reason) { setInline(current => current && ({ ...current, error: String(reason instanceof Error ? reason.message : reason) })); }
  };
  const remove = async (paths: string[], permanent = false) => {
    if (!paths.length) return;
    if (!await showConfirm({ title: t('explorer.delete', 'Delete'), description: permanent ? t('explorer.permanentDeleteConfirm', 'Permanently delete {{count}} selected item(s)? This cannot be undone.', { count: paths.length }) : t('explorer.recycleConfirm', 'Move {{count}} selected item(s) to the Recycle Bin?', { count: paths.length }), danger: true, confirmLabel: t('explorer.delete', 'Delete') })) return;
    await operate({ action: 'delete', path: paths[0], paths, permanent }); setSelected(new Set());
  };
  const copy = async (paths: string[], cut = false) => {
    if (!paths.length) return;
    clipboard = { cwd, paths, cut }; setClipboardVersion(value => value + 1);
    if (!localStorage.getItem('tako_device_token')) await api.workspaceDesktopAction(cwd, paths, cut ? 'cut' : 'copy');
  };
  const paste = async (directory: string) => {
    // The system clipboard can change in another application after an Explorer copy.
    if (!localStorage.getItem('tako_device_token')) {
      if (busy) return;
      setBusy(true); setError('');
      try {
        const result = await api.workspacePaste(cwd, directory);
        applyChanges(result.changes ?? []);
        qc.setQueryData(['workspace-file-history', cwd], result.history);
        window.dispatchEvent(new CustomEvent('tako:workspace-files-changed', { detail: { cwd, changes: result.changes } }));
        clipboard = null; setClipboardVersion(value => value + 1); refresh();
      } finally { setBusy(false); }
      return;
    }
    if (!clipboard) return;
    await operate({ action: clipboard.cut ? 'move' : 'copy', path: clipboard.paths[0], paths: clipboard.paths, source_cwd: clipboard.cwd, target: directory });
    if (clipboard.cut) { clipboard = null; setClipboardVersion(value => value + 1); }
  };
  const move = async (paths: string[]) => {
    if (!paths.length) return;
    const target = await showPrompt({ title: t('explorer.moveTo', 'Move to Folder'), description: t('explorer.moveDirectory', 'Destination folder, relative to this workspace (leave empty for root):'), defaultValue: '', allowEmpty: true });
    if (target === null) return;
    await operate({ action: 'move', path: paths[0], paths, target: target.trim().replace(/\\/g, '/') });
  };
  const download = async (entry: WorkspaceTreeEntry) => {
    const token = p2pSession.isActive() ? null : localStorage.getItem('tako_device_token');
    const url = entry.is_dir ? `/api/v1/workspace/archive?${new URLSearchParams({ cwd, path: entry.path })}` : api.workspaceFileRawUrl(cwd, entry.path);
    const response = await takoFetch(url, { credentials: 'include', headers: token ? { Authorization: `Bearer ${token}` } : {} });
    if (!response.ok) throw new Error(`Download failed (HTTP ${response.status})`);
    const objectURL = URL.createObjectURL(await response.blob()); const link = document.createElement('a'); link.href = objectURL; link.download = entry.name + (entry.is_dir ? '.zip' : ''); link.click(); setTimeout(() => URL.revokeObjectURL(objectURL), 30_000);
  };
  const upload = async (files: { file: File; path: string }[], directory: string, emptyDirectories: string[] = []) => {
    setBusy(true); setError('');
    try { const result = await api.workspaceImport(cwd, directory, files, emptyDirectories); qc.setQueryData(['workspace-file-history', cwd], result.history); refresh(); }
    finally { setBusy(false); }
  };
  const open = (row: Row, permanent = false, splitRight = false) => {
    if (row.kind !== 'entry') return;
    if (row.group) toggleGroup(row.entry.path);
    else if (row.entry.is_dir) toggle(row.entry.path);
    else onOpenFile?.(cwd, row.entry.path, { preview: !permanent, splitRight, line: row.match?.line });
  };
  const select = (event: React.MouseEvent, row: Row, index: number) => {
    const path = row.entry.path;
    if(!row.entry.is_dir && !row.group)warmEditorOnIntent(path);
    setFocused(path); setFocusKey(rowIdentity(row));
    if (event.shiftKey && anchor.current) {
      const start = rows.findIndex(item => item.entry.path === anchor.current);
      if (start >= 0) setSelected(new Set(rows.slice(Math.min(start, index), Math.max(start, index) + 1).filter(item => item.kind === 'entry').map(item => item.entry.path)));
    } else if (event.ctrlKey || event.metaKey || mobileSelect) {
      setSelected(prev => { const next = new Set(prev); next.has(path) ? next.delete(path) : next.add(path); return next; }); anchor.current = path;
    } else { setSelected(new Set([path])); anchor.current = path; open(row); }
    scroll.current?.focus({ preventScroll: true });
  };
  const openMenu = (event: React.MouseEvent<HTMLElement>, entry: WorkspaceTreeEntry | null) => {
    event.preventDefault(); event.stopPropagation();
    if (entry) { if (!selected.has(entry.path)) setSelected(new Set([entry.path])); setFocused(entry.path); setFocusKey(entry.path); }
    const rect = event.currentTarget.getBoundingClientRect();
    setMenu({ entry, x: event.clientX || rect.left, y: event.clientY || rect.bottom, anchor: scroll.current ?? event.currentTarget });
  };
  const targetDirectory = () => { const entry = rows.find(row => row.entry.path === focused)?.entry; return entry?.is_dir ? entry.path : parent(focused); };
  const duplicate = async (entry: WorkspaceTreeEntry) => {
    const name = await showPrompt({ title: t('explorer.duplicate', 'Duplicate'), description: t('explorer.newName', 'New name'), defaultValue: entry.name });
    if (name && !/[\\/]/.test(name)) await operate({ action: 'duplicate', path: entry.path, target: join(parent(entry.path), name) });
  };
  const remote = !!localStorage.getItem('tako_device_token');
  const items: ExplorerMenuItem[] = [];
  if (menu) {
    const entry = menu.entry; const directory = entry?.is_dir ? entry.path : parent(entry?.path ?? ''); const paths = entry && selected.has(entry.path) ? selectedPaths() : entry ? [entry.path] : [];
    const item = (id: string, label: string, icon: React.ReactNode, fn: () => void | Promise<unknown>, extra: Partial<ExplorerMenuItem> = {}) => items.push({ id, label, icon, run: () => run(fn), ...extra });
    item('new-file', t('explorer.newFile', 'New File'), <FilePlus />, () => startInline('create_file', entry));
    item('new-folder', t('explorer.newFolder', 'New Folder'), <FolderPlus />, () => startInline('create_folder', entry));
    if (entry) {
      if (!remote && paths.length === 1) item('copy', t('explorer.copy', 'Copy'), <Copy />, () => copy(paths), { shortcut: 'Ctrl+C', separator: true });
      item('copy-path', paths.length > 1 ? t('explorer.copyPaths', 'Copy Paths') : t('explorer.copyPath', 'Copy Path'), <Copy />, () => navigator.clipboard.writeText(paths.map(absolute).join('\n')), { separator: remote || paths.length !== 1 });
      item('copy-relative', paths.length > 1 ? t('explorer.copyRelativePaths', 'Copy Relative Paths') : t('explorer.copyRelativePath', 'Copy Relative Path'), <Copy />, () => navigator.clipboard.writeText(paths.join('\n')));
      if (!entry.is_dir && paths.length === 1) item('duplicate', t('explorer.duplicate', 'Duplicate'), <Files />, () => duplicate(entry));
      if (entry.is_dir) {
        if (onAddProject) item('project', t('explorer.addAsProject', 'Add as Project'), <FolderPlus />, () => onAddProject(absolute(entry.path)));
        if (onOpenTerminal) item('terminal', t('explorer.openInTerminal', 'Open in Terminal'), <SquareTerminal />, () => onOpenTerminal(absolute(directory)));
        if (expanded.has(entry.path)) item('collapse', t('explorer.collapseFolder', 'Collapse Folder'), <ListCollapse />, () => update(prev => ({ expanded: prev.expanded.filter(path => path !== entry.path) })));
        item('find', t('explorer.findInFolder', 'Find in Folder'), <Search />, () => { update({ mode: 'contents', include: `${entry.path}/**` }); setFilters(true); setSearchOpen(true); requestAnimationFrame(() => input.current?.focus()); });
      } else if (paths.length === 1) {
        item('view', t('explorer.viewFile', 'View File'), <File />, () => onOpenFile?.(cwd, entry.path, { preview: false }));
      }
      if (remote && paths.length === 1) item('download', t('explorer.download', 'Download'), <Download />, () => download(entry));
      if (!remote && paths.length === 1) {
        if (!entry.is_dir) item('open-with', t('explorer.openWith', 'Open With…'), <ExternalLink />, () => api.workspaceDesktopAction(cwd, [entry.path], 'open-with'));
      }
      if (paths.length === 1) item('reveal', fileManagerRevealLabel(), <ExternalLink />, () => api.workspaceReveal(cwd, entry.path), {disabled: !canRevealLocalFile()});
      if (paths.length === 1) item('rename', t('explorer.rename', 'Rename'), <Pencil />, () => startInline('rename', entry), { shortcut: 'F2', separator: true });
      item('delete', t('explorer.delete', 'Delete'), <Trash2 />, () => remove(paths), { danger: true, shortcut: 'Del', separator: paths.length > 1 });
    }
  }
  useEffect(()=>{
    const row=rows.find(item=>item.kind==='entry'&&item.entry.path===focused);
    if(active && row && !row.entry.is_dir && !row.group)warmEditorOnIntent(focused);
  },[focused, active]);
  const selectedEntry = selected.size === 1 ? rows.find(row => row.kind === 'entry' && selected.has(row.entry.path))?.entry : undefined;
  const toolbarActions = [
    { id: 'upload', label: t('explorer.uploadFiles', 'Upload Files'), icon: <Upload />, run: () => { fileInput.current!.dataset.directory = targetDirectory(); fileInput.current?.click(); } },
    { id: 'upload-folder', label: t('explorer.uploadFolder', 'Upload Folder'), icon: <FolderPlus />, run: () => { folderInput.current!.dataset.directory = targetDirectory(); folderInput.current?.click(); } },
    { id: 'copy', label: t('explorer.copy', 'Copy'), icon: <Copy />, disabled: !selected.size, run: () => copy(selectedPaths()) },
    { id: 'cut', label: t('explorer.cut', 'Cut'), icon: <Scissors />, disabled: !selected.size, run: () => copy(selectedPaths(), true) },
    { id: 'paste', label: t('explorer.paste', 'Paste'), icon: <ClipboardPaste />, disabled: remote && !clipboard, run: () => paste(targetDirectory()) },
    { id: 'move', label: t('explorer.moveTo', 'Move to Folder'), icon: <MoveRight />, disabled: !selected.size, run: () => move(selectedPaths()) },
    { id: 'duplicate', label: t('explorer.duplicate', 'Duplicate'), icon: <Files />, disabled: !selectedEntry, run: () => selectedEntry && duplicate(selectedEntry) },
    { id: 'download', label: t('explorer.download', 'Download'), icon: <Download />, disabled: !selectedEntry, run: () => selectedEntry && download(selectedEntry) },
    { id: 'split', label: t('explorer.openToSide', 'Open to the Side'), icon: <Files />, disabled: !selectedEntry || selectedEntry.is_dir, run: () => selectedEntry && onOpenFile?.(cwd, selectedEntry.path, { preview: false, splitRight: true }) },
    ...(!remote ? [{ id: 'open', label: t('explorer.openExternal', 'Open in Default Application'), icon: <ExternalLink />, disabled: !selectedEntry, run: () => selectedEntry && api.workspaceDesktopAction(cwd, [selectedEntry.path], 'open') }] : []),
    { id: 'select', label: mobileSelect ? t('explorer.finishSelection', 'Finish Selecting') : t('explorer.selectItems', 'Select Items'), icon: <Check />, run: () => setMobileSelect(value => !value) },
  ];
  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.target instanceof HTMLInputElement || inline) return;
    const ctrl = event.ctrlKey || event.metaKey; const path = focused; const index = rows.findIndex(row => rowIdentity(row) === focusKey && row.kind === 'entry'); const row = rows[index];
    const handled = ['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'Enter', 'F2', 'Delete', 'Escape', 'ContextMenu'].includes(event.key) || (event.shiftKey && event.key === 'F10') || (ctrl && ['a', 'c', 'x', 'v', 'z', 'y'].includes(event.key.toLowerCase()));
    if (!handled) return; event.preventDefault(); event.stopPropagation();
    if (ctrl) {
      const key = event.key.toLowerCase();
      if (key === 'a') setSelected(new Set(rows.filter(item => item.kind === 'entry' && !item.match).map(item => item.entry.path)));
      if (key === 'c' || key === 'x') run(() => copy(selectedPaths(), key === 'x'));
      if (key === 'v') run(() => paste(targetDirectory()));
      if (key === 'z' || key === 'y') run(() => operate({ action: key === 'y' || event.shiftKey ? 'redo' : 'undo', path: '' }));
      return;
    }
    if (event.key === 'Escape') { setSelected(new Set()); setMobileSelect(false); return; }
    if (event.key === 'Delete') { run(() => remove(selectedPaths(), event.shiftKey)); return; }
    if (!row && !['Home', 'End', 'ArrowDown', 'ArrowUp'].includes(event.key)) return;
    if (event.key === 'F2') { startInline('rename', row.entry); return; }
    if (event.key === 'Enter') { open(row, true); return; }
    if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) { const rect = scroll.current!.getBoundingClientRect(); setMenu({ entry: row.entry, anchor: scroll.current!, x: rect.left + 20, y: rect.top + 20 }); return; }
    if (event.key === 'ArrowRight' && (row.entry.is_dir || row.group) && !(row.group ? !collapsed.has(path) : expanded.has(path))) { row.group ? toggleGroup(path) : toggle(path); return; }
    if (event.key === 'ArrowRight' && !row.entry.is_dir && !row.group) return;
    if (event.key === 'ArrowLeft') {
      if ((row.entry.is_dir && expanded.has(path)) || (row.group && !collapsed.has(path))) { row.group ? toggleGroup(path) : toggle(path); return; }
      const directoryIndex = rows.findIndex(item => row.match ? item.group && item.entry.path === path : item.entry.path === parent(path)); if (directoryIndex >= 0) { setFocused(rows[directoryIndex].entry.path); setFocusKey(rowIdentity(rows[directoryIndex])); setSelected(new Set([rows[directoryIndex].entry.path])); virtual.scrollToIndex(directoryIndex); } return;
    }
    let next = event.key === 'Home' ? 0 : event.key === 'End' ? rows.length - 1 : Math.max(0, Math.min(rows.length - 1, index + (event.key === 'ArrowUp' ? -1 : 1)));
    const direction = event.key === 'ArrowUp' || event.key === 'End' ? -1 : 1;
    while (rows[next] && rows[next].kind !== 'entry') next += direction;
    if (rows[next]) { setFocused(rows[next].entry.path); setFocusKey(rowIdentity(rows[next])); if (event.shiftKey && index >= 0) setSelected(prev => new Set([...prev, ...rows.slice(Math.min(index, next), Math.max(index, next) + 1).filter(item => item.kind === 'entry').map(item => item.entry.path)])); else setSelected(new Set([rows[next].entry.path])); anchor.current = rows[next].entry.path; virtual.scrollToIndex(next, { align: 'auto' }); }
  };
  const onDrop = (event: React.DragEvent, directory: string) => {
    event.preventDefault(); event.stopPropagation(); clearTimeout(hoverTimer.current); hoverPath.current = null;
    // Browser drag stores are readable only during the synchronous drop callback.
    const internal = event.dataTransfer.getData(dragType);
    const shouldCopy = event.ctrlKey || event.altKey;
    const droppedEntries = [...event.dataTransfer.items].map(item => item.webkitGetAsEntry()).filter(Boolean);
    const droppedFiles = [...event.dataTransfer.files];
    run(async () => {
      if (internal) { const data = JSON.parse(internal) as Clipboard; await operate({ action: shouldCopy ? 'copy' : 'move', path: data.paths[0], paths: data.paths, source_cwd: data.cwd, target: directory }); }
      else {
        const files: { file: File; path: string }[] = []; const directories: string[] = [];
        type FileEntry = { name: string; isFile: boolean; isDirectory: boolean; file: (ok: (file: File) => void, fail: (error: unknown) => void) => void; createReader: () => { readEntries: (ok: (entries: FileEntry[]) => void, fail: (error: unknown) => void) => void } };
        const walk = async (entry: FileEntry, prefix: string) => {
          const path = join(prefix, entry.name);
          if (entry.isFile) files.push({ path, file: await new Promise<File>((resolve, reject) => entry.file(resolve, reject)) });
          else if (entry.isDirectory) { directories.push(path); const reader = entry.createReader(); for (;;) { const children = await new Promise<FileEntry[]>((resolve, reject) => reader.readEntries(resolve, reject)); if (!children.length) break; for (const child of children) await walk(child, path); } }
        };
        const entries = droppedEntries as unknown as FileEntry[];
        if (entries.length) for (const entry of entries) await walk(entry, '');
        else for (const file of droppedFiles) files.push({ file, path: file.name });
        if (files.length || directories.length) await upload(files, directory, directories);
      }
    });
  };
  const dragOver = (event: React.DragEvent, entry?: WorkspaceTreeEntry) => {
    if (![...event.dataTransfer.types].some(type => type === dragType || type === 'Files')) return;
    event.preventDefault(); event.stopPropagation(); event.dataTransfer.dropEffect = event.ctrlKey || event.altKey ? 'copy' : 'move';
    const rect = scroll.current?.getBoundingClientRect(); if (rect && scroll.current) { if (event.clientY < rect.top + 35) scroll.current.scrollTop -= 15; if (event.clientY > rect.bottom - 35) scroll.current.scrollTop += 15; }
    const destination = entry?.is_dir ? entry.path : null;
    if (hoverPath.current !== destination) {
      clearTimeout(hoverTimer.current); hoverPath.current = destination;
      if (destination && !expanded.has(destination)) hoverTimer.current = setTimeout(() => update(prev => ({ expanded: [...new Set([...prev.expanded, destination])] })), 650);
    }
  };
  const searchError = state.mode === 'names' && state.query.trim() ? nameQ.error : state.mode === 'contents' && state.contentQuery.trim() ? contentQ.error : null;
  const searching = state.mode === 'contents' ? contentQ.isFetching : !!state.query.trim() && nameQ.isFetching;
  const newRow = inline && <div className="border-b border-white/5 px-2 py-1.5" style={{ paddingLeft: Math.min(6, inline.directory.split('/').filter(Boolean).length + 1) * 14 }}>
    <div className="mb-1 truncate text-[10px] text-[#888]">{inline.action === 'rename' ? t('explorer.rename', 'Rename') : inline.action === 'create_file' ? t('explorer.newFile', 'New File') : t('explorer.newFolder', 'New Folder')} · {inline.directory || basename(cwd)}</div>
    <input autoFocus aria-label={t('explorer.newName', 'New name')} value={inline.value} disabled={busy} className="w-full rounded border border-[#5478af] bg-[#202020] px-1 py-1 text-xs outline-none" onFocus={event => { if (inline.action === 'rename') event.target.setSelectionRange(0, inline.value.lastIndexOf('.') > 0 ? inline.value.lastIndexOf('.') : inline.value.length); }} onChange={event => setInline({ ...inline, value: event.target.value, error: undefined })} onKeyDown={event => { event.stopPropagation(); if (event.key === 'Enter') { event.preventDefault(); void submitInline(); } if (event.key === 'Escape') setInline(null); }} />
    {inline.error && <p role="alert" className="mt-1 text-[11px] text-rose-400">{inline.error}</p>}
    <div className="mt-1 flex justify-end gap-3 text-[11px]"><button disabled={busy} onClick={() => setInline(null)}>{t('common.cancel', 'Cancel')}</button><button disabled={busy} onClick={() => void submitInline()}>{t('common.save', 'Save')}</button></div>
  </div>;
  return <div className="flex h-full min-h-0 flex-col bg-[#171717] text-[#e5e5e5] select-none" aria-busy={busy || undefined}>
    <div data-explorer-toolbar="" className="flex h-7 min-h-7 shrink-0 items-center gap-1.5 px-2">
      <span className="min-w-0 flex-1 truncate text-xs font-medium" title={cwd}>{basename(cwd)}</span>
      <button className={buttonClass} aria-label={t('explorer.searchFiles', 'Search files')} aria-expanded={searchOpen} onClick={() => { setSearchOpen(value => !value); if (!searchOpen) requestAnimationFrame(() => input.current?.focus()); }}><Search /></button>
      <button className={buttonClass} aria-label={t('inspector.collapseAll', 'Collapse All')} onClick={() => state.mode === 'contents' ? setCollapsed(new Set(contentQ.data?.files?.map(file => file.path))) : update({ expanded: [] })}><ListCollapse /></button>
      <button className={buttonClass} aria-label={t('inspector.refreshExplorer', 'Refresh Explorer')} onClick={refresh}><RefreshCw className={tree.loading || searching ? 'animate-spin' : ''} /></button>
      <button className={buttonClass} aria-label={t('inspector.moreExplorerActions', 'More Explorer Actions')} aria-haspopup="menu" aria-expanded={Boolean(options)} onClick={event => { const rect = event.currentTarget.getBoundingClientRect(); setOptions({ entry: null, x: rect.right - 230, y: rect.bottom, anchor: event.currentTarget }); }}><Ellipsis /></button>
    </div>
    <RetainedOverlay>{options && <ExplorerContextMenu target={options} onClose={() => setOptions(null)} items={[
      ...(['showDotfiles', 'showIgnored', 'autoReveal'] as const).map(key => ({ id:key, label:key === 'showDotfiles' ? t('inspector.showDotfiles', 'Show Dotfiles') : key === 'showIgnored' ? t('inspector.showIgnored', 'Show Git-Ignored Files') : t('explorer.autoReveal', 'Reveal Active File'), icon:state[key] ? <Check /> : <span className="size-3.5" />, run:() => update({[key]:!state[key]}) })),
      {id:'new-file',label:t('explorer.newFile','New File'),icon:<FilePlus />,separator:true,run:() => startInline('create_file')},
      {id:'new-folder',label:t('explorer.newFolder','New Folder'),icon:<FolderPlus />,run:() => startInline('create_folder')},
      ...(historyQ.data?.undo ? [{id:'undo',label:t('explorer.undo','Undo'),icon:<Undo2 />,run:() => run(() => operate({action:'undo',path:''}))}] : []),
      ...(historyQ.data?.redo ? [{id:'redo',label:t('explorer.redo','Redo'),icon:<Redo2 />,run:() => run(() => operate({action:'redo',path:''}))}] : []),
      ...toolbarActions.filter(action => !action.disabled).map((action,index) => ({...action,separator:index === 0,run:() => run(action.run)})),
    ]} />}</RetainedOverlay>
    {searchOpen && <div data-explorer-search="" className="shrink-0 space-y-1.5 border-b border-white/[0.06] px-2 py-2">
      <div role="tablist" aria-label="Explorer search mode" className="flex rounded-md bg-[#262626] p-0.5">{(['names', 'contents'] as const).map(mode => <button key={mode} role="tab" aria-selected={state.mode === mode} onClick={() => { update({ mode }); requestAnimationFrame(() => input.current?.focus()); }} className={`h-6 flex-1 rounded text-xs ${state.mode === mode ? 'bg-[#404040]' : 'text-[#acacac]'}`}>{mode === 'names' ? t('inspector.modeNames', 'Names') : t('inspector.modeContents', 'Contents')}</button>)}</div>
      <div className="flex items-center gap-1 rounded border border-white/10 bg-[#202020] px-2"><Search size={13} className="shrink-0 text-[#888]" /><input ref={input} aria-label={state.mode === 'names' ? t('explorer.searchNames', 'Search file names') : t('explorer.searchContents', 'Search file contents')} value={state.mode === 'names' ? state.query : state.contentQuery} onChange={event => update(state.mode === 'names' ? { query: event.target.value } : { contentQuery: event.target.value })} placeholder={state.mode === 'names' ? t('explorer.searchNames', 'Search file names') : t('explorer.searchContents', 'Search file contents')} className="h-7 min-w-0 flex-1 bg-transparent text-xs outline-none" />{searching && <Loader2 size={13} className="animate-spin" />}{state.mode === 'contents' && <button aria-label={t('explorer.searchOptions', 'Search Options')} onClick={() => setFilters(value => !value)}><Ellipsis size={14} /></button>}</div>
      {state.mode === 'contents' && filters && <div className="space-y-1 text-[11px]"><div className="flex gap-3">{(['caseSensitive', 'wholeWord', 'regex'] as const).map(key => <label key={key} className="flex items-center gap-1"><input type="checkbox" checked={state[key]} onChange={event => update({ [key]: event.target.checked })} />{key === 'caseSensitive' ? 'Aa' : key === 'wholeWord' ? 'Ab' : '.*'}</label>)}</div><input aria-label="Include files" placeholder="Include: src/**" value={state.include} onChange={event => update({ include: event.target.value })} className="w-full rounded bg-[#262626] px-2 py-1 outline-none" /><input aria-label="Exclude files" placeholder="Exclude: **/vendor/**" value={state.exclude} onChange={event => update({ exclude: event.target.value })} className="w-full rounded bg-[#262626] px-2 py-1 outline-none" /></div>}
        </div>}
    {(error || searchError) && <div role="alert" className="shrink-0 border-b border-rose-500/20 px-2 py-2 text-[11px] text-rose-400">{error || String(searchError)}<button className="ml-2 underline" onClick={() => { setError(''); refresh(); }}>{t('common.retry', 'Retry')}</button></div>}
    {(selected.size > 1 || mobileSelect) && <div className="flex shrink-0 items-center gap-1 border-b border-white/10 px-2 py-1 text-[11px]"><span className="flex-1">{selected.size} {t('explorer.selected', 'selected')}</span><button className={buttonClass} aria-label={t('explorer.copy', 'Copy')} onClick={() => run(() => copy(selectedPaths()))}><Copy /></button><button className={buttonClass} aria-label={t('explorer.moveTo', 'Move to Folder')} onClick={() => run(() => move(selectedPaths()))}><MoveRight /></button><button className={buttonClass} aria-label={t('explorer.delete', 'Delete')} onClick={() => run(() => remove(selectedPaths()))}><Trash2 /></button><button onClick={() => { setMobileSelect(false); setSelected(new Set()); }}>×</button></div>}
    <div ref={scroll} role="tree" aria-label={t('explorer.files', 'Files')} aria-multiselectable="true" tabIndex={0} onKeyDown={onKeyDown} onContextMenu={event => openMenu(event, null)} onDragOver={event => dragOver(event)} onDrop={event => onDrop(event, '')} className="relative min-h-0 flex-1 overflow-auto outline-none [scrollbar-gutter:stable]">
      {state.mode === 'names' && !state.query.trim() && <button role="treeitem" aria-level={1} aria-expanded={state.rootOpen} onClick={() => update({ rootOpen: !state.rootOpen })} className="sticky top-0 z-10 flex h-7 w-full items-center gap-1 bg-[#171717] px-2 text-xs font-medium" onContextMenu={event => openMenu(event, null)}>{state.rootOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}<Folder size={14} /><span className="truncate">{basename(cwd)}</span></button>}
      <div style={{ height: virtual.getTotalSize(), position: 'relative', width: '100%' }}>
        {virtual.getVirtualItems().map(item => {
          // Fixed-height rows must not be measured while the inspector is hidden.
          const row = rows[item.index]; return <div ref={row.edit ? virtual.measureElement : undefined} data-index={item.index} key={item.key} style={{ position: 'absolute', top: 0, left: 0, width: '100%', height: row.edit ? 'auto' : item.size, transform: `translateY(${item.start}px)` }}>
            {row.edit ? newRow : <TreeRow row={row} selected={selected.has(row.entry.path)} focused={focusKey === rowIdentity(row)} flashing={flashingPath === row.entry.path} expanded={row.group ? !collapsed.has(row.entry.path) : expanded.has(row.entry.path)} status={git.get(row.entry.path)} cut={!!clipboard?.cut && clipboard.cwd === cwd && clipboard.paths.includes(row.entry.path)}
              onClick={event => select(event, row, item.index)} onDoubleClick={() => { if (!row.entry.is_dir && !row.group) open(row, true); }} onMenu={event => openMenu(event, row.entry)}
              onDragStart={event => { const paths = selected.has(row.entry.path) ? selectedPaths() : [row.entry.path]; event.dataTransfer.setData(dragType, JSON.stringify({ cwd, paths })); event.dataTransfer.effectAllowed = 'copyMove'; }}
              onDragOver={event => dragOver(event, row.entry)} onDrop={event => onDrop(event, row.entry.is_dir ? row.entry.path : parent(row.entry.path))} />}
          </div>;
        })}
      </div>
      {!rows.length && !searching && <p className="p-3 text-xs text-[#777]">{state.mode === 'contents' && !state.contentQuery.trim() ? t('explorer.enterQuery', 'Search for text in this workspace') : state.query.trim() || state.contentQuery.trim() ? t('explorer.noResults', 'No results') : ''}</p>}
    </div>
    {state.mode === 'names' && state.query.trim() && nameQ.data && <div className="shrink-0 border-t border-white/5 px-2 py-1 text-[10px] text-[#888]">{nameQ.data.items?.length ?? 0} / {nameQ.data.total}{(nameQ.data.items?.length ?? 0) < nameQ.data.total && (nameLimit < 25000 ? <button className="ml-2 text-[#ccc] underline" onClick={() => setNameLimit(limit => Math.min(25000, limit + 500))}>{t('explorer.loadMore', 'Load More')}</button> : <span className="ml-2">{t('explorer.refineSearch', 'Narrow your search for more results')}</span>)}</div>}
    {state.mode === 'contents' && contentQ.data && contentQuery && <div className="shrink-0 border-t border-white/5 px-2 py-1 text-[10px] text-[#888]">{contentQ.data.total_matches} {t('explorer.matches', 'matches')} · {contentQ.data.total_files} {t('explorer.files', 'Files')}{contentQ.data.truncated && (searchLimit < 25000 ? <button className="ml-2 underline" onClick={() => setSearchLimit(limit => Math.min(25000, limit + 5000))}>{t('explorer.loadMore', 'Load More')}</button> : <span className="ml-2">{t('explorer.refineSearch', 'Narrow your search for more results')}</span>)}</div>}
    {busy && <div role="status" className="flex shrink-0 items-center gap-2 px-2 py-1 text-[11px] text-[#aaa]"><Loader2 size={12} className="animate-spin" />{t('explorer.applying', 'Applying changes…')}</div>}
    <input ref={fileInput} type="file" multiple className="hidden" onChange={event => { const files = [...(event.target.files ?? [])].map(file => ({ file, path: file.name })); const directory = event.target.dataset.directory || ''; event.target.value = ''; run(() => upload(files, directory)); }} />
    <input ref={folderInput} type="file" multiple {...({ webkitdirectory: '' } as Record<string, string>)} className="hidden" onChange={event => { const files = [...(event.target.files ?? [])].map(file => ({ file, path: file.webkitRelativePath || file.name })); const directory = event.target.dataset.directory || ''; event.target.value = ''; run(() => upload(files, directory)); }} />
    <RetainedOverlay>{menu && <ExplorerContextMenu target={menu} items={items} onClose={() => setMenu(null)} />}</RetainedOverlay>
  </div>;
}
