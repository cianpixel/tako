export type WorkspaceAgentStatus = 'permission' | 'failed' | 'working' | 'monitoring' | 'unconfirmed' | 'interrupted' | 'done' | 'idle' | 'exited';
export type AgentBadge = 'permission' | 'failed' | 'working' | 'monitoring' | null;

const SUMMARY_STATE_ORDER = ['waiting', 'blocked', 'permission', 'failed', 'working', 'monitoring', 'unconfirmed', 'interrupted', 'done', 'unverifiable', 'idle'] as const;

export function isUnreadAgentActivity(state: string, hasActivity: boolean, mark?: { read?: boolean; cleared?: boolean }): boolean {
  return hasActivity && ['done', 'failed', 'unconfirmed'].includes(state) && !mark?.read && !mark?.cleared;
}

/** Fold agents by state, choosing one icon per provider as Orca's summary does. */
export function groupWorkspaceAgents<T extends { state: string; provider: string }>(rows: readonly T[]) {
  return SUMMARY_STATE_ORDER.flatMap(state => {
    const agents = rows.filter(row => row.state === state);
    if (!agents.length) return [];
    const providers = new Map<string, T[]>();
    for (const agent of agents) providers.set(agent.provider, [...(providers.get(agent.provider) ?? []), agent]);
    const icons = [...providers.values()].sort((a, b) => b.length - a.length).slice(0, 3).map(group => group[0]);
    return [{ state, agents, icons }];
  });
}

// Live panes remain visible before saved history; changing an agent's status
// must not move it around the compact summary.
export function compareWorkspaceAgentRows(a: { id: string; startedAt: string; terminal?: unknown; sleepingId?: string }, b: { id: string; startedAt: string; terminal?: unknown; sleepingId?: string }): number {
  const rank = (row: typeof a) => row.terminal ? 0 : row.sleepingId ? 1 : 2;
  const difference = rank(a) - rank(b);
  if (difference) return difference;
  const timeOrder = rank(a) === 2 ? b.startedAt.localeCompare(a.startedAt) : a.startedAt.localeCompare(b.startedAt);
  return timeOrder || a.id.localeCompare(b.id);
}

export function agentBadge(state: string, children: readonly { state: string }[] = []): AgentBadge {
  const states = [state, ...children.map(child => child.state)];
  for (const candidate of ['permission', 'failed', 'working', 'monitoring'] as const) if (states.includes(candidate)) return candidate;
  return null;
}

export function overflowAgentBadge(rows: readonly { state: string; terminal?: { activity_children?: readonly { state: string }[] | null } }[]): AgentBadge {
  const badges = rows.map(row => agentBadge(row.state, row.terminal?.activity_children ?? []));
  for (const candidate of ['permission', 'failed', 'working', 'monitoring'] as const) if (badges.includes(candidate)) return candidate;
  return null;
}
