import type { GitFileChange } from '../../api/client';

export type ChangeArea = 'conflicts' | 'staged' | 'changes' | 'branch';
export type SourceEntry = GitFileChange & {
  untracked?: boolean;
  cwd: string;
  area: ChangeArea;
  key: string;
  originalPath?: string;
  baseRef?: string;
  commit?: string;
  baseOID?: string;
  headOID?: string;
};
export type SourceRow = {
  key: string;
  kind: 'file' | 'directory' | 'section' | 'note';
  depth: number;
  path: string;
  area: ChangeArea;
  entries: SourceEntry[];
  entry?: SourceEntry;
  expanded?: boolean;
};

export function projectSourceRows(
  sections: { area: ChangeArea; entries: SourceEntry[] }[],
  view: 'tree' | 'list',
  collapsed: ReadonlySet<string>,
) {
  const rows: SourceRow[] = [];
  for (const section of sections) {
    if (!section.entries.length) continue;
    const sectionKey = `section:${section.area}`;
    rows.push({
      key: sectionKey,
      kind: 'section',
      area: section.area,
      path: '',
      depth: 0,
      entries: section.entries,
      expanded: !collapsed.has(sectionKey),
    });
    if (collapsed.has(sectionKey)) continue;
    if (view === 'list') {
      for (const entry of section.entries) {
        rows.push({
          key: entry.key,
          kind: 'file',
          area: section.area,
          path: entry.path,
          depth: 0,
          entry,
          entries: [entry],
        });
      }
      continue;
    }
    type Directory = { path: string; folders: Map<string, Directory>; files: SourceEntry[]; entries: SourceEntry[] };
    const root: Directory = { path: '', folders: new Map(), files: [], entries: [] };
    for (const entry of section.entries) {
      let directory = root;
      const parts = entry.path.split('/');
      directory.entries.push(entry);
      for (let index = 0; index < parts.length - 1; index++) {
        const path = parts.slice(0, index + 1).join('/');
        let child = directory.folders.get(path);
        if (!child) {
          child = { path, folders: new Map(), files: [], entries: [] };
          directory.folders.set(path, child);
        }
        directory = child;
        directory.entries.push(entry);
      }
      directory.files.push(entry);
    }
    const append = (directory: Directory, depth: number) => {
      for (const child of [...directory.folders.values()].sort((a, b) => a.path.localeCompare(b.path))) {
        const key = `${section.area}:dir:${child.path}`;
        rows.push({
          key,
          kind: 'directory',
          path: child.path,
          depth,
          area: section.area,
          entries: child.entries,
          expanded: !collapsed.has(key),
        });
        if (!collapsed.has(key)) append(child, depth + 1);
      }
      for (const entry of directory.files) {
        rows.push({
          key: entry.key,
          kind: 'file',
          path: entry.path,
          depth,
          area: section.area,
          entry,
          entries: [entry],
        });
      }
    };
    append(root, 0);
  }
  return rows;
}
