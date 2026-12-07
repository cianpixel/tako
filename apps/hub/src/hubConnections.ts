import { P2PSessionController, p2pSession } from '@tako/remote/p2pSession';
import { normalizeOrigin, type HubHostInfo } from '@tako/remote/hubStore';

export type PreparedComputer = {
  host: HubHostInfo;
  client: P2PSessionController;
  connecting?: Promise<void>;
};
const connections = new Map<string, PreparedComputer>();
const keyOf = (origin: string, id: string) => `${normalizeOrigin(origin)}\n${id}`;

export function preparedComputer(origin: string, host: HubHostInfo): PreparedComputer {
  const key = keyOf(origin, host.id);
  let entry = connections.get(key);
  if (entry && entry.host.public_key !== host.public_key) {
    releaseComputer(origin, host.id);
    entry = undefined;
  }
  if (!entry) {
    entry = { host, client: new P2PSessionController(true) };
    connections.set(key, entry);
  }
  entry.host = host;
  return entry;
}

function awaitRecovery(client: P2PSessionController): Promise<void> {
  return new Promise((resolve, reject) => {
    let unsubscribe = () => {};
    const finish = (error?: string) => {
      window.clearTimeout(timer);
      unsubscribe();
      if (error) reject(new Error(error));
      else resolve();
    };
    const timer = window.setTimeout(
      () => finish('The PC connection is still recovering. Try again.'),
      30000,
    );
    const check = () => {
      const state = client.getState();
      if (state.phase === 'connected' && client.isActive()) finish();
      else if (state.phase === 'failed' || state.phase === 'idle')
        finish(state.error || 'PC connection closed.');
    };
    unsubscribe = client.subscribe(check);
    check();
  });
}

export async function connectedComputer(
  origin: string,
  host: HubHostInfo,
): Promise<P2PSessionController> {
  const entry = preparedComputer(origin, host);
  if (entry.client.hasFreshConnection()) return entry.client;
  if (!entry.connecting) {
    const work = (async () => {
      if (entry.client.getState().phase === 'connected') await entry.client.checkConnection();
      if (entry.client.getState().phase === 'connected' && entry.client.isActive()) return;
      if (entry.client.getState().phase === 'reconnecting') await awaitRecovery(entry.client);
      else await entry.client.connect(origin, host);
    })();
    entry.connecting = work.finally(() => {
      entry.connecting = undefined;
    });
  }
  await entry.connecting;
  return entry.client;
}

export function releaseComputer(origin: string, id: string): void {
  const key = keyOf(origin, id);
  const entry = connections.get(key);
  if (!entry) return;
  if (p2pSession.usesConnection(entry.client)) p2pSession.disconnect();
  entry.client.disconnect();
  connections.delete(key);
}

// Configured before Hub components mount, including restoration of the last PC.
p2pSession.setConnectionProvider(connectedComputer);
