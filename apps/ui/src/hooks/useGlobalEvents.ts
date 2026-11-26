import { useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { api } from '../api/client';
import { pullSyncedPrefs } from '../utils/syncedPrefs';

// Subscribes to /api/v1/events so history, accounts, projects, and terminal lists refresh in real time.
export function useGlobalEvents(enabled: boolean) {
  const qc = useQueryClient();

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    let ws: WebSocket | null = null;
    let timer: number | undefined;
    let lastSeq = 0;

    const connect = async () => {
      if (cancelled) return;
      try {
        const { ticket } = await api.wsTicket();
        if (cancelled) return;
        const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
        ws = new WebSocket(`${proto}//${location.host}/api/v1/events?after_seq=${lastSeq}&ticket=${encodeURIComponent(ticket)}`);
        ws.onmessage = (ev) => {
          try {
            const msg = JSON.parse(ev.data);
            if (typeof msg.sequence === 'number') lastSeq = msg.sequence;
            switch (msg.type) {
              case 'history.updated':
                qc.invalidateQueries({ queryKey: ['sessions'] });
                qc.invalidateQueries({ queryKey: ['projects'] });
                break;
              case 'account.changed':
                qc.invalidateQueries({ queryKey: ['accounts'] });
                qc.invalidateQueries({ queryKey: ['sessions'] });
                break;
              case 'project.updated':
                qc.invalidateQueries({ queryKey: ['projects'] });
                break;
              case 'settings.updated':
                void pullSyncedPrefs();
                break;
              case 'terminal.created':
              case 'terminal.exited':
              case 'terminal.updated':
              case 'terminal.activity':
              case 'terminal.control_changed':
                qc.invalidateQueries({ queryKey: ['terminals'] });
                qc.invalidateQueries({ queryKey: ['health'] });
                break;
            }
          } catch {
            // ignore
          }
        };
        ws.onclose = () => {
          if (!cancelled) timer = window.setTimeout(connect, 2500);
        };
      } catch {
        if (!cancelled) timer = window.setTimeout(connect, 3000);
      }
    };

    connect();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
      ws?.close();
    };
  }, [enabled, qc]);
}
