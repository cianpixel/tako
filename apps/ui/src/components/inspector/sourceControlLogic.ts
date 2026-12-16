export type PrimaryActionKind = 'commit' | 'stage' | 'publish' | 'sync' | 'push' | 'pull' | 'create_pr';

export type PrimaryActionDecision = {
  kind: PrimaryActionKind;
  disabled: boolean;
  reason?: string;
  count?: number;
  ahead?: number;
  behind?: number;
};

export type CommitDropdownActionKind =
  | 'commit'
  | 'commit_push'
  | 'commit_sync'
  | 'stage_commit'
  | 'push'
  | 'pull'
  | 'pull_rebase'
  | 'sync'
  | 'publish'
  | 'force_push'
  | 'create_pr'
  | 'fetch';

export type CommitDropdownItem =
  | { kind: 'separator'; id: string }
  | {
      kind: CommitDropdownActionKind;
      danger?: boolean;
      status?: string;
    };

export type PrimaryActionInputs = {
  staged: number;
  changes: number;
  conflicts: number;
  hasMessage: boolean;
  busy: string;
  generating: boolean;
  ahead: number;
  behind: number;
  upstream?: string;
  hasRemote: boolean;
  detached: boolean;
  canCreatePr: boolean;
};

export function isComposerDisabled(inputs: {
  staged: number;
  conflicts: number;
  busy: string;
  generating: boolean;
}): boolean {
  return Boolean(inputs.busy) || inputs.generating || inputs.conflicts > 0 || inputs.staged === 0;
}

export function resolvePrimaryAction(inputs: PrimaryActionInputs): PrimaryActionDecision {
  const locked = Boolean(inputs.busy) || inputs.generating;
  if (inputs.conflicts > 0) {
    return { kind: 'commit', disabled: true, reason: 'Resolve conflicts before committing' };
  }
  if (inputs.staged > 0) {
    if (inputs.hasMessage) {
      return { kind: 'commit', disabled: locked };
    }
    return { kind: 'commit', disabled: true, reason: 'Enter a commit message to commit' };
  }
  if (inputs.changes > 0) {
    return { kind: 'stage', disabled: locked };
  }
  if (!inputs.upstream && inputs.hasRemote && !inputs.detached) {
    return { kind: 'publish', disabled: locked };
  }
  if (inputs.ahead > 0 && inputs.behind > 0 && !inputs.detached) {
    return { kind: 'sync', disabled: locked, ahead: inputs.ahead, behind: inputs.behind };
  }
  if (inputs.ahead > 0 && !inputs.detached) {
    return { kind: 'push', disabled: locked, count: inputs.ahead };
  }
  if (inputs.behind > 0 && !inputs.detached) {
    return { kind: 'pull', disabled: locked, count: inputs.behind };
  }
  if (inputs.canCreatePr) {
    return { kind: 'create_pr', disabled: locked };
  }
  return { kind: 'commit', disabled: true, reason: 'Nothing to commit' };
}

export function resolveCommitDropdownItems(
  inputs: PrimaryActionInputs,
  primary: PrimaryActionDecision,
): CommitDropdownItem[] {
  const canCommit = inputs.staged > 0 && inputs.hasMessage && inputs.conflicts === 0;
  const canRemote = inputs.conflicts === 0 && !inputs.detached;
  const primaryRows: CommitDropdownItem[] = [];

  if (canCommit && primary.kind !== 'commit') {
    primaryRows.push({ kind: 'commit' });
  }
  if (canCommit && canRemote && inputs.hasRemote) {
    primaryRows.push({ kind: 'commit_push' });
  }
  if (canCommit && canRemote && inputs.upstream) {
    primaryRows.push({ kind: 'commit_sync' });
  }
  if (inputs.changes > 0 && inputs.hasMessage && inputs.conflicts === 0) {
    primaryRows.push({ kind: 'stage_commit' });
  }

  if (canRemote) {
    if (inputs.upstream) {
      if (inputs.ahead > 0 && primary.kind !== 'push') {
        primaryRows.push({ kind: 'push', status: `↑${inputs.ahead}` });
      }
      if (inputs.behind > 0 && primary.kind !== 'pull') {
        primaryRows.push({ kind: 'pull', status: `↓${inputs.behind}` });
      }
      if (inputs.behind > 0) {
        primaryRows.push({ kind: 'pull_rebase', status: `↓${inputs.behind}` });
      }
      if ((inputs.ahead > 0 || inputs.behind > 0) && primary.kind !== 'sync') {
        primaryRows.push({ kind: 'sync', status: `↓${inputs.behind} ↑${inputs.ahead}` });
      }
    } else if (inputs.hasRemote && primary.kind !== 'publish') {
      primaryRows.push({ kind: 'publish' });
    }
    if (inputs.canCreatePr && primary.kind !== 'create_pr') {
      primaryRows.push({ kind: 'create_pr' });
    }
  }

  const trailingRows: CommitDropdownItem[] = [];
  if (canRemote && inputs.upstream) {
    trailingRows.push({ kind: 'force_push', status: inputs.ahead > 0 ? `↑${inputs.ahead}` : undefined });
  }
  if (inputs.hasRemote || inputs.upstream) {
    trailingRows.push({ kind: 'fetch' });
  }

  if (primaryRows.length > 0 && trailingRows.length > 0) {
    return [...primaryRows, { kind: 'separator', id: 'remote-escape' }, ...trailingRows];
  }
  return primaryRows.length > 0 ? primaryRows : trailingRows;
}

export function dedupeFileCount(sections: ReadonlyArray<{ entries: ReadonlyArray<{ path: string; cwd?: string }> }>): number {
  const unique = new Set<string>();
  for (const section of sections) {
    for (const entry of section.entries) {
      const cwd = entry.cwd || '';
      const key = /^[A-Za-z]:[\\/]/.test(cwd) ? cwd.toLowerCase() : cwd;
      unique.add(cwd ? `${key}::${entry.path}` : entry.path);
    }
  }
  return unique.size;
}

export function shouldShowSectionBulkActions(filter: string): boolean {
  return filter.trim().length === 0;
}

export function formatRefLabel(ref: string): string {
  return ref
    .trim()
    .replace(/^refs\/remotes\//, '')
    .replace(/^refs\/heads\//, '')
    .replace(/^refs\/tags\//, '');
}

export function formatRelativeAge(unixSeconds?: number, nowMs = Date.now()): string {
  if (!unixSeconds || unixSeconds <= 0) return '';
  const diffSec = Math.max(0, Math.floor(nowMs / 1000) - unixSeconds);
  if (diffSec < 60) return 'now';
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.floor(hours / 24);
  if (days < 14) return `${days}d`;
  const weeks = Math.floor(days / 7);
  if (weeks < 9) return `${weeks}w`;
  const months = Math.floor(days / 30);
  if (months < 12) return `${months}mo`;
  return `${Math.floor(days / 365)}y`;
}

export function formatShellQuotedPath(filePath: string): string {
  if (!filePath) return '';
  if (filePath.startsWith('/') && /[\s"'`$&|;<>()\\]/.test(filePath)) {
    return `'${filePath.replace(/'/g, "'\\''")}'`;
  }
  if (/[\s"'`$&|;<>()\\]/.test(filePath)) {
    return `"${filePath.replace(/"/g, '\\"')}"`;
  }
  return filePath;
}
