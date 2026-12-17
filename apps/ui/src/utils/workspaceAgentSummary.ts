export type WorkspaceAgentStatus = 'permission' | 'failed' | 'working' | 'monitoring' | 'unconfirmed' | 'interrupted' | 'done' | 'idle' | 'exited';
export type AgentBadge = 'permission' | 'failed' | 'working' | 'monitoring' | null;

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
