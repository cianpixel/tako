import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { useVirtualizer } from '@tanstack/react-virtual';
import { AlertTriangle, ArrowDownUp, ArrowUp, Check, ChevronDown, ChevronRight, Copy, Ellipsis, ExternalLink, FileDiff, FileText, Folder, FolderOpen, GitBranch, GitGraph, List, ListTree, Loader2, Minus, Plus, RefreshCw, Search, Undo2, X } from 'lucide-react';
import { api, type GitActionResponse, type GitStatusResponse, type WorkspaceDiffTarget } from '../../api/client';
import { useTranslation } from '../../i18n';
import { pathsMatch } from '../../utils/workspaceNames';
import { copyTextToClipboard } from '../../utils/clipboard';
import { showConfirm, showPrompt } from '../AppDialog';
import { ExplorerContextMenu, type ExplorerMenuItem, type ExplorerMenuTarget } from './ExplorerContextMenu';
import { SourceControlComposer } from './SourceControlComposer';
import { SourceControlHistory } from './SourceControlHistory';
import { hydrateSourceControlStatus, runSourceControlAction, setSourceControlState, useSourceControlField } from './sourceControlState';
import { projectSourceRows, type ChangeArea, type SourceEntry, type SourceRow } from './sourceControlTree';

export type SourceControlPanelProps = {
  cwd?: string;
  onOpenDiff?: (cwd: string, target: WorkspaceDiffTarget, opts?: { preview?: boolean; splitRight?: boolean }) => void;
  onOpenFile?: (cwd: string, path: string, opts?: { preview?: boolean }) => void;
  onRevealInExplorer?: (path: string) => void;
  onBeforeDiscard?: (cwd: string, paths: string[]) => void | Promise<void>;
  onOpenPullRequests?: () => void;
};
const buttonClass = 'flex size-7 shrink-0 items-center justify-center rounded text-[#acacac] hover:bg-white/[0.08] hover:text-white disabled:opacity-30 [&>svg]:size-3.5';
const areaLabels: Record<ChangeArea, [string, string]> = { conflicts: ['sc.conflicts', 'Conflicts'], staged: ['inspector.stagedChanges', 'Staged Changes'], changes: ['inspector.changes', 'Changes'], branch: ['inspector.committedOnBranch', 'Committed on Branch'] };
const parentPath = (path: string) => path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';
const fileName = (path: string) => path.split('/').pop() || path;
type Actions = { toggle: (row: SourceRow) => void; select: (row: SourceRow, event: React.MouseEvent) => void; open: (entry: SourceEntry, permanent?: boolean, split?: boolean) => void; stage: (entries: SourceEntry[]) => void; unstage: (entries: SourceEntry[]) => void; discard: (entries: SourceEntry[]) => void; menu: (row: SourceRow, event: React.MouseEvent<HTMLElement>) => void; expandModule: (entry: SourceEntry) => void; moduleExpanded: (key: string) => boolean; viewAll: (row: SourceRow) => void };
const ChangeRow = React.memo(function ChangeRow({ row, view, selected, focused, busy, actions }: { row: SourceRow; view: 'list' | 'tree'; selected: boolean; focused: boolean; busy: boolean; actions: Actions }) {
  const { t } = useTranslation(); const { entry, area } = row;
  if (row.kind === 'note') return <div role="status" className="flex h-full items-center truncate pr-2 text-[11px] text-[#888]" style={{ paddingLeft: 10 + row.depth * 12 }}>{row.path}</div>;
  const folder = row.kind !== 'file'; const readOnly = area === 'branch' || area === 'conflicts';
  const actionEntries = row.entries.filter(entry => !entry.submodule || row.kind === 'file');
  const color = area === 'conflicts' ? '#e2c08d' : entry?.status === 'D' ? '#c74e39' : entry?.status === 'A' || entry?.untracked ? '#81b88b' : '#e2c08d';
  return <div role="treeitem" aria-level={row.depth + 1} aria-expanded={folder ? row.expanded : entry?.submodule ? actions.moduleExpanded(entry.key) : undefined} aria-selected={selected}
    data-sc-key={row.key} data-path={entry?.path} data-area={area} data-focused={focused || undefined}
    onClick={event => folder ? actions.toggle(row) : actions.select(row, event)} onDoubleClick={() => entry && !entry.submodule && actions.open(entry, true)} onContextMenu={event => actions.menu(row, event)}
    title={entry?.orig_path ? `${entry.orig_path} → ${entry.path}` : entry?.path || row.path}
    className={`group relative flex h-full min-w-0 cursor-default items-center gap-1.5 pr-2 text-xs ${selected ? 'bg-[#353b48]' : 'hover:bg-white/[0.045]'} ${focused ? 'outline outline-1 -outline-offset-1 outline-white/25' : ''}`}
    style={{ paddingLeft: row.kind === 'section' ? 8 : 10 + row.depth * 12 }}>
    {folder || entry?.submodule ? <span className="flex w-3 shrink-0">{folder ? row.expanded ? <ChevronDown size={12} /> : <ChevronRight size={12} /> : actions.moduleExpanded(entry!.key) ? <ChevronDown size={12} /> : <ChevronRight size={12} />}</span> : <span className="w-1 shrink-0" />}
    {row.kind === 'directory' ? row.expanded ? <FolderOpen size={14} className="shrink-0 text-[#aaa]" /> : <Folder size={14} className="shrink-0 text-[#aaa]" /> : entry?.submodule ? <GitBranch size={14} className="shrink-0 text-[#aaa]" /> : row.kind === 'file' ? <FileText size={14} className="shrink-0" style={{ color }} /> : null}
    <span className={`min-w-0 flex-1 truncate ${row.kind === 'section' ? 'text-[11px] font-semibold uppercase tracking-wide text-[#acacac]' : ''}`}>
      {row.kind === 'section' ? t(...areaLabels[area]) : fileName(row.path)}
      {entry && view === 'list' && parentPath(entry.path) && <span className="ml-1.5 text-[10px] text-[#888]">{parentPath(entry.path)}</span>}
      {entry?.submodule && <span className="ml-1.5 text-[10px] text-[#888]">{t('sc.submodule', 'submodule')}</span>}
    </span>
    {row.kind === 'section' ? <span className="text-[10px] text-[#888]">{row.entries.length}</span> : entry && <span className="flex shrink-0 gap-1 text-[10px] tabular-nums">
      {!!entry.additions && <span className="text-[#81b88b]">+{entry.additions}</span>}{!!entry.deletions && <span className="text-[#c74e39]">-{entry.deletions}</span>}<span style={{ color }}>{entry.conflict_kind || (entry.untracked ? 'U' : entry.status)}</span>
    </span>}
    <div className="flex h-full shrink-0 items-center gap-0.5 md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100">
      {!readOnly && <button type="button" disabled={busy || !actionEntries.length} aria-label={area === 'staged' ? t('inspector.unstage', 'Unstage') : t('inspector.stage', 'Stage')} onClick={event => { event.stopPropagation(); area === 'staged' ? actions.unstage(actionEntries) : actions.stage(actionEntries); }} className="flex size-6 items-center justify-center rounded hover:bg-white/10 disabled:opacity-30">{area === 'staged' ? <Minus size={13} /> : <Plus size={13} />}</button>}
      {area === 'changes' && !entry?.submodule && <button type="button" disabled={busy || !actionEntries.length} aria-label={t('inspector.discardBtn', 'Discard changes')} onClick={event => { event.stopPropagation(); actions.discard(actionEntries); }} className="flex size-6 items-center justify-center rounded text-[#aaa] hover:bg-white/10 hover:text-rose-400 disabled:opacity-30"><Undo2 size={12} /></button>}
      {row.kind === 'section' && area !== 'conflicts' && <button type="button" aria-label={t('inspector.viewAll', 'View all')} onClick={event => { event.stopPropagation(); actions.viewAll(row); }} className="flex size-6 items-center justify-center rounded hover:bg-white/10"><FileDiff size={12} /></button>}
      {row.kind !== 'section' && <button type="button" aria-label={t('explorer.fileActions', 'Actions for {{name}}', { name: fileName(row.path) })} onClick={event => actions.menu(row, event)} className="flex size-6 items-center justify-center rounded hover:bg-white/10"><Ellipsis size={13} /></button>}
    </div>
  </div>;
});

