import { normalizePathKey } from './workspaceNames';
import { parsePaneTree, reconcilePaneTree, type PaneTree } from './paneTree';

export interface WorkspaceLayoutState {
  paneTree?: PaneTree | null;
  activeTabId: string | null;
  splitPaneIds: string[];
  splitDir: 'vertical' | 'horizontal';
}

export type TerminalLayouts = Record<string, WorkspaceLayoutState>;

function storageKey(hostId: string | null): string {
  const windowId = typeof window === 'undefined' ? null : new URLSearchParams(window.location.search).get('window');
  return `tako_terminal_layouts_v1:${hostId ? `p2p:${hostId}` : 'direct'}${windowId ? `:window:${windowId}` : ''}`;
}

export function loadTerminalLayouts(hostId: string | null): TerminalLayouts {
  try {
    const raw = JSON.parse(localStorage.getItem(storageKey(hostId)) || '{}');
    const layouts: TerminalLayouts = {};
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return layouts;
    for (const [key, entry] of Object.entries(raw)) {
      const value = entry as Partial<WorkspaceLayoutState> | null;
      if (!value || typeof value !== 'object') continue;
      layouts[key] = {
        activeTabId: typeof value.activeTabId === 'string' ? value.activeTabId : null,
        splitPaneIds: Array.isArray(value.splitPaneIds)
          ? [...new Set(value.splitPaneIds.filter((id): id is string => typeof id === 'string'))].slice(0, 32)
          : [],
        splitDir: value.splitDir === 'horizontal' ? 'horizontal' : 'vertical',
        paneTree: parsePaneTree(value.paneTree),
      };
    }
    return layouts;
  } catch {
    return {};
  }
}

export function saveTerminalLayouts(hostId: string | null, layouts: TerminalLayouts): void {
  try { localStorage.setItem(storageKey(hostId), JSON.stringify(layouts)); } catch { /* Storage may be unavailable. */ }
}

/** Restore only live terminals in the same workspace, preserving the user's selection. */
export function restoreTerminalLayouts(
  terminals: readonly { id: string; cwd?: string }[],
  saved: TerminalLayouts,
): TerminalLayouts {
  const byWorkspace = new Map<string, Set<string>>();
  for (const terminal of terminals) {
    const key = normalizePathKey(terminal.cwd) || '__global__';
    const ids = byWorkspace.get(key) ?? new Set<string>();
    ids.add(terminal.id);
    byWorkspace.set(key, ids);
  }
  const restored: TerminalLayouts = {};
  for (const [key, ids] of byWorkspace) {
    const previous = saved[key];
    const splits = previous?.splitPaneIds.filter(id => ids.has(id)) ?? [];
    const active = previous?.activeTabId && ids.has(previous.activeTabId)
      ? previous.activeTabId
      : splits[0] ?? [...ids][0];
    // Keep the selected tab visible even if an old split pane has disappeared.
    const panes = splits.includes(active) ? splits : [...splits.slice(0, 31), active];
    restored[key] = { activeTabId: active, splitPaneIds: panes, splitDir: previous?.splitDir ?? 'vertical', paneTree: reconcilePaneTree(previous?.paneTree,panes,previous?.activeTabId||null,previous?.splitDir||'vertical') };
  }
  return restored;
}
