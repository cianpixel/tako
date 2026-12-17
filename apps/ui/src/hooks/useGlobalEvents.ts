import { useEffect, useRef } from 'react';
import { useQueryClient, type InvalidateQueryFilters, type InvalidateOptions } from '@tanstack/react-query';
import { api, GitStatusResponse, SessionSummary, TerminalInfo } from '../api/client';
import { notificationStore } from '../utils/notifications';
import { acknowledgeTerminalActivity, refreshActivityMarks } from '../utils/activityMarks';
import { pullSyncedPrefs } from '../utils/syncedPrefs';
import { pathsMatch } from '../utils/workspaceNames';
import { resolveTerminalProvider } from '../utils/terminalProvider';
import { isCurrentReplayedTransition, isRecentAgentReplay } from '../utils/agentEventReplay';
import { openTakoRealtimeSocket, p2pSession } from '../p2p/p2pSession';

// Subscribes to /api/v1/events so history, accounts, projects, and terminal lists refresh in real time.
export function useGlobalEvents(enabled: boolean, getActiveTerminalId?: () => string | null) {
  const qc = useQueryClient();
  const getActiveIdRef = useRef(getActiveTerminalId);
  getActiveIdRef.current = getActiveTerminalId;

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    let ws: WebSocket | null = null;
    let reconnectTimer: number | undefined;
    let lastSeq = 0;
    let retryAttempt = 0;

    // Coalesce bursty WebSocket invalidations to prevent redundant HTTP storms
    const invalidate=(filters:InvalidateQueryFilters,options?:InvalidateOptions)=>qc.invalidateQueries({...filters,...(document.hidden?{refetchType:'none' as const}:{})},options);
    const pendingInvalidations = new Map<string, number>();
    const runningInvalidations = new Set<string>();
    const dirtyInvalidations = new Set<string>();
    const scheduleInvalidate = (key: string, queryKey: readonly unknown[], delayMs: number) => {
      if (runningInvalidations.has(key)) { dirtyInvalidations.add(key); return; }
      if (pendingInvalidations.has(key)) return;
      const tid = window.setTimeout(() => {
        pendingInvalidations.delete(key);
        if (!cancelled) {
          if (qc.getQueryCache().findAll({ queryKey }).some(query => query.state.fetchStatus === 'fetching')) dirtyInvalidations.add(key);
          runningInvalidations.add(key);
          void invalidate({ queryKey }, { cancelRefetch: false }).finally(() => {
            runningInvalidations.delete(key);
            if (!cancelled && dirtyInvalidations.delete(key)) scheduleInvalidate(key, queryKey, delayMs);
          });
        }
      }, delayMs);
      pendingInvalidations.set(key, tid);
    };

    const nextBackoffMs = () => {
      const base = Math.min(20000, 1500 * Math.pow(2, retryAttempt));
      retryAttempt = Math.min(retryAttempt + 1, 5);
      const jitter = Math.floor(Math.random() * 600);
      return base + jitter;
    };

    const cachedAccounts = () => qc.getQueryData<{ items: { id: string; provider: string }[] }>(['accounts'])?.items ?? [];
    const findSessionContext = (term: TerminalInfo) => {
      const cachedSessions =
        qc.getQueryData<{ items: SessionSummary[] }>(['sessions', 'all'])?.items ?? [];
      const termProvider = resolveTerminalProvider(term, cachedAccounts());
      const matchedSess =
        (term.resumed_session_id
          ? cachedSessions.find((s) => s.id === term.resumed_session_id)
          : undefined) ??
        cachedSessions.find((s) => s.provider === termProvider && term.native_session_id &&
          s.native_session_id === term.native_session_id);
      return {
        title: matchedSess?.title,
        latestPreview: term.last_preview,
      };
    };

    const connect = async () => {
      if (cancelled) return;
      try {
        const resumeFromSeq = lastSeq;
        if (p2pSession.isActive()) {
          ws = openTakoRealtimeSocket(`/api/v1/events?after_seq=${lastSeq}`);
        } else {
          const { ticket } = await api.wsTicket();
          if (cancelled) return;
          const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
          ws = openTakoRealtimeSocket(`${proto}//${location.host}/api/v1/events?after_seq=${lastSeq}&ticket=${encodeURIComponent(ticket)}`);
        }
        ws.onopen = () => {
          retryAttempt = 0;
          // The event buffer is bounded; a long disconnect can miss transitions.
          // Reconcile current terminals and durable Activity on every reconnect.
          void invalidate({ queryKey: ['terminals'] });
          void invalidate({ queryKey: ['activity-history'] });
          void invalidate({ queryKey: ['sleeping-agents'] });
          void invalidate({ queryKey: ['workspace-tree'] });
          void invalidate({ queryKey: ['workspace-file'] });
          void invalidate({ queryKey: ['workspace-git-file-diff'] });
          void invalidate({ queryKey: ['workspace-git-status'] });
          scheduleInvalidate('search-reconnect', ['workspace-search'], 350);
          scheduleInvalidate('find-reconnect', ['workspace-find'], 350);
          window.dispatchEvent(new CustomEvent('tako:workspace-files-changed'));
        };
        ws.onmessage = (ev) => {
          try {
            const msg = JSON.parse(ev.data);
            if (typeof msg.sequence === 'number') lastSeq = msg.sequence;
            // Guard against replaying historical EventBus events on initial connect (after_seq=0)
            const msgTs = typeof msg.timestamp === 'string' ? Date.parse(msg.timestamp) : NaN;
            const isFreshLiveEvent = !Number.isFinite(msgTs) || Date.now() - msgTs < 15_000;
            const isRecentReplay = isRecentAgentReplay(!!msg.replay, resumeFromSeq, msgTs, Date.now());
            switch (msg.type) {
              case 'capabilities.updated':
                scheduleInvalidate('capabilities', ['capabilities'], 100);
                break;
              case 'history.updated':
                scheduleInvalidate('sessions', ['sessions'], 500);
                scheduleInvalidate('projects', ['projects'], 500);
                break;
              case 'workspace.sleeping_agents.updated':
                scheduleInvalidate('sleeping-agents', ['sleeping-agents'], 100);
                break;
              case 'workspace.sleep_states.updated':
                scheduleInvalidate('workspace-sleep-states', ['workspace-sleep-states'], 100);
                break;
              case 'account.changed':
                scheduleInvalidate('accounts', ['accounts'], 150);
                scheduleInvalidate('usage', ['usage'], 300);
                scheduleInvalidate('sessions', ['sessions'], 300);
                break;
              case 'account.login.failed': {
                const payload = msg.payload as { message?: string };
                if (isFreshLiveEvent && payload?.message) {
                  notificationStore.notify({ kind: 'failed', title: 'Antigravity sign-in', body: payload.message, dedupeKey: `agy-login:${payload.message}` });
                }
                scheduleInvalidate('accounts', ['accounts'], 150);
                break;
              }
              case 'project.updated':
                scheduleInvalidate('projects', ['projects'], 150);
                scheduleInvalidate('worktrees', ['worktrees'], 200);
                scheduleInvalidate('branches', ['branches'], 200);
                break;
              case 'workspace.git.changed': {
                const payload = msg.payload as
                  | { cwd?: string; status?: GitStatusResponse }
                  | undefined;
                if (isFreshLiveEvent && payload?.cwd && payload.status) {
                  const watchedCwd = payload.cwd;
                  const nextStatus = payload.status;
                  // Directly hydrate matching React Query caches (zero extra HTTP round-trip!).
                  const queries = qc.getQueryCache().findAll({ queryKey: ['workspace-git-status'] });
                  let branchChanged = false;
                  let historyChanged = false;
                  for (const q of queries) {
                    const qCwd = typeof q.queryKey[1] === 'string' ? q.queryKey[1] : '';
                    if (qCwd && pathsMatch(qCwd, watchedCwd)) {
                      const prev = q.state.data as GitStatusResponse | undefined;
                      if (prev && prev.branch !== nextStatus.branch) {
                        branchChanged = true;
                      }
                      if (!prev || prev.head_oid !== nextStatus.head_oid || prev.ahead !== nextStatus.ahead || prev.behind !== nextStatus.behind) historyChanged = true;
                      qc.setQueryData(q.queryKey, nextStatus);
                    }
                  }
                  for (const query of qc.getQueryCache().findAll({ queryKey: ['workspace-git-file-diff'] })) {
                    if (typeof query.queryKey[1] === 'string' && pathsMatch(query.queryKey[1], watchedCwd)) scheduleInvalidate(`git-file-diff:${JSON.stringify(query.queryKey)}`, query.queryKey, 220);
                  }
                  if (historyChanged || branchChanged) {
                    for (const type of ['workspace-git-history', 'workspace-git-compare']) for (const query of qc.getQueryCache().findAll({ queryKey: [type] })) {
                      if (typeof query.queryKey[1] === 'string' && pathsMatch(query.queryKey[1], watchedCwd)) scheduleInvalidate(`${type}:${JSON.stringify(query.queryKey)}`, query.queryKey, 220);
                    }
                  }
                  if (branchChanged) {
                    scheduleInvalidate('git-branches', ['workspace-git-branches'], 150);
                    scheduleInvalidate('worktrees', ['worktrees'], 200);
                  }
                }
                break;
              }
              case 'workspace.tree.changed': {
                const payload = msg.payload as
                  | { cwd?: string; full?: boolean; dirs?: string[]; modified_files?: string[]; history?: Awaited<ReturnType<typeof api.workspaceHistory>>; changes?: { from: string; to?: string; deleted?: boolean }[] }
                  | undefined;
                if (isFreshLiveEvent && payload?.cwd) {
                  const watchedCwd = payload.cwd;
                  window.dispatchEvent(new CustomEvent('tako:workspace-files-changed', { detail: payload }));
                  for (const query of [...qc.getQueryCache().findAll({ queryKey: ['workspace-find'] }), ...qc.getQueryCache().findAll({ queryKey: ['workspace-search'] })]) {
                    if (typeof query.queryKey[1] === 'string' && pathsMatch(query.queryKey[1], watchedCwd)) scheduleInvalidate(`search:${JSON.stringify(query.queryKey)}`, query.queryKey, 350);
                  }
                  if (payload.history) for (const query of qc.getQueryCache().findAll({ queryKey: ['workspace-file-history'] })) {
                    if (typeof query.queryKey[1] === 'string' && pathsMatch(query.queryKey[1], watchedCwd)) qc.setQueryData(query.queryKey, payload.history);
                  }
                  const treeQueries = qc.getQueryCache().findAll({ queryKey: ['workspace-tree'] });
                  if (payload.full) {
                    for (const q of treeQueries) {
                      const qCwd = typeof q.queryKey[1] === 'string' ? q.queryKey[1] : '';
                      if (qCwd && pathsMatch(qCwd, watchedCwd)) {
                        void invalidate({ queryKey: q.queryKey, exact: true, refetchType: 'none' });
                        scheduleInvalidate(`tree:${JSON.stringify(q.queryKey)}`, q.queryKey, 80);
                      }
                    }
                  } else if (Array.isArray(payload.dirs) && payload.dirs.length > 0) {
                    const dirSet = new Set(payload.dirs.map((d) => d.replace(/\\/g, '/').toLowerCase()));
                    for (const q of treeQueries) {
                      const qCwd = typeof q.queryKey[1] === 'string' ? q.queryKey[1] : '';
                      const qRel = typeof q.queryKey[2] === 'string' ? q.queryKey[2].replace(/\\/g, '/').toLowerCase() : '';
                      if (qCwd && pathsMatch(qCwd, watchedCwd) && dirSet.has(qRel)) {
                        void invalidate({ queryKey: q.queryKey, exact: true, refetchType: 'none' });
                        scheduleInvalidate(`tree:${JSON.stringify(q.queryKey)}`, q.queryKey, 80);
                      }
                    }
                  }
                  // Refresh open File / Diff views if their file was modified on disk.
                  if (payload.full || payload.changes?.length || (Array.isArray(payload.modified_files) && payload.modified_files.length > 0)) {
                    const fileSet = new Set((payload.modified_files ?? []).map((f) => f.replace(/\\/g, '/').toLowerCase()));
                    const fileQueries = [
                      ...qc.getQueryCache().findAll({ queryKey: ['workspace-file'] }),
                      ...qc.getQueryCache().findAll({ queryKey: ['workspace-git-file-diff'] }),
                    ];
                    for (const q of fileQueries) {
                      const qCwd = typeof q.queryKey[1] === 'string' ? q.queryKey[1] : '';
                      const qPath = typeof q.queryKey[2] === 'string' ? q.queryKey[2].replace(/\\/g, '/').toLowerCase() : '';
                      const pathChanged = payload.changes?.some(change => [change.from, change.to].some(path => path && (qPath === path.toLowerCase() || qPath.startsWith(path.toLowerCase() + '/'))));
                      let path = qPath; let modified = fileSet.has(path);
                      while (!modified && path.includes('/')) { path = path.slice(0, path.lastIndexOf('/')); modified = fileSet.has(path); }
                      if (qCwd && pathsMatch(qCwd, watchedCwd) && (payload.full || modified || pathChanged)) {
                        void invalidate({ queryKey: q.queryKey, exact: true });
                      }
                    }
                  }
                }
                break;
              }
              case 'settings.updated':
                void pullSyncedPrefs();
                void invalidate({ queryKey: ['launcher-account'] });
                void invalidate({ queryKey: ['remote-network'] });
                break;
              case 'activity.marks.updated':
                void refreshActivityMarks();
                break;
              case 'task.updated':
                void invalidate({ queryKey: ['workspace-tasks'] });
                break;
              case 'workload.updated':
                void invalidate({ queryKey: ['automations'] });
                void invalidate({ queryKey: ['desktop-bots'] });
                void invalidate({ queryKey: ['agent-runs'] });
                break;
              case 'notification.clicked': {
                const payload = msg.payload as
                  | { id?: string; terminal_id?: string; project_id?: string; cwd?: string }
                  | undefined;
                if (payload?.id || payload?.terminal_id || payload?.cwd) {
                  notificationStore.jumpToById(payload.id || '', {
                    terminalId: payload.terminal_id,
                    projectId: payload.project_id,
                    cwd: payload.cwd,
                  });
                }
                break;
              }
              case 'terminal.turn_completed': {
                scheduleInvalidate('activity-history', ['activity-history'], 300);
                const ended = msg.payload as TerminalInfo;
                if ((!msg.replay && isFreshLiveEvent || isRecentReplay) && ended?.activity_turn_id) {
                  // A newer prompt may have started while this event was in flight.
                  void api.listTerminals().then(({ items }) => {
                    if (cancelled) return;
                    const current = items.find((item) => item.id === ended.id);
                    if (current?.status === 'running' && current.activity_state === 'done' &&
                      current.activity_turn_id === ended.activity_turn_id) {
                      const cached = qc.getQueryData<{ items: TerminalInfo[] }>(['terminals'])
                        ?.items.find((item) => item.id === ended.id);
                      if ((cached?.activity_revision ?? 0) > (ended.activity_revision ?? 0)) return;
                      notificationStore.handleTurnCompleted(current, getActiveIdRef.current?.() ?? null, cachedAccounts());
                      if (getActiveIdRef.current?.() === current.id && document.visibilityState === 'visible' && document.hasFocus()) acknowledgeTerminalActivity(current);
                    }
                  }).catch(() => {});
                }
                break;
              }
              case 'terminal.activity':
              case 'terminal.updated': {
                const updated = msg.payload as TerminalInfo | undefined;
                if (msg.type === 'terminal.activity') scheduleInvalidate('activity-history', ['activity-history'], 300);
                // Replayed transitions after a short disconnect may still require attention.
                // Check the authoritative current revision first so an answered prompt or
                // a newer turn can never produce a stale alert on reconnection.
                if (isRecentReplay && updated?.id && typeof updated.activity_revision === 'number' &&
                    (updated.activity_state === 'permission' || updated.activity_state === 'waiting' || updated.activity_state === 'blocked' || updated.activity_state === 'failed')) {
                  void api.listTerminals().then(({ items }) => {
                    if (cancelled) return;
                    const current = items.find(item => item.id === updated.id);
                    if (!current || !isCurrentReplayedTransition(updated, current)) return;
                    notificationStore.handleTerminalTransition(
                      { ...current, activity_state: 'working' }, current,
                      getActiveIdRef.current?.() ?? null, findSessionContext(current), cachedAccounts(),
                    );
                    if (getActiveIdRef.current?.() === current.id && document.visibilityState === 'visible' && document.hasFocus()) acknowledgeTerminalActivity(current);
                  }).catch(() => {});
                }
                if (updated && updated.id) {
                  let patched = false;
                  let prevTerm: TerminalInfo | undefined;
                  let mergedTerm: TerminalInfo | undefined;
                  qc.setQueryData<{ items: TerminalInfo[] }>(['terminals'], (prev) => {
                    if (!prev || !Array.isArray(prev.items)) return prev;
                    const idx = prev.items.findIndex((t) => t.id === updated.id);
                    if (idx < 0) return prev;
                    patched = true;
                    if ((updated.activity_revision ?? 0) < (prev.items[idx].activity_revision ?? 0)) return prev;
                    prevTerm = prev.items[idx];
                    mergedTerm = { ...prevTerm, ...updated };
                    const next = prev.items.slice();
                    next[idx] = mergedTerm;
                    return { ...prev, items: next };
                  });
                  if (!msg.replay && isFreshLiveEvent && prevTerm && mergedTerm) {
                    notificationStore.handleTerminalTransition(
                      prevTerm,
                      mergedTerm,
                      getActiveIdRef.current?.() ?? null,
                      findSessionContext(mergedTerm),
                      cachedAccounts(),
                    );
                    if (getActiveIdRef.current?.() === mergedTerm.id && document.visibilityState === 'visible' && document.hasFocus()) acknowledgeTerminalActivity(mergedTerm);
                    if (prevTerm.activity_state !== mergedTerm.activity_state) {
                      scheduleInvalidate('sessions', ['sessions'], 600);
                    }
                  }
                  if (!patched) {
                    scheduleInvalidate('terminals', ['terminals'], 100);
                  }
                } else {
                  scheduleInvalidate('terminals', ['terminals'], 150);
                }
                break;
              }
              case 'terminal.exited': {
                const exitedPayload = msg.payload as Partial<TerminalInfo> | undefined;
                if (exitedPayload && exitedPayload.id) {
                  let prevTerm: TerminalInfo | undefined;
                  let mergedTerm: TerminalInfo | undefined;
                  qc.setQueryData<{ items: TerminalInfo[] }>(['terminals'], (prev) => {
                    if (!prev || !Array.isArray(prev.items)) return prev;
                    const idx = prev.items.findIndex((t) => t.id === exitedPayload.id);
                    if (idx < 0) return prev;
                    prevTerm = prev.items[idx];
                    mergedTerm = { ...prevTerm, ...exitedPayload, status: 'exited', activity_state: 'exited' };
                    const next = prev.items.slice();
                    next[idx] = mergedTerm;
                    return { ...prev, items: next };
                  });
                  if (!msg.replay && isFreshLiveEvent && prevTerm && mergedTerm) {
                    notificationStore.handleTerminalTransition(
                      prevTerm,
                      mergedTerm,
                      getActiveIdRef.current?.() ?? null,
                      findSessionContext(mergedTerm),
                      cachedAccounts(),
                    );
                    if (prevTerm.activity_state !== mergedTerm.activity_state) {
                      scheduleInvalidate('sessions', ['sessions'], 600);
                    }
                  }
                }
                scheduleInvalidate('terminals', ['terminals'], 100);
                scheduleInvalidate('health', ['health'], 250);
                break;
              }
              case 'terminal.created': {
                const created = msg.payload as TerminalInfo | undefined;
                if (created && created.id) {
                  qc.setQueryData<{ items: TerminalInfo[] }>(['terminals'], (prev) => {
                    const items = prev?.items ?? [];
                    if (items.some((t) => t.id === created.id)) return prev;
                    return { items: [...items, created] };
                  });
                }
                scheduleInvalidate('terminals', ['terminals'], 100);
                scheduleInvalidate('health', ['health'], 250);
                break;
              }
              case 'terminal.deleted': {
                const deleted = msg.payload as { id?: string } | undefined;
                if (deleted?.id) {
                  qc.setQueryData<{ items: TerminalInfo[] }>(['terminals'], (prev) => {
                    if (!prev || !Array.isArray(prev.items)) return prev;
                    if (!prev.items.some((t) => t.id === deleted.id)) return prev;
                    return { items: prev.items.filter((t) => t.id !== deleted.id) };
                  });
                }
                scheduleInvalidate('terminals', ['terminals'], 100);
                scheduleInvalidate('health', ['health'], 250);
                break;
              }
              case 'terminal.control_changed':
                scheduleInvalidate('terminals', ['terminals'], 100);
                scheduleInvalidate('health', ['health'], 250);
                break;
            }
          } catch {
            // ignore
          }
        };
        ws.onclose = () => {
          if (!cancelled) reconnectTimer = window.setTimeout(connect, nextBackoffMs());
        };
      } catch {
        if (!cancelled) reconnectTimer = window.setTimeout(connect, nextBackoffMs());
      }
    };

    connect();
    return () => {
      cancelled = true;
      if (reconnectTimer) window.clearTimeout(reconnectTimer);
      for (const tid of pendingInvalidations.values()) {
        window.clearTimeout(tid);
      }
      pendingInvalidations.clear();
      ws?.close();
    };
  }, [enabled, qc]);
}
