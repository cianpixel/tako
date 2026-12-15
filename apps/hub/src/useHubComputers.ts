import { useCallback, useEffect, useRef, useState } from 'react';
import type { P2PSessionController } from '@tako/remote/p2pSession';
import type { P2PConnectPhase, P2PRouteMode } from '@tako/remote/p2pSession';
import { connectedComputer, preparedComputer, releaseComputer } from './hubConnections';
import type { HubHostInfo } from '@tako/remote/hubStore';
import { resolveTerminalProvider } from '@tako/remote/terminalProvider';

export interface HubAgent {
  id: string;
  title: string;
  provider?: string;
  project_id?: string;
  project_name?: string;
  cwd?: string;
  raw_cwd?: string;
  last_active_at?: string;
  last_preview?: string;
  latest_preview?: string;
  status?: string;
  activity_state?: string;
  native_session_id?: string;
  resumed_session_id?: string;
  command?: string;
  account_id?: string;
}
export interface HubQuota {
  account_id: string;
  provider: string;
  display_name: string;
  status: string;
  error?: string;
  session_window?: { remaining_percent: number; resets_at?: number };
  weekly_window?: { remaining_percent: number; resets_at?: number };
}
export interface HubUsage {
  summary: { total_tokens: number; estimated_cost_usd: number; sessions: number };
  codex_accounts?: HubQuota[];
  antigravity_accounts?: HubQuota[];
  antigravity?: HubQuota;
  updated_at?: number;
}
export interface ComputerSnapshot {
  host: HubHostInfo;
  state: 'connecting' | 'ready' | 'offline' | 'error';
  error?: string;
  sessions?: HubAgent[];
  terminals?: HubAgent[];
  usage?: HubUsage;
  updatedAt?: number;
  connectionPhase?: P2PConnectPhase;
  routeMode?: P2PRouteMode;
}

