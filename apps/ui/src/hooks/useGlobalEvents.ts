import { useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { api, TerminalInfo } from '../api/client';
import { pullSyncedPrefs } from '../utils/syncedPrefs';

// Subscribes to /api/v1/events so history, accounts, projects, and terminal lists refresh in real time.
export function useGlobalEvents(enabled: boolean) {
  const qc = useQueryClient();

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    let ws: WebSocket | null = null;
    let reconnectTimer: number | undefined;
    let lastSeq = 0;
    let retryAttempt = 0;

    // Coalesce bursty WebSocket invalidations to prevent redundant HTTP storms
    const pendingInvalidations = new Map<string, number>();
    const scheduleInvalidate = (key: string, queryKey: readonly unknown[], delayMs: number) => {
      if (pendingInvalidations.has(key)) return;
      const tid = window.setTimeout(() => {
        pendingInvalidations.delete(key);
        if (!cancelled) {
          void qc.invalidateQueries({ queryKey });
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

    const connect = async () => {
      if (cancelled) return;
      try {
        const { ticket } = await api.wsTicket();
        if (cancelled) return;
        const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
        ws = new WebSocket(`${proto}//${location.host}/api/v1/events?after_seq=${lastSeq}&ticket=${encodeURIComponent(ticket)}`);
        ws.onopen = () => {
          retryAttempt = 0;
        };
        ws.onmessage = (ev) => {
          try {
            const msg = JSON.parse(ev.data);
            if (typeof msg.sequence === 'number') lastSeq = msg.sequence;
            switch (msg.type) {
              case 'history.updated':
                scheduleInvalidate('sessions', ['sessions'], 500);
                scheduleInvalidate('projects', ['projects'], 500);
                break;
              case 'account.changed':
                scheduleInvalidate('accounts', ['accounts'], 150);
                scheduleInvalidate('sessions', ['sessions'], 300);
                break;
              case 'project.updated':
                scheduleInvalidate('projects', ['projects'], 150);
                break;
              case 'settings.updated':
                void pullSyncedPrefs();
                break;
              case 'terminal.activity':
              case 'terminal.updated': {
                const updated = msg.payload as TerminalInfo | undefined;
                if (updated && updated.id) {
                  let patched = false;
                  qc.setQueryData<{ items: TerminalInfo[] }>(['terminals'], (prev) => {
                    if (!prev || !Array.isArray(prev.items)) return prev;
                    const idx = prev.items.findIndex((t) => t.id === updated.id);
                    if (idx < 0) return prev;
                    patched = true;
                    const next = prev.items.slice();
                    next[idx] = { ...next[idx], ...updated };
                    return { ...prev, items: next };
                  });
                  if (!patched) {
                    scheduleInvalidate('terminals', ['terminals'], 100);
                  }
                } else {
                  scheduleInvalidate('terminals', ['terminals'], 150);
                }
                break;
              }
              case 'terminal.created':
              case 'terminal.exited':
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
