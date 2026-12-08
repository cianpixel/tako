import {useDocumentVisible} from '../../hooks/useDocumentVisible';
import { useQueries, useQueryClient } from '@tanstack/react-query';
import { useMemo, useSyncExternalStore } from 'react';
import { api, type WorkspaceTreeEntry } from '../../api/client';

export type ExplorerState = {
  expanded: string[]; rootOpen: boolean; showDotfiles: boolean; showIgnored: boolean;
  autoReveal: boolean; mode: 'names' | 'contents'; query: string; contentQuery: string;
  caseSensitive: boolean; wholeWord: boolean; regex: boolean; include: string; exclude: string;
};
const initial: ExplorerState = {
  expanded: [], rootOpen: true, showDotfiles: true, showIgnored: true,
  autoReveal: true, mode: 'names', query: '', contentQuery: '', caseSensitive: false, wholeWord: false, regex: false, include: '', exclude: ''
};
const states = new Map<string, ExplorerState>();
const listeners = new Set<() => void>();
const subscribe = (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; };
export function useExplorerState(cwd: string) {
  if (!states.has(cwd)) {
    let saved = {};
    try { saved = JSON.parse(localStorage.getItem(`tako.explorer.v2:${cwd}`) || '{}'); } catch { /* invalid saved state */ }
    const next = { ...initial, ...saved };
    if (!Array.isArray(next.expanded)) next.expanded = [];
    states.set(cwd, next);
  }
  const state = useSyncExternalStore(subscribe, () => states.get(cwd)!);
  const update = (patch: Partial<ExplorerState> | ((prev: ExplorerState) => Partial<ExplorerState>)) => {
    const prev = states.get(cwd)!;
    const next = { ...prev, ...(typeof patch === 'function' ? patch(prev) : patch) };
    states.set(cwd, next);
    // Persist tree/options, but keep search text in memory only.
    try { localStorage.setItem(`tako.explorer.v2:${cwd}`, JSON.stringify({ ...next, query: '', contentQuery: '' })); } catch { /* storage unavailable */ }
    listeners.forEach(fn => fn());
  };
  return [state, update] as const;
}
export type ExplorerRow = { entry: WorkspaceTreeEntry; depth: number; kind: 'entry' | 'loading' | 'error' | 'empty'; message?: string };
export function useExplorerTree(cwd: string, state: ExplorerState) {
  const visibleDocument=useDocumentVisible();
  const qc = useQueryClient();
  const expanded = useMemo(() => new Set(state.expanded), [state.expanded]);
  const visible = (entry: WorkspaceTreeEntry) => (state.showDotfiles || !entry.hidden) && (state.showIgnored || !entry.ignored);
  // Subscribe to directories only. Descendants of a collapsed/hidden folder never fetch.
  const directories = [''];
  const visit = (path: string) => {
    const data = qc.getQueryData<Awaited<ReturnType<typeof api.workspaceTree>>>(['workspace-tree', cwd, path]);
    for (const entry of data?.items ?? []) if (entry.is_dir && visible(entry) && expanded.has(entry.path)) {
      directories.push(entry.path); visit(entry.path);
    }
  };
  const showingTree = state.mode === 'names' && !state.query.trim();
  if (state.rootOpen && showingTree) visit('');
  const queries = useQueries({
    queries: directories.map(path => ({
      queryKey: ['workspace-tree', cwd, path], queryFn: () => api.workspaceTree(cwd, path), enabled: visibleDocument && !!cwd && showingTree,refetchOnWindowFocus:true,
      staleTime: 15_000, gcTime: 10 * 60_000,
    }))
  });
  const signature = queries.map(query => `${query.dataUpdatedAt}:${query.fetchStatus}:${query.status}`).join('|');
  const rows = useMemo(() => {
    const result: ExplorerRow[] = [];
    const byPath = new Map(directories.map((path, index) => [path, queries[index]]));
    const append = (path: string, depth: number) => {
      const query = byPath.get(path);
      const placeholder: WorkspaceTreeEntry = { path, name: path, is_dir: true, size: 0, hidden: false };
      if (query?.isError) { result.push({ entry: placeholder, depth, kind: 'error', message: String(query.error) }); return; }
      if (!query?.data) { result.push({ entry: placeholder, depth, kind: 'loading' }); return; }
      const entries = (query.data.items ?? []).filter(visible);
      if (!entries.length) result.push({ entry: placeholder, depth, kind: 'empty' });
      for (const entry of entries) {
        result.push({ entry, depth, kind: 'entry' });
        if (entry.is_dir && expanded.has(entry.path)) append(entry.path, depth + 1);
      }
    };
    if (state.rootOpen) append('', 1);
    return result;
    // Selection is deliberately absent: selecting a file must not rebuild a large tree.
  }, [cwd, signature, state.rootOpen, expanded, state.showDotfiles, state.showIgnored]);
  return { rows, loading: queries.some(query => query.isFetching) };
}
