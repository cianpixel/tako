import React, { useEffect, useState, useSyncExternalStore } from 'react';
import { Bell } from 'lucide-react';
import { resolveEffectiveAgentState, type TerminalInfo } from '../api/client';
import { activityMarksStorageKey, readActivityMarks } from '../utils/activityMarks';
import { terminalActivityKey } from '../utils/activityInbox';
import { notificationStore } from '../utils/notifications';
import { AgentStateDot } from './WorkspaceTreePanel';

export function TerminalTabStatus({ terminal }: { terminal: TerminalInfo }) {
  const [, refresh] = useState(0);
  const snapshot = useSyncExternalStore(notificationStore.subscribe, notificationStore.getSnapshot);
  useEffect(() => {
    const changed = () => refresh(value => value + 1);
    const storage = (event: StorageEvent) => { if (event.key === activityMarksStorageKey()) changed(); };
    window.addEventListener('tako:activity-inbox-marks', changed);
    window.addEventListener('storage', storage);
    return () => { window.removeEventListener('tako:activity-inbox-marks', changed); window.removeEventListener('storage', storage); };
  }, []);
  if (terminal.status !== 'running') return null;
  const state = resolveEffectiveAgentState(terminal);
  if (state === 'idle') return null;
  if (state === 'done') {
    if (!terminal.activity_updated_at && !terminal.activity_turn_id) return null;
    const key = terminalActivityKey(terminal, 'done');
    const mark = readActivityMarks()[key];
    const notification = snapshot.history.find(item => item.activityKey === key);
    if (mark?.cleared || (mark?.read ?? notification?.read ?? false)) return null;
    return <Bell aria-label="Unread agent completion" className="size-3 text-amber-500" fill="currentColor" />;
  }
  return <AgentStateDot state={state} size="md" />;
}
