import { api } from '../api/client';

export type SyncedPrefKey =
  | 'app_settings'
  | 'worktree_meta'
  | 'project_meta'
  | 'project_order'
  | 'quick_commands';

interface SyncedPrefSpec {
  serverKey: SyncedPrefKey;
  storageKey: string;
  eventName: string;
}

export const SYNCED_PREF_SPECS: readonly SyncedPrefSpec[] = [
  { serverKey: 'app_settings', storageKey: 'tako_settings_v1', eventName: 'tako:settings-updated' },
  { serverKey: 'worktree_meta', storageKey: 'tako_worktree_ui_meta_v1', eventName: 'tako:worktree-meta-updated' },
  { serverKey: 'project_meta', storageKey: 'tako_project_ui_meta_v1', eventName: 'tako:project-meta-updated' },
  { serverKey: 'project_order', storageKey: 'tako_project_order_v1', eventName: 'tako:project-order-updated' },
  { serverKey: 'quick_commands', storageKey: 'tako_quick_commands_v1', eventName: 'tako:quick-commands-updated' },
] as const;

const pendingTimers = new Map<SyncedPrefKey, number>();
let hydratedOnce = false;

/**
 * Persists a preference value to the Go daemon's SQLite settings table (debounced per key).
 * LocalStorage remains an immediate synchronous cache so the UI never flickers.
 */
export function pushSyncedPref(key: SyncedPrefKey, value: unknown): void {
  const existing = pendingTimers.get(key);
  if (existing !== undefined) {
    window.clearTimeout(existing);
  }
  const timer = window.setTimeout(() => {
    pendingTimers.delete(key);
    void api.putSetting(key, value).catch(() => {
      // Ignore transient network/daemon restart errors; local cache still holds the latest state.
    });
  }, 150);
  pendingTimers.set(key, timer);
}

function applyServerItemsToCache(serverItems: Record<string, unknown>): void {
  for (const spec of SYNCED_PREF_SPECS) {
    if (!Object.prototype.hasOwnProperty.call(serverItems, spec.serverKey)) {
      continue;
    }
    const serverVal = serverItems[spec.serverKey];
    if (serverVal === undefined || serverVal === null) continue;
    const serialized = JSON.stringify(serverVal);
    const current = localStorage.getItem(spec.storageKey);
    if (current === serialized) continue;
    try {
      localStorage.setItem(spec.storageKey, serialized);
    } catch {
      // ignore quota errors
    }
    window.dispatchEvent(new CustomEvent(spec.eventName, { detail: serverVal }));
  }
}

/**
 * Called once after authentication succeeds:
 * Pulls all persisted preferences from SQLite and updates localStorage + live UI.
 */
export async function hydrateSyncedPrefs(): Promise<void> {
  if (hydratedOnce) return;
  hydratedOnce = true;
  try {
    const { items: serverItems } = await api.listSettings();
    applyServerItemsToCache(serverItems ?? {});

    // Disabled one-time localStorage -> SQLite auto-migration on request.
    // const toMigrate: Record<string, unknown> = {};
    // for (const spec of SYNCED_PREF_SPECS) {
    //   if (serverItems && Object.prototype.hasOwnProperty.call(serverItems, spec.serverKey)) {
    //     continue;
    //   }
    //   const raw = localStorage.getItem(spec.storageKey);
    //   if (!raw) continue;
    //   try {
    //     const parsed = JSON.parse(raw);
    //     if (parsed !== null && parsed !== undefined) {
    //       toMigrate[spec.serverKey] = parsed;
    //     }
    //   } catch {
    //     // ignore malformed localStorage values
    //   }
    // }
    //
    // if (Object.keys(toMigrate).length > 0) {
    //   const res = await api.batchSettings(toMigrate, true);
    //   if (res?.items) {
    //     applyServerItemsToCache(res.items);
    //   }
    // }
  } catch {
    // Allow retry on next mount/event if initial request failed
    hydratedOnce = false;
  }
}

/**
 * Re-pulls settings from the Go daemon when another client/tab broadcasts `settings.updated`.
 */
export async function pullSyncedPrefs(): Promise<void> {
  try {
    const { items } = await api.listSettings();
    if (items) {
      applyServerItemsToCache(items);
    }
  } catch {
    // ignore transient errors
  }
}
