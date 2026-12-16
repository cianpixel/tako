export type EditorTabMode = 'edit' | 'diff' | 'combined-diff' | 'git-graph' | 'chat' | 'browser';

export type DiffSourceKind = 'unstaged' | 'staged' | 'untracked' | 'committed' | 'all';

export interface WorkspaceEditorTab {
  projectId?: string;
  botId?: string;
  initialPrompt?: string;
  id: string;
  cwd: string;
  workspaceCwd?: string;
  mode: EditorTabMode;
  filePath: string;
  diffSource?: DiffSourceKind;
  isPreview?: boolean;
  isDirty?: boolean;
  revealLine?: number;
  revealColumn?: number;
  revealNonce?: number;
  title?: string;
  originalPath?: string;
  baseRef?: string;
  commit?: string;
  baseOID?: string;
  headOID?: string;
}

export function makeEditorTabId(
  cwd: string,
  mode: EditorTabMode,
  filePath: string,
  diffSource?: DiffSourceKind,
  diffRef?: string,
): string {
  const normalizedCwd = cwd.replace(/\\/g, '/').replace(/\/+$/, '');
  const normCwd = /^[A-Za-z]:\//.test(normalizedCwd) ? normalizedCwd.toLowerCase() : normalizedCwd;
  const normFile = filePath.replace(/\\/g, '/').replace(/^\/+/, '');
  if (mode === 'git-graph') {
    return `editor::graph::${normCwd}`;
  }
  if (mode === 'combined-diff') {
    return `editor::combined::${normCwd}::${diffSource || 'all'}${diffRef ? `::${diffRef}` : ''}`;
  }
  if (mode === 'diff') {
    return `editor::diff::${normCwd}::${diffSource || 'unstaged'}::${normFile}${diffRef ? `::${diffRef}` : ''}`;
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
  diffRef?: string,
): string {
  const base = makeEditorTabId(cwd, mode, filePath, diffSource, diffRef);
  const existing = tabs.find(tab => makeEditorTabId(tab.cwd, tab.mode, tab.filePath, tab.diffSource, tab.commit ? `commit:${tab.commit}` : tab.baseRef ? `base:${tab.baseRef}` : undefined) === base);
  if (existing) return existing.id;
  // Renamed tabs retain their identity and may still own this path-derived ID.
  const used = new Set(tabs.map(tab => tab.id));
  let id = base;
  for (let suffix = 1; used.has(id); suffix++) id = `${base}::${suffix}`;
  return id;
}
