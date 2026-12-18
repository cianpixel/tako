import { api, resolveEffectiveAgentState, type TerminalInfo } from '../api/client';
import { p2pSession } from '../p2p/p2pSession';
import { terminalActivityKey, type InboxMark } from './activityInbox';

export const ACTIVITY_MARKS_KEY = 'tako_activity_inbox_marks_v1';
const OUTBOX_KEY = 'tako_activity_inbox_outbox_v1';
const flushing = new Set<string>();
const retryTimers = new Map<string, number>();
const versions = new Map<string, number>();
const refreshes = new Map<string, number>();

function scope(): string { return p2pSession.getState().host?.id || 'local'; }
function keyFor(base: string, host: string): string { return host === 'local' ? base : `${base}:host:${encodeURIComponent(host)}`; }
export function activityMarksStorageKey(): string { return keyFor(ACTIVITY_MARKS_KEY, scope()); }

function load(key: string): Record<string, InboxMark> {
  try {
    const value = JSON.parse(localStorage.getItem(key) || '{}');
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
    const clean: Record<string, InboxMark> = {};
    for (const [id, raw] of Object.entries(value)) {
      if (!id || id.length > 512 || !raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
      const candidate = raw as Record<string, unknown>;
      const mark: InboxMark = {};
      if (typeof candidate.read === 'boolean') mark.read = candidate.read;
      if (typeof candidate.cleared === 'boolean') mark.cleared = candidate.cleared;
      if (Object.keys(mark).length) clean[id] = mark;
    }
    return clean;
  } catch { return {}; }
}
function save(key: string, value: Record<string, InboxMark>): boolean {
  try { localStorage.setItem(key, JSON.stringify(value)); return true; } catch { return false; }
}
function publish(host: string, marks: Record<string, InboxMark>): void {
  if (!save(keyFor(ACTIVITY_MARKS_KEY, host), marks)) return;
  if (scope() !== host) return;
  window.dispatchEvent(new Event('tako:activity-inbox-marks'));
}

export function readActivityMarks(): Record<string, InboxMark> { return load(activityMarksStorageKey()); }
function overlay(base: Record<string, InboxMark>, pending: Record<string, InboxMark>): Record<string, InboxMark> {
  const result = { ...base };
  for (const [key, mark] of Object.entries(pending)) result[key] = { ...result[key], ...mark };
  return result;
}

function retry(host: string): void {
  if (retryTimers.has(host)) return;
  retryTimers.set(host, window.setTimeout(() => {
    retryTimers.delete(host);
    if (scope() === host) void refreshActivityMarks();
  }, 3000));
}

async function flushActivityMarks(host: string): Promise<void> {
  if (flushing.has(host) || scope() !== host) return;
  flushing.add(host);
  try {
    while (scope() === host) {
      const pending = load(keyFor(OUTBOX_KEY, host));
      const keys = Object.keys(pending).slice(0, 1000);
      if (!keys.length) return;
      const batch = Object.fromEntries(keys.map((key) => [key, pending[key]]));
      const result = await api.patchActivityMarks(batch);
      if (scope() !== host) return;
      versions.set(host, (versions.get(host) ?? 0) + 1);
      const remaining = load(keyFor(OUTBOX_KEY, host));
      for (const key of keys) {
        if (JSON.stringify(remaining[key]) === JSON.stringify(batch[key])) delete remaining[key];
      }
      save(keyFor(OUTBOX_KEY, host), remaining);
      publish(host, overlay(result.marks, remaining));
    }
  } catch { retry(host); }
  finally { flushing.delete(host); }
}

export function writeActivityMarks(marks: Record<string, InboxMark>): void {
  const host = scope();
  const before = load(keyFor(ACTIVITY_MARKS_KEY, host));
  const pending = load(keyFor(OUTBOX_KEY, host));
  for (const [key, mark] of Object.entries(marks)) {
    if (JSON.stringify(mark) !== JSON.stringify(before[key])) pending[key] = { ...pending[key], ...mark };
  }
  if (!save(keyFor(OUTBOX_KEY, host), pending)) return;
  versions.set(host, (versions.get(host) ?? 0) + 1);
  publish(host, marks);
  void flushActivityMarks(host);
}

/** Reconcile the active host without overwriting unsent local edits or another device's marks. */
export async function refreshActivityMarks(): Promise<void> {
  const host = scope();
  const version = versions.get(host) ?? 0;
  const revision = (refreshes.get(host) ?? 0) + 1;
  refreshes.set(host, revision);
  try {
    const result = await api.getActivityMarks();
    if (scope() !== host || refreshes.get(host) !== revision) return;
    if ((versions.get(host) ?? 0) !== version) { void refreshActivityMarks(); return; }
    const pending = load(keyFor(OUTBOX_KEY, host));
    const local = load(keyFor(ACTIVITY_MARKS_KEY, host));
    for (const [key, value] of Object.entries(local)) {
      if (!(key in result.marks) && !(key in pending)) pending[key] = value;
    }
    if (!save(keyFor(OUTBOX_KEY, host), pending)) return;
    publish(host, overlay(result.marks, pending));
    void flushActivityMarks(host);
  } catch { retry(host); }
}

const manualUnread = new Set<string>();
let viewedTerminalId: string | null = null;
export function setViewedActivityTerminal(id: string | null): void {
  if (id !== viewedTerminalId) manualUnread.clear();
  viewedTerminalId = id;
}

export function setTerminalActivitiesRead(terminals: readonly TerminalInfo[], read: boolean): void {
  const marks = readActivityMarks();
  for (const terminal of terminals) {
    const state = resolveEffectiveAgentState(terminal);
    if (!['done', 'failed', 'unconfirmed'].includes(state) || (!terminal.activity_updated_at && !terminal.activity_turn_id)) continue;
    const key = terminalActivityKey(terminal, state);
    marks[key] = {...marks[key], read, cleared: false};
    if (!read && terminal.id === viewedTerminalId) manualUnread.add(key);
    else manualUnread.delete(key);
  }
  writeActivityMarks(marks);
}

export function acknowledgeTerminalActivity(terminal: TerminalInfo, explicit = false): void {
  const state = resolveEffectiveAgentState(terminal, Date.now());
  if (!['done', 'failed', 'unconfirmed'].includes(state)) return;
  if (!terminal.activity_updated_at && !terminal.activity_turn_id) return;
  const key = terminalActivityKey(terminal, state);
  if (!explicit && manualUnread.has(key)) return;
  manualUnread.delete(key);
  const marks = readActivityMarks();
  if (marks[key]?.read === true || marks[key]?.cleared) return;
  writeActivityMarks({ ...marks, [key]: { ...marks[key], read: true } });
}