export function SourceControl(props: SourceControlPanelProps) {
  const { t } = useTranslation();
  return props.cwd ? <WorkspaceSourceControl key={props.cwd} {...props} cwd={props.cwd} /> : <p className="p-4 text-center text-xs text-[#888]">{t('inspector.selectWorkspaceGitHint', 'Select a Git workspace to view changes.')}</p>;
}
function WorkspaceSourceControl({ cwd, onOpenDiff, onOpenFile, onRevealInExplorer, onBeforeDiscard, onOpenPullRequests }: SourceControlPanelProps & { cwd: string }) {
  const { t } = useTranslation(); const client = useQueryClient(); const root = useRef<HTMLDivElement>(null); const scroll = useRef<HTMLDivElement>(null);
  const busy = useSourceControlField(cwd, 'busy'); const error = useSourceControlField(cwd, 'error'); const notice = useSourceControlField(cwd, 'notice');
  const view = useSourceControlField(cwd, 'view'); const base = useSourceControlField(cwd, 'base'); const scope = useSourceControlField(cwd, 'scope'); const pickedCommit = useSourceControlField(cwd, 'commit');
  const collapsedPaths = useSourceControlField(cwd, 'collapsed'); const selectedKeys = useSourceControlField(cwd, 'selected'); const graphOpen = useSourceControlField(cwd, 'graph');
  const [filter, setFilter] = useState(''); const [filterOpen, setFilterOpen] = useState(false); const [branchOpen, setBranchOpen] = useState(false); const [branchFilter, setBranchFilter] = useState('');
  const [moreOpen, setMoreOpen] = useState(false); const [scopeOpen, setScopeOpen] = useState(false); const [focused, setFocused] = useState(''); const anchor = useRef('');
  const [entryMenu, setEntryMenu] = useState<{ target: ExplorerMenuTarget; row: SourceRow } | null>(null);
  const [modules, setModules] = useState<string[]>([]); const [fallback, setFallback] = useState<WorkspaceDiffTarget | null>(null);
  const [selectionMode, setSelectionMode] = useState(false);
  const dropdown = useRef<HTMLDivElement>(null);
  const statusQ = useQuery({ queryKey: ['workspace-git-status', cwd], queryFn: () => api.workspaceGitStatus(cwd), staleTime: 15_000, refetchInterval: 60_000, refetchIntervalInBackground: false, refetchOnWindowFocus: true });
  const status = statusQ.data;
  const branchesQ = useQuery({ queryKey: ['workspace-git-branches', cwd], queryFn: () => api.workspaceGitBranches(cwd), enabled: branchOpen || moreOpen, staleTime: 0 });
  const compareQ = useQuery({ queryKey: ['workspace-git-compare', cwd, scope === 'commit' ? pickedCommit : base, scope === 'commit'], queryFn: () => api.workspaceGitCompare(cwd, scope === 'commit' ? { commit: pickedCommit } : { base }), enabled: !!status?.is_git && (scope === 'all' || (scope === 'commit' && !!pickedCommit)), staleTime: 15_000 });
  const fileHistoryQ = useQuery({ queryKey: ['workspace-file-history', cwd], queryFn: () => api.workspaceHistory(cwd), enabled: notice === 'discard', staleTime: 60_000 });
  const childQueries = useQueries({ queries: modules.map(path => ({ queryKey: ['workspace-git-status', `${cwd.replace(/[\\/]$/, '')}/${path}`], queryFn: () => api.workspaceGitStatus(`${cwd.replace(/[\\/]$/, '')}/${path}`), staleTime: 15_000 })) });
  const collapsed = useMemo(() => new Set(collapsedPaths), [collapsedPaths]); const selected = useMemo(() => new Set(selectedKeys), [selectedKeys]);
  const remote = !!localStorage.getItem('tako_device_token');
  const abs = (owner: string, path: string) => `${owner.replace(/[\\/]$/, '')}/${path}`;
  const modulePath = (entry: SourceEntry) => {
    const owner = entry.cwd.replace(/\\/g, '/').replace(/\/+$/, ''); const workspace = cwd.replace(/\\/g, '/').replace(/\/+$/, '');
    return pathsMatch(owner, workspace) ? entry.path : owner.slice(workspace.length + 1) + '/' + entry.path;
  };
  const showError = (reason: unknown) => setSourceControlState(cwd, { error: reason instanceof Error ? reason.message : String(reason) });
  const attempt = (fn: () => void | Promise<unknown>) => { Promise.resolve().then(fn).catch(showError); };
  const run = (label: string, fn: () => Promise<GitStatusResponse | GitActionResponse | void>, owner = cwd) => runSourceControlAction(client, cwd, label, pathsMatch(owner, cwd) ? fn : async () => {
    const result = await fn(); if (result) { const status = 'is_git' in result ? result : result.status; if (status) hydrateSourceControlStatus(client, owner, status); if ('history' in result && result.history) client.setQueryData(['workspace-file-history', owner], result.history); if ('warning' in result && result.warning) showError(result.warning); }
    await client.invalidateQueries({ queryKey: ['workspace-git-status', owner] });
  });
  const refresh = () => { for (const key of ['workspace-git-status', 'workspace-git-compare', 'workspace-git-history', 'workspace-git-branches']) void client.invalidateQueries({ queryKey: [key, cwd] }, { cancelRefetch: false }); };

  useEffect(() => {
    const renew = () => { if (document.visibilityState === 'visible') { void api.workspaceWatch(cwd).catch(() => { }); for (const path of modules) void api.workspaceWatch(abs(cwd, path)).catch(() => { }); } };
    renew(); const interval = setInterval(renew, 60_000); document.addEventListener('visibilitychange', renew);
    return () => { clearInterval(interval); document.removeEventListener('visibilitychange', renew); };
  }, [cwd, modules]);
  useEffect(() => {
    if (!branchOpen && !moreOpen && !scopeOpen) return;
    const outside = (event: PointerEvent) => { if (!dropdown.current?.contains(event.target as Node)) { setBranchOpen(false); setMoreOpen(false); setScopeOpen(false); } };
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') { setBranchOpen(false); setMoreOpen(false); setScopeOpen(false); } };
    window.addEventListener('pointerdown', outside, true); window.addEventListener('keydown', escape);
    return () => { window.removeEventListener('pointerdown', outside, true); window.removeEventListener('keydown', escape); };
  }, [branchOpen, moreOpen, scopeOpen]);

  const sections = useMemo(() => {
    const make = (items: GitStatusResponse['staged'] | undefined, area: ChangeArea, owner = cwd, untracked = false): SourceEntry[] => (items ?? []).map(entry => ({ ...entry, cwd: owner, area, key: `${owner}:${area}:${entry.path}`, untracked, originalPath: entry.orig_path }));
    const staged = make(status?.staged, 'staged'); const changes = [...make(status?.unstaged, 'changes'), ...make(status?.untracked, 'changes', cwd, true)]; const conflicts = make(status?.conflicts, 'conflicts');
    const branch = make(compareQ.data?.files, 'branch').map(entry => ({ ...entry, baseRef: scope === 'commit' ? undefined : compareQ.data?.base_ref, commit: scope === 'commit' ? pickedCommit : undefined }));
    const query = filter.trim().toLowerCase(); const sort = (items: SourceEntry[]) => items.filter(entry => !query || entry.path.toLowerCase().includes(query)).sort((a, b) => a.path.localeCompare(b.path));
    return [{ area: 'conflicts' as const, entries: sort(conflicts) }, { area: 'staged' as const, entries: sort(staged) }, { area: 'changes' as const, entries: sort(changes) }, { area: 'branch' as const, entries: sort(branch) }].filter(section => scope === 'commit' ? section.area === 'branch' : scope === 'staged' ? section.area === 'staged' : scope === 'unstaged' ? section.area === 'changes' || section.area === 'conflicts' : scope === 'uncommitted' ? section.area !== 'branch' : true);
  }, [status, compareQ.data, filter, scope, pickedCommit, cwd]);
  const rows = useMemo(() => {
    const projected = projectSourceRows(sections, view, collapsed); if (!modules.length) return projected;
    const output: SourceRow[] = [];
    const append = (row: SourceRow) => {
      output.push(row); const prefix = row.entry?.submodule ? modulePath(row.entry) : ''; const index = prefix ? modules.indexOf(prefix) : -1;
      if (index < 0) return;
      const child = childQueries[index]?.data; const owner = abs(cwd, prefix);
      const childSections = (['conflicts', 'staged', 'changes'] as const).map(area => ({ area, entries: (area === 'conflicts' ? child?.conflicts ?? [] : area === 'staged' ? child?.staged ?? [] : [...(child?.unstaged ?? []), ...(child?.untracked ?? [])]).map(entry => ({ ...entry, cwd: owner, area, untracked: entry.status === '?', key: `${owner}:${area}:${entry.path}`, originalPath: entry.orig_path })) }));
      const namespace = `${prefix}:${row.area}:`;
      if (!child || !child.is_git || child.error || !childSections.some(section => section.entries.length)) {
        const message = childQueries[index]?.error?.message || child?.error || (!child ? t('sc.loadingSubmodule', 'Loading submodule changes…') : !child.is_git ? t('sc.submoduleUnavailable', 'Submodule is not initialized') : t('sc.cleanSubmodule', 'No changes inside this submodule'));
        output.push({ key: namespace + 'note', kind: 'note', path: message, depth: row.depth + 1, area: row.area, entries: [] });
      }
      const childCollapsed = new Set([...collapsed].filter(key => key.startsWith(namespace)).map(key => key.slice(namespace.length)));
      for (const childRow of projectSourceRows(childSections, view, childCollapsed)) append({ ...childRow, key: namespace + childRow.key, depth: childRow.depth + row.depth + 1 });
    };
    for (const row of projected) append(row);
    return output;
  }, [sections, view, collapsed, modules, childQueries.map(query => `${query.dataUpdatedAt}:${query.status}`).join('|'), t]);
  const byKey = useMemo(() => new Map([...sections.flatMap(section => section.entries.map(entry => [entry.key, entry] as const)), ...rows.filter(row => row.entry).map(row => [row.key, row.entry!] as const)]), [rows, sections]);
  useEffect(() => { const next = selectedKeys.filter(key => byKey.has(key)); if (next.length !== selectedKeys.length) setSourceControlState(cwd, { selected: next }); }, [byKey, selectedKeys, cwd]);
  const selectedEntries = () => selectedKeys.map(key => byKey.get(key)).filter((entry): entry is SourceEntry => !!entry);
  const virtual = useVirtualizer({ count: rows.length, getScrollElement: () => scroll.current, estimateSize: index => rows[index]?.kind === 'section' ? 30 : matchMedia('(pointer: coarse)').matches ? 34 : 28, overscan: 12, getItemKey: index => rows[index].key });
  const eligible = (entries: SourceEntry[], area: 'staged' | 'changes') => entries.filter(entry => entry.area === area);
  const groups = (entries: SourceEntry[]) => { const result = new Map<string, SourceEntry[]>(); for (const entry of entries) result.set(entry.cwd, [...(result.get(entry.cwd) ?? []), entry]); return result; };
  const stage = async (entries: SourceEntry[]) => { for (const [owner, items] of groups(eligible(entries, 'changes'))) if (!await run('stage', () => api.workspaceGitStage(owner, items.map(entry => entry.path)), owner)) break; };
  const unstage = async (entries: SourceEntry[]) => { for (const [owner, items] of groups(eligible(entries, 'staged'))) if (!await run('unstage', () => api.workspaceGitUnstage(owner, items.flatMap(entry => entry.orig_path ? [entry.path, entry.orig_path] : [entry.path])), owner)) break; };
  const discard = async (entries: SourceEntry[]) => {
    const items = eligible(entries, 'changes').filter(entry => !entry.submodule); if (!items.length || busy) return;
    for (const [owner, group] of groups(items)) await onBeforeDiscard?.(owner, group.map(entry => entry.path));
    if (!await showConfirm({ title: t('inspector.discardTitle', 'Discard changes?'), description: t('sc.discardDescription', 'Discard local changes in {{count}} file(s)? Untracked files go to the Recycle Bin. An undo snapshot is kept.', { count: items.length }), danger: true, confirmLabel: t('inspector.discardBtn', 'Discard') })) return;
    for (const [owner, group] of groups(items)) {
      if (!await run('discard', async () => { await onBeforeDiscard?.(owner, group.map(entry => entry.path)); return api.workspaceGitDiscardMany(owner, group.map(entry => ({ path: entry.path, untracked: !!entry.untracked }))); }, owner)) break;
      if (pathsMatch(owner, cwd)) setSourceControlState(cwd, { notice: 'discard' });
    }
  };
  const undoDiscard = () => run('undo-discard', async () => {
    const history = await api.workspaceHistory(cwd);
    if (history.undo?.label !== 'discard_changes') throw new Error(t('sc.undoChanged', 'The latest file operation changed. Use Undo in Explorer to review it.'));
    await onBeforeDiscard?.(cwd, history.undo.paths);
    const result = await api.workspaceFileOperation({ cwd, action: 'undo', path: '' });
    client.setQueryData(['workspace-file-history', cwd], result.history);
    window.dispatchEvent(new CustomEvent('tako:workspace-files-changed', { detail: { cwd, changes: result.changes } }));
    return api.workspaceGitStatus(cwd);
  });
  const toggle = (row: SourceRow) => setSourceControlState(cwd, previous => ({ collapsed: previous.collapsed.includes(row.key) ? previous.collapsed.filter(key => key !== row.key) : [...previous.collapsed, row.key] }));
  const expandModule = (entry: SourceEntry) => { const path = modulePath(entry); setModules(previous => previous.includes(path) ? previous.filter(item => item !== path && !item.startsWith(path + '/')) : [...previous, path]); };
  const open = (entry: SourceEntry, permanent = false, split = false) => {
    const target: WorkspaceDiffTarget = { path: entry.path, staged: entry.area === 'staged', untracked: !!entry.untracked, committed: entry.area === 'branch', originalPath: entry.orig_path, baseRef: entry.baseRef, commit: entry.commit };
    if (onOpenDiff) onOpenDiff(entry.cwd, target, { preview: !permanent, splitRight: split }); else setFallback(target);
  };
  const viewAll = (row: SourceRow) => {
    if (row.area === 'conflicts') return;
    const target: WorkspaceDiffTarget = { path: '', staged: row.area === 'staged', untracked: false, committed: row.area === 'branch', baseRef: row.area === 'branch' ? compareQ.data?.base_ref : undefined, commit: row.area === 'branch' && scope === 'commit' ? pickedCommit : undefined, scope: row.area === 'changes' ? 'unstaged' : row.area === 'staged' ? 'staged' : 'committed' };
    onOpenDiff?.(row.entries[0]?.cwd ?? cwd, target, { preview: false });
  };
  const select = (row: SourceRow, event: React.MouseEvent) => {
    setFocused(row.key);
    if (event.shiftKey && anchor.current) {
      const from = rows.findIndex(item => item.key === anchor.current); const to = rows.indexOf(row);
      if (from >= 0) setSourceControlState(cwd, { selected: rows.slice(Math.min(from, to), Math.max(from, to) + 1).filter(row => row.entry).map(row => row.key) });
    } else if (event.ctrlKey || event.metaKey || selectionMode) setSourceControlState(cwd, { selected: selected.has(row.key) ? selectedKeys.filter(key => key !== row.key) : [...selectedKeys, row.key] });
    else { setSourceControlState(cwd, { selected: [row.key] }); if (row.entry?.submodule) expandModule(row.entry); else if (row.entry) open(row.entry); }
    if (!event.shiftKey) anchor.current = row.key;
    scroll.current?.focus({ preventScroll: true });
  };
  const contextMenu = (row: SourceRow, event: React.MouseEvent<HTMLElement>) => {
    event.preventDefault(); event.stopPropagation(); if (!selected.has(row.key) && row.entry) setSourceControlState(cwd, { selected: [row.key] }); setFocused(row.key);
    const rect = event.currentTarget.getBoundingClientRect(); setEntryMenu({ row, target: { entry: null, anchor: scroll.current ?? event.currentTarget, x: event.clientX || rect.left, y: event.clientY || rect.bottom } });
  };
  const actions: Actions = { toggle, select, open, stage: entries => attempt(() => stage(entries)), unstage: entries => attempt(() => unstage(entries)), discard: entries => attempt(() => discard(entries)), menu: contextMenu, expandModule, moduleExpanded: key => { const entry = byKey.get(key) || rows.find(row => row.entry?.key === key)?.entry; return !!entry && modules.includes(modulePath(entry)); }, viewAll };
  const menuItems: ExplorerMenuItem[] = [];
  if (entryMenu) {
    const row = entryMenu.row; const entry = row.entry;
    const items = entry && selected.has(row.key) ? selectedEntries() : row.entries;
    const item = (id: string, label: string, icon: React.ReactNode, fn: () => void | Promise<unknown>, extra: Partial<ExplorerMenuItem> = {}) => menuItems.push({ id, label, icon, run: () => attempt(fn), ...extra });
    if (items.length > 1 || !entry) {
      if (items.some(entry => entry.area === 'changes')) item('stage', t('inspector.stage', 'Stage'), <Plus />, () => stage(items));
      if (items.some(entry => entry.area === 'staged')) item('unstage', t('inspector.unstage', 'Unstage'), <Minus />, () => unstage(items));
      if (items.some(entry => entry.area === 'changes' && !entry.submodule)) item('discard', t('inspector.discardBtn', 'Discard'), <Undo2 />, () => discard(items), { danger: true });
    } else {
      item('view', t('inspector.openDiff', 'View diff'), <FileDiff />, () => open(entry, true));
      if (entry.area === 'conflicts') {
        for (const [resolution, label] of [['ours', t('sc.acceptOurs', 'Accept current version')], ['theirs', t('sc.acceptTheirs', 'Accept incoming version')], ['resolved', t('sc.markResolved', 'Mark resolved')], ['delete', t('sc.resolveDelete', 'Resolve by deleting file')]] as const) item(resolution, label, <Check />, async () => {
          if (resolution !== 'resolved' && !await showConfirm({ title: label, description: entry.path, danger: true })) return;
          await onBeforeDiscard?.(entry.cwd, [entry.path]);
          await run('resolve', () => api.workspaceGitResolve(entry.cwd, entry.path, resolution), entry.cwd);
        }, { danger: resolution === 'delete' });
      } else if (entry.status !== 'D' && !entry.submodule && onOpenFile) item('open-file', t('explorer.viewFile', 'Open file'), <FileText />, () => onOpenFile(entry.cwd, entry.path, { preview: false }));
    }
    item('copy-path', items.length > 1 ? t('explorer.copyPaths', 'Copy Paths') : t('explorer.copyPath', 'Copy Path'), <Copy />, () => copyTextToClipboard(items.map(entry => abs(entry.cwd, entry.path)).join('\n')), { separator: true });
    item('copy-relative', t('explorer.copyRelativePath', 'Copy Relative Path'), <Copy />, () => copyTextToClipboard(items.map(entry => entry.path).join('\n')));
    if (entry && items.length === 1 && entry.status !== 'D' && onRevealInExplorer) item('explorer', t('sc.revealExplorer', 'Show in File Explorer'), <Folder />, () => onRevealInExplorer(modulePath(entry)), { separator: true });
    if (entry && items.length === 1 && entry.status !== 'D' && !remote) item('reveal', t('explorer.reveal', 'Reveal in File Manager'), <ExternalLink />, () => api.workspaceReveal(entry.cwd, entry.path));
    if (entry && (remote || matchMedia('(pointer: coarse)').matches)) item('select', t('explorer.selectItems', 'Select Items'), <Check />, () => setSelectionMode(true), { separator: true });
  }
  const keyboard = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if ((event.target as HTMLElement).closest('button')) return;
    const index = rows.findIndex(row => row.key === focused); const row = rows[index];
    const ctrl = event.ctrlKey || event.metaKey;
    if (row && (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10'))) {
      event.preventDefault(); const bounds = scroll.current!.getBoundingClientRect(); setEntryMenu({ row, target: { entry: null, anchor: scroll.current!, x: bounds.left + 20, y: bounds.top + 20 } }); return;
    }
    if (ctrl && event.key.toLowerCase() === 'a') { event.preventDefault(); setSourceControlState(cwd, { selected: rows.filter(row => row.entry).map(row => row.key) }); return; }
    if (ctrl && event.key.toLowerCase() === 'c') { event.preventDefault(); attempt(() => copyTextToClipboard(selectedEntries().map(entry => entry.path).join('\n'))); return; }
    if (ctrl && event.key === 'Enter') { event.preventDefault(); root.current?.querySelector<HTMLButtonElement>('[data-sc-commit]')?.click(); return; }
    if (event.key === 'Escape') { setSelectionMode(false); setSourceControlState(cwd, { selected: [] }); return; }
    if (event.key === 'Delete') { event.preventDefault(); attempt(() => discard(selectedEntries())); return; }
    if (row && ['Enter', 'ArrowRight', 'ArrowLeft', ' '].includes(event.key)) {
      event.preventDefault();
      if (event.key === ' ') { if (row.entry) setSourceControlState(cwd, { selected: selected.has(row.key) ? selectedKeys.filter(key => key !== row.key) : [...selectedKeys, row.key] }); return; }
      if (row.kind !== 'file') { if (event.key === 'Enter' || (event.key === 'ArrowRight' && !row.expanded) || (event.key === 'ArrowLeft' && row.expanded)) toggle(row); }
      else if (event.key === 'Enter') row.entry?.submodule ? expandModule(row.entry) : row.entry && open(row.entry, true, ctrl);
      return;
    }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault(); let next = event.key === 'Home' ? 0 : event.key === 'End' ? rows.length - 1 : Math.max(0, Math.min(rows.length - 1, index + (event.key === 'ArrowUp' ? -1 : 1))); const direction = event.key === 'ArrowUp' || event.key === 'End' ? -1 : 1; while (rows[next]?.kind === 'note') next += direction; const target = rows[next]; if (!target) return;
    setFocused(target.key); virtual.scrollToIndex(next, { align: 'auto' });
    if (event.shiftKey && index >= 0) setSourceControlState(cwd, { selected: [...new Set([...selectedKeys, ...rows.slice(Math.min(index, next), Math.max(index, next) + 1).filter(row => row.entry).map(row => row.key)])] });
    else if (target.entry) { setSourceControlState(cwd, { selected: [target.key] }); anchor.current = target.key; }
  };
  const changeCount = (status?.unstaged?.length ?? 0) + (status?.untracked?.length ?? 0); const stagedCount = status?.staged?.length ?? 0; const conflictCount = status?.conflicts?.length ?? 0;
  const rowCounts = sections.reduce((result, section) => result + section.entries.length, 0);
  const sync = (action: Parameters<typeof api.workspaceGitSync>[1]) => attempt(() => run(action, async () => { if (action === 'pull' || action === 'pull_rebase' || action === 'sync') await onBeforeDiscard?.(cwd, []); return api.workspaceGitSync(cwd, action); }));
  const checkout = (name: string, create = false, remote = false) => run('checkout', async () => { await onBeforeDiscard?.(cwd, []); return api.workspaceGitCheckout(cwd, name, create, remote); });
  const operation = (action: 'continue' | 'abort') => run(action, async () => { await onBeforeDiscard?.(cwd, []); return api.workspaceGitOperation(cwd, action, status?.operation); });
  const optionButton = 'flex min-h-8 w-full items-center gap-2 rounded px-2 py-1 text-left text-xs hover:bg-white/[0.07] disabled:opacity-35';
  const openCreatePr = () => {
    if (!status?.remote_url || !status.branch || ['main', 'master', 'HEAD'].includes(status.branch)) { showError(t('inspector.createPrFeatureBranchErr', 'Choose a feature branch before creating a pull request.')); return; }
    let remoteUrl = status.remote_url.replace(/\.git$/, '').replace(/^git@([^:]+):/, 'https://$1/');
    try { const url = new URL(remoteUrl); if (!['http:', 'https:'].includes(url.protocol)) throw new Error(t('sc.unsupportedRemote', 'Open pull requests from the Checks tab for this remote.')); remoteUrl = url.href.replace(/\/$/, ''); window.open(url.hostname.includes('gitlab') ? `${remoteUrl}/-/merge_requests/new?merge_request[source_branch]=${encodeURIComponent(status.branch)}` : `${remoteUrl}/compare/${encodeURIComponent(status.branch)}?expand=1`, '_blank', 'noopener,noreferrer'); } catch (error) { showError(error); }
  };
  return <div ref={root} className="flex h-full min-h-0 flex-col bg-[#171717] text-[#e5e5e5] select-none" aria-busy={!!busy || undefined}>
    <div ref={dropdown} className="relative shrink-0 border-b border-white/[0.07] px-2 py-1">
      <div className="flex h-7 min-w-0 items-center gap-1">
        <button type="button" disabled={!status?.is_git || !!busy} aria-label={t('sc.switchBranch', 'Switch branch')} aria-expanded={branchOpen} onClick={() => { setBranchOpen(value => !value); setMoreOpen(false); setScopeOpen(false); setBranchFilter(''); }} className="flex min-w-0 flex-1 items-center gap-1 text-left text-[11px] disabled:opacity-40"><GitBranch size={13} className="shrink-0" /><span className="truncate">{status?.branch || '…'}</span><ChevronDown size={12} /></button>
        {!!status?.behind && <span className="text-[10px] text-[#aaa]">↓{status.behind}</span>}{!!status?.ahead && <span className="text-[10px] text-[#aaa]">↑{status.ahead}</span>}
        <button type="button" disabled={!status?.is_git} className={buttonClass} aria-label={t('inspector.gitGraph', 'Commit graph & history')} aria-pressed={graphOpen} onClick={() => setSourceControlState(cwd, { graph: !graphOpen })}><GitGraph /></button>
        <button type="button" className={buttonClass} aria-label={t('common.refresh', 'Refresh')} onClick={refresh}><RefreshCw className={statusQ.isFetching ? 'animate-spin' : ''} /></button>
        <button type="button" className={buttonClass} aria-label={t('sc.moreActions', 'More source control actions')} aria-expanded={moreOpen} onClick={() => { setMoreOpen(value => !value); setBranchOpen(false); setScopeOpen(false); }}><Ellipsis /></button>
      </div>
      {(branchOpen || moreOpen || scopeOpen) && <div className="tako-menu absolute inset-x-2 top-9 z-30 max-h-[55dvh] overflow-y-auto rounded-[10px] p-1 text-xs">
        {branchOpen ? <>
          <input autoFocus aria-label={t('inspector.searchBranches', 'Search branches')} placeholder={t('inspector.searchBranches', 'Search branches')} value={branchFilter} onChange={event => setBranchFilter(event.target.value)} className="mb-1 h-8 w-full rounded bg-[#202020] px-2 outline-none" />
          {branchesQ.isFetching && <Loader2 size={13} className="m-2 animate-spin" />}
          {branchesQ.isError && <div role="alert" className="p-2 text-rose-400">{branchesQ.error.message}<button className="ml-2 underline" onClick={() => void branchesQ.refetch()}>{t('explorer.retry', 'Retry')}</button></div>}
          {(branchesQ.data?.branches ?? []).filter(branch => branch.name.toLowerCase().includes(branchFilter.trim().toLowerCase())).map(branch => <button key={`${branch.remote}:${branch.name}`} disabled={!!busy || branch.current || !!status?.operation} className={optionButton} onClick={() => { setBranchOpen(false); attempt(() => checkout(branch.name, false, branch.remote)); }}><GitBranch size={12} /><span className="min-w-0 flex-1 truncate">{branch.name}</span>{branch.remote && <span className="text-[10px] text-[#888]">remote</span>}{branch.current && <Check size={12} />}</button>)}
          <button disabled={!!busy || !!status?.operation} className={`${optionButton} border-t border-white/10`} onClick={() => attempt(async () => { const name = await showPrompt({ title: t('sc.createBranch', 'Create branch'), defaultValue: branchFilter }); if (name?.trim()) { setBranchOpen(false); await checkout(name.trim(), true); } })}><Plus size={13} />{t('sc.createBranch', 'Create branch')}</button>
        </> : scopeOpen ? <>
          {(['all', 'uncommitted', 'staged', 'unstaged'] as const).map(value => <button key={value} className={optionButton} onClick={() => { setScopeOpen(false); setSourceControlState(cwd, { scope: value, selected: [] }); }}>{value === 'all' ? t('inspector.allChanges', 'All changes') : value === 'uncommitted' ? t('sc.uncommitted', 'Uncommitted changes') : value === 'staged' ? t('inspector.stagedChanges', 'Staged Changes') : t('inspector.changes', 'Changes')}{scope === value && <Check size={12} />}</button>)}
        </> : <>
          {status?.remote_url && <button className={optionButton} onClick={() => { setMoreOpen(false); openCreatePr(); }}><ExternalLink size={13} />{t('inspector.createPr', 'Create PR')}</button>}
          {onOpenPullRequests && <button className={optionButton} onClick={() => { setMoreOpen(false); onOpenPullRequests(); }}><ExternalLink size={13} />{t('sc.pullRequests', 'Pull requests & checks')}</button>}
          <button className={optionButton} onClick={() => { setMoreOpen(false); setSourceControlState(cwd, { view: view === 'tree' ? 'list' : 'tree' }); }}>{view === 'tree' ? <List size={13} /> : <ListTree size={13} />}{view === 'tree' ? t('inspector.viewAsList', 'View as list') : t('inspector.viewAsTree', 'View as tree')}</button>
          <button className={optionButton} onClick={() => attempt(async () => { const value = await showPrompt({ title: t('sc.changeBase', 'Change comparison base'), description: t('sc.baseDescription', 'Branch, remote branch, tag, or commit. Leave empty to choose automatically.'), defaultValue: base, allowEmpty: true }); if (value !== null) { setSourceControlState(cwd, { base: value.trim(), scope: 'all', selected: [] }); setMoreOpen(false); } })}><GitBranch size={13} />{t('sc.changeBase', 'Change comparison base')}{base && <span className="ml-auto max-w-24 truncate text-[10px] text-[#888]">{base}</span>}</button>
          <div role="separator" className="my-1 h-px bg-white/10" />
          {(['fetch', 'pull', 'pull_rebase', 'push', ...(!status?.upstream ? ['publish'] as const : [])] as const).map(action => <button key={action} disabled={!!busy || !status?.is_git || !!conflictCount || !!status?.detached} className={optionButton} onClick={() => { setMoreOpen(false); sync(action); }}><ArrowDownUp size={13} />{action === 'fetch' ? t('inspector.gitFetch', 'Fetch remote') : action === 'pull' ? t('inspector.gitPull', 'Pull') : action === 'pull_rebase' ? t('sc.pullRebase', 'Pull with rebase') : action === 'push' ? t('inspector.gitPush', 'Push') : t('inspector.publishBranch', 'Publish Branch')}</button>)}
          <button disabled={!!busy || !status?.upstream || !!status.detached} className={`${optionButton} text-rose-400`} onClick={() => attempt(async () => { if (await showConfirm({ title: t('inspector.forcePushTitle', 'Force push with lease?'), description: status?.branch, danger: true })) { setMoreOpen(false); sync('force_push'); } })}><ArrowUp size={13} />{t('inspector.forcePush', 'Force Push')}</button>
        </>}
      </div>}
    </div>
    {(error || status?.error || statusQ.isError) && <div role="alert" className="shrink-0 border-b border-rose-500/20 px-3 py-2 text-[11px] text-rose-400">{error || status?.error || statusQ.error?.message}<button className="ml-2 underline" onClick={() => { setSourceControlState(cwd, { error: '' }); refresh(); }}>{t('explorer.retry', 'Retry')}</button></div>}
    {notice && <div role="status" className="flex shrink-0 items-center gap-2 px-3 py-1 text-[11px] text-[#81b88b]"><span>{notice === 'discard' ? t('sc.discardSuccess', 'Changes discarded.') : notice === 'commit' ? t('inspector.commitSuccess', 'Changes committed.') : t('sc.commitRemoteSuccess', 'Committed and remote action completed.')}</span>{notice === 'discard' && fileHistoryQ.data?.undo?.label === 'discard_changes' && <button disabled={!!busy} className="underline" onClick={() => attempt(undoDiscard)}>{t('explorer.undo', 'Undo')}</button>}</div>}
    {statusQ.isPending && <div role="status" className="flex items-center gap-2 p-3 text-xs text-[#888]"><Loader2 size={13} className="animate-spin" />{t('sc.loadingStatus', 'Loading changes…')}</div>}
    {status && !status.is_git && !status.error && <p className="p-4 text-center text-xs text-[#888]">{t('inspector.notGitRepoDesc', 'This folder is not a Git repository.')}</p>}
    {(status?.operation || !!conflictCount) && <div className="shrink-0 space-y-2 border-b border-amber-500/15 px-3 py-2 text-[11px]">
      <div className="flex items-center gap-2 text-[#e2c08d]"><AlertTriangle size={13} />{status?.operation || t('sc.conflicts', 'Conflicts')}{conflictCount ? ` · ${conflictCount}` : ''}</div>
      {status?.operation && <div className="flex gap-3"><button disabled={!!busy || !!conflictCount} onClick={() => attempt(() => operation('continue'))} className="disabled:opacity-35">{t('sc.continue', 'Continue')}</button><button disabled={!!busy} onClick={() => attempt(async () => { if (await showConfirm({ title: t('sc.abortOperation', 'Abort Git operation?'), description: status.operation, danger: true })) await operation('abort'); })}>{t('sc.abort', 'Abort')}</button></div>}
    </div>}
    {status?.is_git && !conflictCount && !status.operation && scope !== 'commit' && <SourceControlComposer cwd={cwd} staged={stagedCount} changes={changeCount} ahead={status.ahead} behind={status.behind} upstream={status.upstream} hasRemote={!!status.remote_url} detached={status.detached} onBeforeWorkingTreeChange={() => onBeforeDiscard?.(cwd, [])} />}
    {!!status?.is_git && <div className="flex h-8 shrink-0 items-center gap-1 border-b border-white/[0.06] px-2">
      <button type="button" aria-label={t('sc.changeScope', 'Change displayed changes')} aria-expanded={scopeOpen} onClick={() => { setScopeOpen(value => !value); setMoreOpen(false); setBranchOpen(false); }} className="flex min-w-0 flex-1 items-center gap-1 text-left text-[11px]"><span className="truncate">{scope === 'commit' ? `${pickedCommit.slice(0, 7)} · ${t('sc.commitFiles', 'Commit files')}` : scope === 'all' ? t('inspector.allChanges', 'All changes') : scope === 'staged' ? t('inspector.stagedChanges', 'Staged Changes') : scope === 'unstaged' ? t('inspector.changes', 'Changes') : t('sc.uncommitted', 'Uncommitted changes')}</span><ChevronDown size={12} /><span className="text-[10px] text-[#888]">{rowCounts}</span></button>
      {scope === 'commit' && <button className={buttonClass} aria-label={t('inspector.showAllChanges', 'Show all changes')} onClick={() => setSourceControlState(cwd, { scope: 'all', selected: [] })}><X /></button>}
      <button className={buttonClass} aria-label={t('sc.filterFiles', 'Filter changed files')} aria-expanded={filterOpen} onClick={() => setFilterOpen(value => !value)}><Search /></button>
    </div>}
    {filterOpen && <div className="shrink-0 border-b border-white/5 px-2 py-1"><input autoFocus aria-label={t('sc.filterFiles', 'Filter changed files')} value={filter} onChange={event => setFilter(event.target.value)} placeholder={t('sc.filterFiles', 'Filter changed files')} className="h-7 w-full rounded border border-white/10 bg-[#202020] px-2 text-xs outline-none focus:border-white/25" /></div>}
    {(selectedKeys.length > 0 || selectionMode) && <div className="flex h-8 shrink-0 items-center gap-1 border-b border-white/5 px-2 text-[11px]"><span className="flex-1 text-[#aaa]">{selectedKeys.length} {t('explorer.selected', 'selected')}</span><button disabled={!!busy || !selectedEntries().some(entry => entry.area === 'changes')} className={buttonClass} aria-label={t('inspector.stage', 'Stage')} onClick={() => attempt(() => stage(selectedEntries()))}><Plus /></button><button disabled={!!busy || !selectedEntries().some(entry => entry.area === 'staged')} className={buttonClass} aria-label={t('inspector.unstage', 'Unstage')} onClick={() => attempt(() => unstage(selectedEntries()))}><Minus /></button><button disabled={!!busy || !selectedEntries().some(entry => entry.area === 'changes' && !entry.submodule)} className={buttonClass} aria-label={t('inspector.discardBtn', 'Discard')} onClick={() => attempt(() => discard(selectedEntries()))}><Undo2 /></button><button className={buttonClass} aria-label={t('common.close', 'Close')} onClick={() => { setSelectionMode(false); setSourceControlState(cwd, { selected: [] }); }}><X /></button></div>}
    {compareQ.isError && <div role="alert" className="shrink-0 px-3 py-2 text-[11px] text-rose-400">{compareQ.error.message}<button className="ml-2 underline" onClick={() => void compareQ.refetch()}>{t('explorer.retry', 'Retry')}</button></div>}
    <div ref={scroll} role="tree" aria-label={t('sc.changedFiles', 'Changed files')} aria-multiselectable="true" tabIndex={0} onKeyDown={keyboard} className="relative min-h-0 flex-1 overflow-auto outline-none">
      <div style={{ position: 'relative', height: virtual.getTotalSize() }}>{virtual.getVirtualItems().map(item => <div key={item.key} style={{ position: 'absolute', top: 0, left: 0, width: '100%', height: item.size, transform: `translateY(${item.start}px)` }}><ChangeRow row={rows[item.index]} view={view} selected={selected.has(rows[item.index].key)} focused={focused === rows[item.index].key} busy={!!busy} actions={actions} /></div>)}</div>
      {!rows.length && status?.is_git && !statusQ.isPending && <div className="px-3 py-5 text-xs text-[#888]">{compareQ.isFetching && (scope === 'commit' || scope === 'all') ? <span className="flex items-center gap-2"><Loader2 size={13} className="animate-spin" />{t('sc.loadingChanges', 'Loading changes…')}</span> : filter.trim() ? t('inspector.noMatchingFiles', 'No matching files') : t('inspector.noChangesOnBranch', 'No changes on this branch')}</div>}
    </div>
    {!!modules.length && childQueries.some(query => query.isPending || query.isError) && <div className="shrink-0 px-3 py-1 text-[11px] text-[#888]">{childQueries.some(query => query.isError) ? <button onClick={() => childQueries.forEach(query => { void query.refetch(); })}>{t('sc.retrySubmodule', 'Retry loading submodule changes')}</button> : t('sc.loadingSubmodule', 'Loading submodule changes…')}</div>}
    {busy && <div role="status" className="flex shrink-0 items-center gap-2 border-t border-white/5 px-3 py-1 text-[11px] text-[#aaa]"><Loader2 size={12} className="animate-spin" />{t('explorer.applying', 'Applying changes…')}</div>}
    {graphOpen && <SourceControlHistory cwd={cwd} onClose={() => setSourceControlState(cwd, { graph: false })} />}
    {entryMenu && <ExplorerContextMenu target={entryMenu.target} items={menuItems} onClose={() => setEntryMenu(null)} />}
    {fallback && <FallbackDiff cwd={cwd} target={fallback} onClose={() => setFallback(null)} />}
  </div>;
}

function FallbackDiff({ cwd, target, onClose }: { cwd: string; target: WorkspaceDiffTarget; onClose: () => void }) {
  const { t } = useTranslation(); const diff = useQuery({ queryKey: ['workspace-git-file-diff', cwd, target.path, target.staged, target.untracked, !!target.committed, target.baseRef, target.commit], queryFn: () => api.workspaceGitFileDiff(cwd, target.path, target) });
  return <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4" onClick={onClose}><div role="dialog" aria-modal="true" aria-label={target.path} onClick={event => event.stopPropagation()} className="flex max-h-[85dvh] w-full max-w-4xl flex-col rounded-lg border border-white/10 bg-[#171717]"><div className="flex items-center gap-2 border-b border-white/10 p-3 text-xs"><span className="flex-1 truncate">{target.path}</span><button onClick={onClose} aria-label={t('common.close', 'Close')}><X size={14} /></button></div><pre className="overflow-auto p-3 text-xs">{diff.error?.message || (diff.isPending ? t('sc.loadingChanges', 'Loading changes…') : diff.data?.unified_diff || t('inspector.noChangesOnBranch', 'No changes'))}</pre></div></div>;
}
