export type EditorTabMode = 'edit' | 'diff' | 'combined-diff';

export type DiffSourceKind = 'unstaged' | 'staged' | 'untracked' | 'committed' | 'all';

export interface WorkspaceEditorTab {
  id: string;
  cwd: string;
  mode: EditorTabMode;
  filePath: string;
  diffSource?: DiffSourceKind;
  isPreview?: boolean;
  isDirty?: boolean;
  revealLine?: number;
  revealNonce?: number;
  title?: string;
}

export function makeEditorTabId(
  cwd: string,
  mode: EditorTabMode,
  filePath: string,
  diffSource?: DiffSourceKind,
): string {
  const normCwd = cwd.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
  const normFile = filePath.replace(/\\/g, '/').replace(/^\/+/, '');
  if (mode === 'combined-diff') {
    return `editor::combined::${normCwd}::${diffSource || 'all'}`;
  }
  if (mode === 'diff') {
    return `editor::diff::${normCwd}::${diffSource || 'unstaged'}::${normFile}`;
  }
  return `editor::file::${normCwd}::${normFile}`;
}

export function isEditorTabId(id: string | null | undefined): boolean {
  return Boolean(id && id.startsWith('editor::'));
}

export function resolveEditorTabId(
  tabs: readonly WorkspaceEditorTab[],
  cwd: string,
  mode: EditorTabMode,
  filePath: string,
  diffSource?: DiffSourceKind,
): string {
  const base = makeEditorTabId(cwd, mode, filePath, diffSource);
  const existing = tabs.find(tab => makeEditorTabId(tab.cwd, tab.mode, tab.filePath, tab.diffSource) === base);
  if (existing) return existing.id;
  // Renamed tabs retain their identity and may still own this path-derived ID.
  const used = new Set(tabs.map(tab => tab.id));
  let id = base;
  for (let suffix = 1; used.has(id); suffix++) id = `${base}::${suffix}`;
  return id;
}
