import { useSyncExternalStore } from 'react';
import type { QueryClient } from '@tanstack/react-query';
import { api, type GitActionResponse, type GitStatusResponse } from '../../api/client';
import { pathsMatch } from '../../utils/workspaceNames';

export type SourceControlCommitMeta = {
  hash: string;
  subject: string;
  author?: string;
  timestamp?: number;
};

type SourceControlState = {
  draft: string;
  busy: string;
  error: string;
  notice: string;
  generating: boolean;
  view: 'list' | 'tree';
  base: string;
  collapsed: string[];
  scope: 'all' | 'uncommitted' | 'staged' | 'unstaged' | 'commit';
  commit: string;
  commitMeta: SourceControlCommitMeta | null;
  selected: string[];
  graph: boolean;
};

const states = new Map<string, SourceControlState>();
const listeners = new Map<string, Set<() => void>>();
const generators = new Map<string, AbortController>();

function get(cwd: string): SourceControlState {
  let state = states.get(cwd);
  if (!state) {
    let saved: Partial<SourceControlState> = {};
    try { saved = JSON.parse(localStorage.getItem(`tako.sc.v2:${cwd}`) || '{}'); } catch { /* unavailable storage */ }
    state = {
      draft: '',
      busy: '',
      error: '',
      notice: '',
      generating: false,
      view: 'list',
      base: '',
      collapsed: [],
      scope: 'all',
      commit: '',
      commitMeta: null,
      selected: [],
      graph: false,
      ...saved,
    };
    if (!Array.isArray(state.collapsed)) state.collapsed = [];
    states.set(cwd, state);
  }
  return state;
}

export function setSourceControlState(
  cwd: string,
  patch: Partial<SourceControlState> | ((current: SourceControlState) => Partial<SourceControlState>),
) {
  const current = get(cwd);
  const next = { ...current, ...(typeof patch === 'function' ? patch(current) : patch) };
  states.set(cwd, next);
  if (next.draft !== current.draft || next.view !== current.view || next.base !== current.base || next.collapsed !== current.collapsed) {
    try {
      localStorage.setItem(
        `tako.sc.v2:${cwd}`,
        JSON.stringify({ draft: next.draft, view: next.view, base: next.base, collapsed: next.collapsed }),
      );
    } catch { /* keep in memory */ }
  }
  listeners.get(cwd)?.forEach(listener => listener());
}

export function useSourceControlField<K extends keyof SourceControlState>(cwd: string, field: K): SourceControlState[K] {
  return useSyncExternalStore(
    listener => {
      let group = listeners.get(cwd);
      if (!group) {
        group = new Set();
        listeners.set(cwd, group);
      }
      group.add(listener);
      return () => { group!.delete(listener); };
    },
    () => get(cwd)[field],
  );
}

export function cancelSourceControlGeneration(cwd: string) {
  generators.get(cwd)?.abort();
  generators.delete(cwd);
  setSourceControlState(cwd, { generating: false });
}

export async function generateSourceControlMessage(cwd: string) {
  if (get(cwd).busy || get(cwd).generating) return;
  const controller = new AbortController();
  generators.set(cwd, controller);
  setSourceControlState(cwd, { generating: true, error: '', notice: '' });
  try {
    const result = await api.workspaceGitGenerateCommitMessage({ cwd }, controller.signal);
    if (generators.get(cwd) === controller && !controller.signal.aborted) {
      setSourceControlState(cwd, state => ({ draft: state.draft.trim() ? state.draft : result.message }));
    }
  } catch (error) {
    if (!controller.signal.aborted) {
      setSourceControlState(cwd, { error: error instanceof Error ? error.message : String(error) });
    }
  } finally {
    if (generators.get(cwd) === controller) {
      generators.delete(cwd);
      setSourceControlState(cwd, { generating: false });
    }
  }
}

export function hydrateSourceControlStatus(client: QueryClient, cwd: string, status: GitStatusResponse) {
  const previous = client.getQueryData<GitStatusResponse>(['workspace-git-status', cwd]);
  client.setQueryData(['workspace-git-status', cwd], status);
  if (previous?.head_oid !== status.head_oid || previous?.branch !== status.branch || previous?.ahead !== status.ahead || previous?.behind !== status.behind) {
    for (const type of ['workspace-git-history', 'workspace-git-branch-commits', 'workspace-git-compare', 'workspace-git-branches']) {
      void client.invalidateQueries(
        { predicate: query => query.queryKey[0] === type && typeof query.queryKey[1] === 'string' && pathsMatch(query.queryKey[1], cwd) },
        { cancelRefetch: false },
      );
    }
    void client.invalidateQueries({ queryKey: ['worktrees'] });
    void client.invalidateQueries({ queryKey: ['workspace-pr', cwd] });
  }
  void client.invalidateQueries(
    { predicate: query => query.queryKey[0] === 'workspace-git-file-diff' && typeof query.queryKey[1] === 'string' && pathsMatch(query.queryKey[1], cwd) },
    { cancelRefetch: false },
  );
}

export async function runSourceControlAction(
  client: QueryClient,
  cwd: string,
  label: string,
  fn: () => Promise<GitStatusResponse | GitActionResponse | void>,
) {
  if (get(cwd).busy) return false;
  cancelSourceControlGeneration(cwd);
  setSourceControlState(cwd, { busy: label, error: '', notice: '' });
  try {
    await client.cancelQueries({ queryKey: ['workspace-git-status', cwd] });
    const result = await fn();
    if (result) {
      const status = 'is_git' in result ? result : result.status;
      if (status) hydrateSourceControlStatus(client, cwd, status);
      if ('history' in result && result.history) client.setQueryData(['workspace-file-history', cwd], result.history);
      if ('warning' in result && result.warning) setSourceControlState(cwd, { error: result.warning });
    } else {
      await client.invalidateQueries({ queryKey: ['workspace-git-status', cwd] });
    }
    return true;
  } catch (error) {
    setSourceControlState(cwd, { error: error instanceof Error ? error.message : String(error) });
    // A remote operation may have changed the index/HEAD before failing.
    await client.invalidateQueries({ queryKey: ['workspace-git-status', cwd] }, { cancelRefetch: false });
    return false;
  } finally {
    setSourceControlState(cwd, { busy: '' });
  }
}

export async function commitSourceControl(client: QueryClient, cwd: string, after?: 'push' | 'sync', stageAll = false) {
  const message = get(cwd).draft.trim();
  if (!message) return;
  await runSourceControlAction(client, cwd, 'commit', async () => {
    const result = await api.workspaceGitCommit(cwd, message, { after, stageAll });
    setSourceControlState(cwd, state => ({
      draft: state.draft.trim() === message ? '' : state.draft,
      notice: result.warning ? '' : after ? 'commit-and-' + after : 'commit',
    }));
    return result;
  });
}
