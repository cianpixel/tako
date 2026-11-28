import { api } from '../api/client';

export type SyncedPrefKey =
  | 'app_settings'
  | 'worktree_meta'
  | 'project_meta'
  | 'project_order'
  | 'quick_commands'
  | 'launcher_prefs'
  | 'worktree_setup_scripts'
  | 'tab_meta'
  | 'plus_menu_actions'
  | 'usage_display_mode'
  | 'skip_clean_wt_delete_confirm'
  | 'mobile_terminal_keys';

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
  { serverKey: 'launcher_prefs', storageKey: 'tako_agent_launcher_prefs_v1', eventName: 'tako:launcher-prefs-updated' },
  { serverKey: 'worktree_setup_scripts', storageKey: 'tako_project_setup_scripts_v1', eventName: 'tako:setup-scripts-updated' },
  { serverKey: 'tab_meta', storageKey: 'tako_tab_meta_v1', eventName: 'tako:tab-meta-updated' },
  { serverKey: 'plus_menu_actions', storageKey: 'tako_plus_menu_actions_v1', eventName: 'tako:plus-menu-actions-updated' },
  { serverKey: 'usage_display_mode', storageKey: 'tako_usage_display_mode_v1', eventName: 'tako:usage-mode-updated' },
  { serverKey: 'skip_clean_wt_delete_confirm', storageKey: 'tako_skip_clean_wt_delete_confirm_v1', eventName: 'tako:skip-clean-delete-updated' },
  { serverKey: 'mobile_terminal_keys', storageKey: 'tako_mobile_terminal_keys_v1', eventName: 'tako:mobile-terminal-keys-updated' },
] as const;

const pendingTimers = new Map<SyncedPrefKey, number>();
const pendingValues = new Map<SyncedPrefKey, unknown>();
let hydratedOnce = false;
let hydratedSuccessfully = false;
let flushListenerRegistered = false;

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

export function isSyncedPrefsHydrated(): boolean {
  return hydratedSuccessfully;
}

function ensureFlushOnUnload(): void {
  if (flushListenerRegistered || typeof window === 'undefined') return;
  flushListenerRegistered = true;
  const flush = () => {
    for (const [key, timer] of pendingTimers.entries()) {
      window.clearTimeout(timer);
      pendingTimers.delete(key);
      const val = pendingValues.get(key);
      pendingValues.delete(key);
      if (val !== undefined) {
        void api.putSetting(key, val).catch(() => {});
      }
    }
  };
  window.addEventListener('pagehide', flush);
  window.addEventListener('beforeunload', flush);
}

function schedulePush(key: SyncedPrefKey, value: unknown): void {
  ensureFlushOnUnload();
  pendingValues.set(key, value);
  const existing = pendingTimers.get(key);
  if (existing !== undefined) {
    window.clearTimeout(existing);
  }
  const timer = window.setTimeout(() => {
    pendingTimers.delete(key);
    const payload = pendingValues.get(key);
    pendingValues.delete(key);
    void api.putSetting(key, payload).catch(() => {
      // Ignore transient network/daemon restart errors; local cache still holds the latest state.
    });
  }, 150);
  pendingTimers.set(key, timer);
}

function writeSpecLocalCache(key: SyncedPrefKey, value: unknown, dispatchEvent = true): void {
  const spec = SYNCED_PREF_SPECS.find((s) => s.serverKey === key);
  if (!spec) return;
  const serialized = typeof value === 'string' ? value : JSON.stringify(value);
  const current = localStorage.getItem(spec.storageKey);
  if (current === serialized) return;
  try {
    localStorage.setItem(spec.storageKey, serialized);
  } catch {
    // ignore quota errors
  }
  if (dispatchEvent) {
    window.dispatchEvent(new CustomEvent(spec.eventName, { detail: value }));
  }
}

function applyServerItemsToCache(
  serverItems: Record<string, unknown>,
  skipKey?: SyncedPrefKey,
): void {
  for (const spec of SYNCED_PREF_SPECS) {
    if (skipKey && spec.serverKey === skipKey) continue;
    // Never clobber a key that has an unsaved local edit waiting in the debounce queue
    if (pendingTimers.has(spec.serverKey)) {
      continue;
    }
    if (!Object.prototype.hasOwnProperty.call(serverItems, spec.serverKey)) {
      continue;
    }
    const serverVal = serverItems[spec.serverKey];
    if (serverVal === undefined || serverVal === null) continue;
    writeSpecLocalCache(spec.serverKey, serverVal, true);
  }
}

/**
 * Safe partial update for object-valued settings (e.g. app_settings):
 * If the client has not finished hydrating from SQLite yet, fetches the authoritative
 * server object first, hydrates all other keys, and merges only the changed fields so a
 * fresh browser/mobile client can NEVER clobber Desktop settings with defaults.
 */
export function patchSyncedPref(
  key: SyncedPrefKey,
  partial: Record<string, unknown>,
  fullLocalFallback: Record<string, unknown>,
): void {
  if (hydratedSuccessfully) {
    schedulePush(key, fullLocalFallback);
    return;
  }
  void api
    .listSettings()
    .then(({ items }) => {
      hydratedSuccessfully = true;
      const serverItems = items ?? {};
      applyServerItemsToCache(serverItems, key);
      const serverObj = isPlainObject(serverItems[key]) ? serverItems[key] : {};
      const safeMerged = { ...fullLocalFallback, ...serverObj, ...partial };
      writeSpecLocalCache(key, safeMerged, true);
      schedulePush(key, safeMerged);
    })
    .catch(() => {
      // Do not overwrite SQLite blindly if we couldn't reach the daemon to hydrate first.
    });
}

/**
 * Persists a preference value to the Go daemon's SQLite settings table (debounced per key).
 * If the client has not yet hydrated from SQLite, fetches server state first and merges
 * plain-object maps so a fresh device never wipes existing entries stored in SQLite.
 */
export function pushSyncedPref(key: SyncedPrefKey, value: unknown): void {
  if (hydratedSuccessfully) {
    schedulePush(key, value);
    return;
  }
  void api
    .listSettings()
    .then(({ items }) => {
      hydratedSuccessfully = true;
      const serverItems = items ?? {};
      applyServerItemsToCache(serverItems, key);
      const serverVal = serverItems[key];
      let nextVal = value;
      if (isPlainObject(serverVal) && isPlainObject(value)) {
        nextVal = { ...serverVal, ...value };
        writeSpecLocalCache(key, nextVal, true);
      }
      schedulePush(key, nextVal);
    })
    .catch(() => {
      // Do not overwrite SQLite blindly before initial hydration succeeds.
    });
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
    hydratedSuccessfully = true;
    applyServerItemsToCache(serverItems ?? {});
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
      hydratedSuccessfully = true;
      applyServerItemsToCache(items);
    }
  } catch {
    // ignore transient errors
  }
}
