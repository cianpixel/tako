import { resolveEffectiveAgentState, type SessionSummary, type TerminalInfo } from '../api/client';
import { resolveTerminalProvider } from './terminalProvider';
import { terminalActivitySession } from './terminalActivityIdentity';
import type { TakoNotification } from './notifications';

export type InboxStatus = 'attention' | 'done' | 'failed' | 'unconfirmed';
export interface InboxMark { read?: boolean; cleared?: boolean }
export interface InboxEntry {
  key: string;
  status: InboxStatus;
  title: string;
  preview: string;
  workspace: string;
  provider?: string;
  timestamp: number;
  read: boolean;
  todo: boolean;
  terminal?: TerminalInfo;
  notificationIds: string[];
  notification?: TakoNotification;
}

/** Activity is an inbox of current asks and outcomes, never a session-history browser. */
export function activityInboxEntries(
  terminals: readonly TerminalInfo[],
  accounts: readonly { id: string; provider: string }[],
  sessions: readonly SessionSummary[],
  history: readonly TakoNotification[],
  marks: Record<string, InboxMark>,
  now = Date.now(),
): InboxEntry[] {
  const entries: InboxEntry[] = [];
  const terminalIds = new Set(terminals.filter((terminal) => terminal.status === 'running' && resolveTerminalProvider(terminal, accounts)).map((terminal) => terminal.id));
  for (const terminal of terminals) {
    const provider = resolveTerminalProvider(terminal, accounts);
    if (!provider) continue;
    const state = resolveEffectiveAgentState(terminal, now);
    if (!['permission', 'done', 'failed', 'unconfirmed'].includes(state)) continue;
    // An indexed session or an idle shell is not evidence of a completed agent turn.
    if (state !== 'permission' && !terminal.activity_updated_at && !terminal.activity_turn_id) continue;
    const status: InboxStatus = state === 'permission' ? 'attention' : state as InboxStatus;
    const timestamp = Date.parse(terminal.activity_updated_at || terminal.last_active_at || terminal.created_at) || 0;
    const key = `terminal:${terminal.id}:${terminal.activity_turn_id || timestamp}:${state}`;
    const mark = marks[key];
    const todo = state === 'permission';
    if (mark?.cleared && !todo) continue;
    const session = terminalActivitySession(terminal, sessions, accounts);
    const notifications = history.filter((item) => item.terminalId === terminal.id &&
      item.kind === (todo ? 'needs_input' : status === 'failed' ? 'failed' : 'done') && item.createdAt >= timestamp - 5000);
    const notification = notifications[0];
    entries.push({ key, status, timestamp, todo, terminal, provider,
      title: session?.title || terminal.title,
      preview: terminal.last_preview || notification?.body || session?.latest_preview || '',
      workspace: session?.project_name || terminal.cwd.split(/[\\/]/).filter(Boolean).pop() || 'Workspace',
      read: !todo && (mark?.read ?? notification?.read ?? true),
      notificationIds: notifications.map((item) => item.id), notification });
  }
  // Notifications survive a closed PTY. Live PTYs above supply their current turn instead of stale events.
  const seen = new Set<string>();
  for (const item of history) {
    if (item.kind === 'info' || (item.terminalId && terminalIds.has(item.terminalId))) continue;
    const identity = item.terminalId || item.id;
    if (seen.has(identity)) continue;
    seen.add(identity);
    const key = `notification:${item.id}`;
    if (marks[key]?.cleared) continue;
    entries.push({ key, status: item.kind === 'needs_input' ? 'attention' : item.kind,
      title: item.title, preview: item.body, timestamp: item.createdAt,
      workspace: item.workspaceName || item.cwd?.split(/[\\/]/).filter(Boolean).pop() || 'Workspace',
      read: marks[key]?.read ?? item.read, todo: false,
      notificationIds: [item.id], notification: item });
  }
  return entries.sort((a, b) => Number(a.read) - Number(b.read) || b.timestamp - a.timestamp || a.key.localeCompare(b.key));
}
