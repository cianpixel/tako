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