/** Each PC keeps its own encrypted connection. Catalog reads never mount its UI. */
export function useHubComputers(origin: string, hosts: HubHostInfo[]) {
  const clients = useRef(
    new Map<
      string,
      {
        client: P2PSessionController;
        events?: WebSocket;
        refreshTimer?: number;
        unsubscribe?: () => void;
      }
    >(),
  );
  const refreshFromEvent = useRef<(host: HubHostInfo) => void>(() => {});
  const active = useRef(true);
  const inFlight = useRef(new Map<string, Promise<void>>());
  const notificationStates = useRef(new Map<string, string>());
  const [computers, setComputers] = useState<Record<string, ComputerSnapshot>>({});
  const currentHosts = useRef(hosts);
  currentHosts.current = hosts;
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
      for (const [id, entry] of clients.current) {
        window.clearTimeout(entry.refreshTimer);
        entry.events?.close();
        entry.unsubscribe?.();
        releaseComputer(origin, id);
      }
      clients.current.clear();
    };
  }, [origin]);
  const clientOf = useCallback(
    async (host: HubHostInfo) => {
      if (!host.online) throw new Error('Computer is offline.');
      let entry = clients.current.get(host.id);
      const prepared = preparedComputer(origin, host);
      if (entry && entry.client !== prepared.client) {
        entry.unsubscribe?.();
        entry.events?.close();
        clients.current.delete(host.id);
        entry = undefined;
      }
      if (!entry) {
        entry = { client: prepared.client };
        clients.current.set(host.id, entry);
        entry.unsubscribe = entry.client.subscribe((state) => {
          if (!active.current) return;
          setComputers((old) => ({
            ...old,
            [host.id]: {
              ...old[host.id],
              host,
              state:
                state.phase === 'connected' && old[host.id]?.updatedAt
                  ? 'ready'
                  : state.phase === 'failed'
                    ? 'error'
                    : 'connecting',
              connectionPhase: state.phase,
              routeMode: state.routeMode,
              error: state.error,
            },
          }));
        });
      }
      const client = await connectedComputer(origin, host);
      if (!active.current || client !== entry.client || clients.current.get(host.id) !== entry)
        throw new Error('The selected computer changed while connecting.');
      if (!entry.events || entry.events.readyState === 3) {
        try {
          entry.events = entry.client.openRealtimeSocket('/api/v1/events');
          entry.events.onmessage = (event) => {
            try {
              const value = JSON.parse(event.data);
              if (!value.replay && document.visibilityState === 'visible' && /TakoHubAndroid\/[12]\b/.test(navigator.userAgent) && (value.type === 'terminal.activity' || value.type === 'terminal.turn_completed')) {
                const terminal = value.payload;
                const state = terminal?.activity_state;
                if (terminal?.id && typeof state === 'string') {
                  const key = `${host.id}:${terminal.id}`;
                  const previous = notificationStates.current.get(key);
                  notificationStates.current.set(key, state);
                  if (state !== previous && (state === 'permission' || (state === 'done' && previous === 'working'))) {
                    const workspace = String(terminal.cwd || '').split(/[\\/]/).filter(Boolean).pop() || 'Workspace';
                    const agent = /\bagy\b|antigravity/i.test(`${terminal.title || ''} ${terminal.command || ''}`) ? 'Antigravity' : /codex/i.test(`${terminal.title || ''} ${terminal.command || ''}`) ? 'Codex' : 'Agent';
                    const preview = String(terminal.last_preview || '').replace(/\s+/g, ' ').trim().slice(0, 180);
                    const detail = { kind: state, title: `${workspace} - ${agent} ${state === 'done' ? 'finished' : 'needs input'}`, body: preview || (state === 'done' ? `${agent} finished.` : `${agent} is waiting for your confirmation.`), host: host.name, id: `${host.id}:${terminal.id}`, hostId: host.id, terminalId: terminal.id };
                    window.prompt('tako:agent-notification', /TakoHubAndroid\/2\b/.test(navigator.userAgent) ? JSON.stringify(detail) : state);
                  }
                }
              }
              if (value.type === 'workload.updated')
                window.dispatchEvent(
                  new CustomEvent('tako:catalog-updated', { detail: { hostId: host.id } }),
                );
              else if (/^(terminal|session|agent)\./.test(value.type) && !entry!.refreshTimer)
                entry!.refreshTimer = window.setTimeout(() => {
                  entry!.refreshTimer = undefined;
                  refreshFromEvent.current(host);
                }, 100);
            } catch {}
          };
        } catch {}
      }
      return entry.client;
    },
    [origin],
  );
  const request = useCallback(
    async <T>(host: HubHostInfo, path: string, init?: RequestInit): Promise<T> => {
      const client = await clientOf(host);
      const controller = new AbortController();
      const timer = window.setTimeout(() => controller.abort(), 15000);
      try {
        let response: Response;
        try {
          response = await client.fetchOverP2P(path, { ...init, signal: controller.signal });
        } catch (failure) {
          void client.checkConnection().catch(() => {});
          if (init?.method && init.method !== 'GET')
            throw new Error(
              'The result is unknown because the connection was lost. Refresh this computer before trying again.',
            );
          throw failure;
        }
        const result = await response.json().catch(() => {
          if (response.ok)
            throw new Error(
              init?.method && init.method !== 'GET'
                ? 'The result is unknown because the PC response was interrupted. Refresh this computer before trying again.'
                : 'The PC response was interrupted. Refresh to try again.',
            );
          return {};
        });
        if (!response.ok)
          throw new Error(result.error?.message || `PC request failed (${response.status})`);
        return result;
      } finally {
        window.clearTimeout(timer);
      }
    },
    [clientOf],
  );
  const refreshHost = useCallback(
    (host: HubHostInfo, usage = false): Promise<void> => {
      const key = host.id + (usage ? ':usage' : ':agents');
      if (inFlight.current.has(key)) return inFlight.current.get(key)!;
      const work = (async () => {
        if (!host.online) {
          if (active.current)
            setComputers((old) => ({
              ...old,
              [host.id]: { ...old[host.id], host, state: 'offline' },
            }));
          return;
        }
        if (active.current)
          setComputers((old) => ({
            ...old,
            [host.id]: {
              ...old[host.id],
              host,
              state: old[host.id]?.updatedAt ? old[host.id].state : 'connecting',
            },
          }));
        try {
          const result = usage
            ? { usage: await request<HubUsage>(host, '/api/v1/usage') }
            : await Promise.all([
                request<{ items: HubAgent[] }>(host, '/api/v1/sessions?limit=200'),
                request<{ items: HubAgent[] }>(host, '/api/v1/terminals'),
                request<{ items: { id: string; provider: string }[] }>(host, '/api/v1/accounts'),
              ]).then(([sessions, terminals, accounts]) => ({
                sessions: sessions.items || [],
                terminals: (terminals.items || []).map((item) => ({
                  ...item,
                  provider: resolveTerminalProvider(item, accounts.items) || item.provider,
                })),
              }));
          if (active.current)
            setComputers((old) => ({
              ...old,
              [host.id]: {
                ...old[host.id],
                host,
                state: 'ready',
                connectionPhase: clients.current.get(host.id)?.client.getState().phase,
                routeMode: clients.current.get(host.id)?.client.getState().routeMode,
                error: undefined,
                ...result,
                updatedAt: Date.now(),
              },
            }));
        } catch (error) {
          if (active.current)
            setComputers((old) => ({
              ...old,
              [host.id]: {
                ...old[host.id],
                host,
                state: 'error',
                error: error instanceof Error ? error.message : 'Could not reach this computer.',
              },
            }));
        }
      })().finally(() => inFlight.current.delete(key));
      inFlight.current.set(key, work);
      return work;
    },
    [request],
  );
  refreshFromEvent.current = (host) => {
    void refreshHost(host);
  };
  const refresh = useCallback(
    async (usage = false) => {
      const queue = [...currentHosts.current];
      await Promise.all(
        [0, 1].map(async () => {
          let host;
          while ((host = queue.shift())) await refreshHost(host, usage);
        }),
      );
    },
    [refreshHost],
  );
  const hostKey = hosts.map((host) => host.id + ':' + host.online).join('|');
  useEffect(() => {
    if (hostKey) void refresh();
  }, [hostKey, refresh]);
  useEffect(() => {
    let resuming = false;
    const resume = () => {
      if (document.visibilityState === 'visible' && !resuming) {
        resuming = true;
        void Promise.all(
          [...clients.current.values()].map((entry) => entry.client.checkConnection()),
        )
          .then(() => refresh())
          .catch(() => {})
          .finally(() => { resuming = false; });
      }
    };
    document.addEventListener('visibilitychange', resume);
    window.addEventListener('online', resume);
    window.addEventListener('pageshow', resume);
    const timer = window.setInterval(resume, 20000);
    return () => {
      document.removeEventListener('visibilitychange', resume);
      window.removeEventListener('online', resume);
      window.removeEventListener('pageshow', resume);
      window.clearInterval(timer);
    };
  }, [refresh]);
  useEffect(() => {
    const ids = new Set(hosts.map((host) => host.id));
    for (const [id, entry] of clients.current)
      if (!ids.has(id)) {
        window.clearTimeout(entry.refreshTimer);
        entry.events?.close();
        entry.unsubscribe?.();
        releaseComputer(origin, id);
        clients.current.delete(id);
      }
    setComputers((old) => Object.fromEntries(Object.entries(old).filter(([id]) => ids.has(id))));
  }, [hosts]);
  const disconnectHost = (id: string) => {
    const entry = clients.current.get(id);
    if (entry) {
      window.clearTimeout(entry.refreshTimer);
      entry.events?.close();
      entry.unsubscribe?.();
      releaseComputer(origin, id);
      clients.current.delete(id);
    }
    setComputers((old) => (old[id] ? { ...old, [id]: { ...old[id], state: 'offline' } } : old));
  };
  return { computers, request, refresh, refreshHost, disconnectHost };
}
