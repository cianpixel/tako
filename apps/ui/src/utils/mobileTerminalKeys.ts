import { useCallback, useEffect, useState } from 'react';
import { pushSyncedPref } from './syncedPrefs';

export type ModifierName = 'shift' | 'ctrl' | 'alt';
export type ModifierState = 'off' | 'once' | 'locked';

export interface ActiveModifiers {
  shift: ModifierState;
  ctrl: ModifierState;
  alt: ModifierState;
}

export interface BuiltinTerminalKey {
  id: string;
  label: string;
  bytes: string;
  repeatable?: boolean;
  resetInput?: boolean;
  /** Base key identifier used when applying sticky modifiers on top of a built-in key. */
  baseKey?: string;
}

export interface CustomTerminalKey {
  id: string;
  kind: 'combo' | 'macro';
  label: string;
  bytes: string;
  hidden?: boolean;
  command?: string;
  pressEnter?: boolean;
}

export interface MobileTerminalKeyConfig {
  builtinOrder: string[];
  hiddenBuiltins: string[];
  customKeys: CustomTerminalKey[];
  smartRailEnabled: boolean;
}

export const AGENT_SMART_KEY_STEP_MS = 120;

export type SmartRailAgent = 'codex' | 'antigravity' | 'claude' | 'opencode';

export type SmartRailKeyName =
  | 'stop'
  | 'sendNow'
  | 'background'
  | 'mode'
  | 'yes'
  | 'always'
  | 'no'
  | 'history'
  | 'rewind'
  | 'queue'
  | 'edit'
  | 'confirm'
  | 'reject';

export interface AgentSmartKey {
  id: string;
  name: SmartRailKeyName | null;
  combo: string;
  writes: readonly string[];
  primary?: true;
}

export interface AgentSmartKeySet {
  agent: SmartRailAgent;
  state: 'working' | 'permission' | 'idle';
  keys: readonly AgentSmartKey[];
}

const smartWord = (
  name: SmartRailKeyName,
  combo: string,
  writes: readonly string[],
  primary?: true,
): AgentSmartKey => ({ id: name, name, combo, writes, ...(primary ? { primary } : {}) });

const smartPlain = (id: string, combo: string, write: string): AgentSmartKey => ({
  id,
  name: null,
  combo,
  writes: [write],
});

const SMART_RAIL_KEYS: Record<
  SmartRailAgent,
  Partial<Record<'working' | 'permission' | 'idle', readonly AgentSmartKey[]>>
> = {
  codex: {
    working: [
      smartWord('stop', 'Esc', ['\x1b']),
      smartWord('queue', 'Tab', ['\t']),
      smartWord('edit', '⇧←', ['\x1b[1;2D']),
    ],
    permission: [
      smartWord('yes', 'y', ['y'], true),
      smartWord('no', 'n', ['n']),
    ],
  },
  antigravity: {
    working: [
      smartWord('stop', 'Esc', ['\x1b']),
      smartWord('mode', '⇧Tab', ['\x1b[Z']),
    ],
    permission: [
      smartWord('yes', 'y', ['y'], true),
      smartWord('no', 'n', ['n']),
    ],
  },
  claude: {
    working: [
      smartWord('stop', 'Esc', ['\x1b']),
      smartWord('sendNow', '⌃X ⌃S', ['\x18\x13']),
      smartWord('background', '⌃B', ['\x02']),
      smartWord('mode', '⇧Tab', ['\x1b[Z']),
    ],
    permission: [
      smartWord('yes', '1', ['1'], true),
      smartWord('always', '2', ['2']),
      smartWord('no', 'Esc', ['\x1b']),
    ],
    idle: [
      smartWord('mode', '⇧Tab', ['\x1b[Z']),
      smartWord('history', '↑', ['\x1b[A']),
      smartWord('rewind', 'Esc Esc', ['\x1b', '\x1b']),
    ],
  },
  opencode: {
    working: [smartWord('stop', 'Esc Esc', ['\x1b', '\x1b'])],
    permission: [
      smartPlain('left', '←', '\x1b[D'),
      smartPlain('right', '→', '\x1b[C'),
      smartWord('confirm', 'Enter', ['\r'], true),
      smartWord('reject', 'Esc', ['\x1b']),
    ],
  },
};

function isShellProcessTitle(title?: string): boolean {
  const t = (title ?? '').trim().toLowerCase();
  if (!t) return false;
  return /^(powershell|pwsh|cmd|cmd\.exe|bash|zsh|sh|fish|wsl)(\b|\.exe|$)/i.test(t);
}

function matchAgentToken(text: string): SmartRailAgent | null {
  const s = text.toLowerCase();
  if (!s.trim()) return null;
  if (/\bcodex\b/.test(s)) return 'codex';
  if (/\b(agy|antigravity)\b/.test(s)) return 'antigravity';
  if (/\bclaude\b/.test(s)) return 'claude';
  if (/\bopencode\b/.test(s)) return 'opencode';
  return null;
}

export function detectSmartRailAgent(
  command?: string,
  title?: string,
  activityState?: string,
): SmartRailAgent | null {
  // If agent reported done and the tab title returned to a plain shell, it is no longer running an agent.
  if (activityState === 'done' && isShellProcessTitle(title)) {
    return null;
  }
  const fromCmd = matchAgentToken(command ?? '');
  if (fromCmd) return fromCmd;
  // Fallback to title only when the terminal is actively reporting an agent state (avoids false positives on renamed shells).
  if (activityState === 'working' || activityState === 'permission') {
    return matchAgentToken(title ?? '');
  }
  return null;
}

export function resolveAgentSmartKeys(
  command?: string,
  title?: string,
  activityState?: string,
): AgentSmartKeySet | null {
  if (!activityState || activityState === 'exited') return null;
  const agent = detectSmartRailAgent(command, title, activityState);
  if (!agent) return null;
  const phase: 'working' | 'permission' | 'idle' =
    activityState === 'working'
      ? 'working'
      : activityState === 'permission'
        ? 'permission'
        : 'idle';
  const keys = SMART_RAIL_KEYS[agent][phase];
  if (!keys || keys.length === 0) return null;
  return { agent, state: phase, keys };
}

/** Whether two sets draw the same keys, so a fresh status object doesn't redraw or scroll-reset the row. */
export function sameSmartKeySet(
  a: AgentSmartKeySet | null,
  b: AgentSmartKeySet | null,
): boolean {
  return (
    a === b ||
    (a !== null &&
      b !== null &&
      a.agent === b.agent &&
      a.state === b.state &&
      a.keys.length === b.keys.length &&
      a.keys.every((key, index) => key.id === b.keys[index]?.id))
  );
}

export const BUILTIN_TERMINAL_KEYS: readonly BuiltinTerminalKey[] = [
  { id: 'esc', label: 'Esc', bytes: '\x1b', resetInput: true, baseKey: 'Escape' },
  { id: 'tab', label: 'Tab', bytes: '\t', baseKey: 'Tab' },
  { id: 'enter', label: 'Enter', bytes: '\r', resetInput: true, baseKey: 'Enter' },
  { id: 'shift-tab', label: 'Shift+Tab', bytes: '\x1b[Z' },
  { id: 'space', label: 'Space', bytes: ' ', baseKey: 'Space' },
  { id: 'backspace', label: '⌫', bytes: '\x7f', repeatable: true, baseKey: 'Backspace' },
  { id: 'delete', label: 'Del', bytes: '\x1b[3~', repeatable: true, baseKey: 'Delete' },
  { id: 'up', label: '↑', bytes: '\x1b[A', repeatable: true, baseKey: 'ArrowUp' },
  { id: 'down', label: '↓', bytes: '\x1b[B', repeatable: true, baseKey: 'ArrowDown' },
  { id: 'left', label: '←', bytes: '\x1b[D', repeatable: true, baseKey: 'ArrowLeft' },
  { id: 'right', label: '→', bytes: '\x1b[C', repeatable: true, baseKey: 'ArrowRight' },
  { id: 'ctrl-c', label: 'Ctrl+C', bytes: '\x03', resetInput: true },
  { id: 'ctrl-d', label: 'Ctrl+D', bytes: '\x04', resetInput: true },
  { id: 'ctrl-l', label: 'Ctrl+L', bytes: '\x0c' },
  { id: 'ctrl-z', label: 'Ctrl+Z', bytes: '\x1a', resetInput: true },
  { id: 'ctrl-r', label: 'Ctrl+R', bytes: '\x12', resetInput: true },
  { id: 'ctrl-a', label: 'Ctrl+A', bytes: '\x01' },
  { id: 'ctrl-e', label: 'Ctrl+E', bytes: '\x05' },
  { id: 'ctrl-w', label: 'Ctrl+W', bytes: '\x17' },
  { id: 'ctrl-u', label: 'Ctrl+U', bytes: '\x15', resetInput: true },
] as const;

export const BUILTIN_KEY_MAP = new Map<string, BuiltinTerminalKey>(
  BUILTIN_TERMINAL_KEYS.map((k) => [k.id, k]),
);

export const DEFAULT_BUILTIN_ORDER: readonly string[] = BUILTIN_TERMINAL_KEYS.map((k) => k.id);

export interface ComboSpecialKey {
  id: string;
  label: string;
  displayLabel: string;
}

export const COMBO_PICKER_GROUPS: readonly {
  id: 'editing' | 'navigation' | 'function';
  titleKey: string;
  defaultTitle: string;
  cols: 4 | 6;
  keys: readonly ComboSpecialKey[];
}[] = [
  {
    id: 'editing',
    titleKey: 'mobileKeys.groupEditing',
    defaultTitle: 'Editing',
    cols: 4,
    keys: [
      { id: 'Escape', label: 'Esc', displayLabel: 'Esc' },
      { id: 'Tab', label: 'Tab', displayLabel: 'Tab' },
      { id: 'Enter', label: 'Enter', displayLabel: 'Enter' },
      { id: 'Backspace', label: '⌫', displayLabel: '⌫' },
      { id: 'Delete', label: 'Del', displayLabel: 'Del' },
      { id: 'Insert', label: 'Ins', displayLabel: 'Ins' },
      { id: 'Space', label: 'Space', displayLabel: 'Space' },
    ],
  },
  {
    id: 'navigation',
    titleKey: 'mobileKeys.groupNavigation',
    defaultTitle: 'Navigation',
    cols: 4,
    keys: [
      { id: 'ArrowUp', label: '↑', displayLabel: '↑' },
      { id: 'ArrowDown', label: '↓', displayLabel: '↓' },
      { id: 'ArrowLeft', label: '←', displayLabel: '←' },
      { id: 'ArrowRight', label: '→', displayLabel: '→' },
      { id: 'Home', label: 'Home', displayLabel: 'Home' },
      { id: 'End', label: 'End', displayLabel: 'End' },
      { id: 'PageUp', label: 'PgUp', displayLabel: 'PgUp' },
      { id: 'PageDown', label: 'PgDn', displayLabel: 'PgDn' },
    ],
  },
  {
    id: 'function',
    titleKey: 'mobileKeys.groupFunction',
    defaultTitle: 'Function',
    cols: 6,
    keys: [
      { id: 'F1', label: 'F1', displayLabel: 'F1' },
      { id: 'F2', label: 'F2', displayLabel: 'F2' },
      { id: 'F3', label: 'F3', displayLabel: 'F3' },
      { id: 'F4', label: 'F4', displayLabel: 'F4' },
      { id: 'F5', label: 'F5', displayLabel: 'F5' },
      { id: 'F6', label: 'F6', displayLabel: 'F6' },
      { id: 'F7', label: 'F7', displayLabel: 'F7' },
      { id: 'F8', label: 'F8', displayLabel: 'F8' },
      { id: 'F9', label: 'F9', displayLabel: 'F9' },
      { id: 'F10', label: 'F10', displayLabel: 'F10' },
      { id: 'F11', label: 'F11', displayLabel: 'F11' },
      { id: 'F12', label: 'F12', displayLabel: 'F12' },
    ],
  },
];

function xtermModParam(mods: { shift?: boolean; alt?: boolean; ctrl?: boolean }): number {
  let code = 1;
  if (mods.shift) code += 1;
  if (mods.alt) code += 2;
  if (mods.ctrl) code += 4;
  return code;
}

const CSI_ARROW_MAP: Record<string, string> = {
  ArrowUp: 'A',
  ArrowDown: 'B',
  ArrowRight: 'C',
  ArrowLeft: 'D',
  Home: 'H',
  End: 'F',
};

const CSI_TILDE_MAP: Record<string, number> = {
  Insert: 2,
  Delete: 3,
  PageUp: 5,
  PageDown: 6,
  F5: 15,
  F6: 17,
  F7: 18,
  F8: 19,
  F9: 20,
  F10: 21,
  F11: 23,
  F12: 24,
};

const SS3_FKEY_MAP: Record<string, string> = {
  F1: 'P',
  F2: 'Q',
  F3: 'R',
  F4: 'S',
};

/**
 * Encodes a special key or single printable character with optional Ctrl / Alt / Shift modifiers
 * into standard xterm/VT ANSI escape bytes.
 */
export function encodeKeyCombo(
  key: string,
  mods: { ctrl?: boolean; alt?: boolean; shift?: boolean },
): string {
  const ctrl = Boolean(mods.ctrl);
  const alt = Boolean(mods.alt);
  const shift = Boolean(mods.shift);
  const modParam = xtermModParam({ shift, alt, ctrl });

  if (key === 'Escape') {
    return alt ? '\x1b\x1b' : '\x1b';
  }
  if (key === 'Tab') {
    if (shift && !ctrl && !alt) return '\x1b[Z';
    if (alt && shift) return '\x1b\x1b[Z';
    return alt ? '\x1b\t' : '\t';
  }
  if (key === 'Enter') {
    return alt ? '\x1b\r' : '\r';
  }
  if (key === 'Backspace') {
    if (ctrl) return alt ? '\x1b\x08' : '\x08';
    return alt ? '\x1b\x7f' : '\x7f';
  }
  if (key === 'Space') {
    if (ctrl) return alt ? '\x1b\x00' : '\x00';
    return alt ? '\x1b ' : ' ';
  }

  if (key in CSI_ARROW_MAP) {
    const suffix = CSI_ARROW_MAP[key];
    return modParam > 1 ? `\x1b[1;${modParam}${suffix}` : `\x1b[${suffix}`;
  }

  if (key in SS3_FKEY_MAP) {
    const suffix = SS3_FKEY_MAP[key];
    return modParam > 1 ? `\x1b[1;${modParam}${suffix}` : `\x1bO${suffix}`;
  }

  if (key in CSI_TILDE_MAP) {
    const num = CSI_TILDE_MAP[key];
    return modParam > 1 ? `\x1b[${num};${modParam}~` : `\x1b[${num}~`;
  }

  // Printable single character
  const ch = key.length > 0 ? key[0] : '';
  if (!ch) return '';

  let seq = ch;
  if (ctrl) {
    const upper = ch.toUpperCase();
    const code = upper.charCodeAt(0);
    if (code >= 64 && code <= 95) {
      seq = String.fromCharCode(code - 64);
    } else if (ch === '?') {
      seq = '\x7f';
    } else if (ch === ' ') {
      seq = '\x00';
    }
  } else if (shift) {
    seq = ch.toUpperCase();
  }

  if (alt) {
    return `\x1b${seq}`;
  }
  return seq;
}

export function formatComboLabel(
  keyDisplay: string,
  mods: { ctrl?: boolean; alt?: boolean; shift?: boolean },
): string {
  const parts: string[] = [];
  if (mods.ctrl) parts.push('Ctrl');
  if (mods.alt) parts.push('Alt');
  if (mods.shift) parts.push('Shift');
  parts.push(keyDisplay.length === 1 ? keyDisplay.toUpperCase() : keyDisplay);
  return parts.join('+');
}

const STORAGE_KEY = 'tako_mobile_terminal_keys_v1';
const EVENT_NAME = 'tako:mobile-terminal-keys-updated';

export function getDefaultMobileKeyConfig(): MobileTerminalKeyConfig {
  return {
    builtinOrder: [...DEFAULT_BUILTIN_ORDER],
    hiddenBuiltins: [],
    customKeys: [],
    smartRailEnabled: false,
  };
}

export function normalizeMobileKeyConfig(raw: unknown): MobileTerminalKeyConfig {
  const def = getDefaultMobileKeyConfig();
  if (!raw || typeof raw !== 'object') return def;
  const obj = raw as Partial<MobileTerminalKeyConfig>;

  const validBuiltinSet = new Set(DEFAULT_BUILTIN_ORDER);
  const seen = new Set<string>();
  const builtinOrder: string[] = [];
  if (Array.isArray(obj.builtinOrder)) {
    for (const id of obj.builtinOrder) {
      if (typeof id === 'string' && validBuiltinSet.has(id) && !seen.has(id)) {
        seen.add(id);
        builtinOrder.push(id);
      }
    }
  }
  for (const id of DEFAULT_BUILTIN_ORDER) {
    if (!seen.has(id)) {
      builtinOrder.push(id);
    }
  }

  const hiddenBuiltins: string[] = [];
  if (Array.isArray(obj.hiddenBuiltins)) {
    const hiddenSeen = new Set<string>();
    for (const id of obj.hiddenBuiltins) {
      if (typeof id === 'string' && validBuiltinSet.has(id) && !hiddenSeen.has(id)) {
        hiddenSeen.add(id);
        hiddenBuiltins.push(id);
      }
    }
  }

  const MAX_CUSTOM_KEYS = 50;
  const MAX_CUSTOM_LABEL_LEN = 24;
  const MAX_CUSTOM_BYTES_LEN = 1024;
  const customKeys: CustomTerminalKey[] = [];
  if (Array.isArray(obj.customKeys)) {
    const customSeen = new Set<string>();
    for (const item of obj.customKeys) {
      if (customKeys.length >= MAX_CUSTOM_KEYS) break;
      if (!item || typeof item !== 'object') continue;
      const c = item as Partial<CustomTerminalKey>;
      if (typeof c.id !== 'string' || !c.id || c.id.length > 64 || customSeen.has(c.id)) continue;
      if (typeof c.label !== 'string' || !c.label.trim()) continue;
      if (typeof c.bytes !== 'string' || c.bytes.length === 0) continue;
      customSeen.add(c.id);
      customKeys.push({
        id: c.id,
        kind: c.kind === 'macro' ? 'macro' : 'combo',
        label: c.label.trim().slice(0, MAX_CUSTOM_LABEL_LEN),
        bytes: c.bytes.slice(0, MAX_CUSTOM_BYTES_LEN),
        hidden: Boolean(c.hidden),
        command: typeof c.command === 'string' ? c.command.slice(0, MAX_CUSTOM_BYTES_LEN) : undefined,
        pressEnter: typeof c.pressEnter === 'boolean' ? c.pressEnter : undefined,
      });
    }
  }

  const smartRailEnabled = obj.smartRailEnabled === true;

  return { builtinOrder, hiddenBuiltins, customKeys, smartRailEnabled };
}

export function loadMobileKeyConfig(): MobileTerminalKeyConfig {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return getDefaultMobileKeyConfig();
    return normalizeMobileKeyConfig(JSON.parse(raw));
  } catch {
    return getDefaultMobileKeyConfig();
  }
}

export function saveMobileKeyConfig(next: MobileTerminalKeyConfig): MobileTerminalKeyConfig {
  const normalized = normalizeMobileKeyConfig(next);
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(normalized));
  } catch {
    // ignore storage quota errors
  }
  window.dispatchEvent(new CustomEvent(EVENT_NAME, { detail: normalized }));
  pushSyncedPref('mobile_terminal_keys', normalized);
  return normalized;
}

export function generateCustomKeyId(): string {
  return `ck_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

export function useMobileTerminalKeyConfig() {
  const [config, setConfig] = useState<MobileTerminalKeyConfig>(() => loadMobileKeyConfig());

  useEffect(() => {
    const onUpdated = (ev: Event) => {
      const detail = (ev as CustomEvent<unknown>).detail;
      setConfig(detail ? normalizeMobileKeyConfig(detail) : loadMobileKeyConfig());
    };
    const onStorage = (ev: StorageEvent) => {
      if (ev.key === STORAGE_KEY) {
        setConfig(loadMobileKeyConfig());
      }
    };
    window.addEventListener(EVENT_NAME, onUpdated);
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener(EVENT_NAME, onUpdated);
      window.removeEventListener('storage', onStorage);
    };
  }, []);

  const updateConfig = useCallback(
    (updater: (prev: MobileTerminalKeyConfig) => MobileTerminalKeyConfig) => {
      setConfig((prev) => {
        const next = updater(prev);
        return saveMobileKeyConfig(next);
      });
    },
    [],
  );

  const addCustomKey = useCallback(
    (item: Omit<CustomTerminalKey, 'id'>) => {
      updateConfig((prev) => ({
        ...prev,
        customKeys: [...prev.customKeys, { ...item, id: generateCustomKeyId() }],
      }));
    },
    [updateConfig],
  );

  const removeCustomKey = useCallback(
    (id: string) => {
      updateConfig((prev) => ({
        ...prev,
        customKeys: prev.customKeys.filter((k) => k.id !== id),
      }));
    },
    [updateConfig],
  );

  const toggleBuiltinHidden = useCallback(
    (id: string) => {
      updateConfig((prev) => {
        const exists = prev.hiddenBuiltins.includes(id);
        return {
          ...prev,
          hiddenBuiltins: exists
            ? prev.hiddenBuiltins.filter((x) => x !== id)
            : [...prev.hiddenBuiltins, id],
        };
      });
    },
    [updateConfig],
  );

  const reorderBuiltins = useCallback(
    (fromIndex: number, toIndex: number) => {
      if (fromIndex === toIndex) return;
      updateConfig((prev) => {
        const list = [...prev.builtinOrder];
        if (fromIndex < 0 || fromIndex >= list.length || toIndex < 0 || toIndex >= list.length) {
          return prev;
        }
        const [moved] = list.splice(fromIndex, 1);
        list.splice(toIndex, 0, moved);
        return { ...prev, builtinOrder: list };
      });
    },
    [updateConfig],
  );

  const toggleCustomHidden = useCallback(
    (id: string) => {
      updateConfig((prev) => ({
        ...prev,
        customKeys: prev.customKeys.map((k) => (k.id === id ? { ...k, hidden: !k.hidden } : k)),
      }));
    },
    [updateConfig],
  );

  const reorderCustomKeys = useCallback(
    (fromIndex: number, toIndex: number) => {
      if (fromIndex === toIndex) return;
      updateConfig((prev) => {
        const list = [...prev.customKeys];
        if (fromIndex < 0 || fromIndex >= list.length || toIndex < 0 || toIndex >= list.length) {
          return prev;
        }
        const [moved] = list.splice(fromIndex, 1);
        list.splice(toIndex, 0, moved);
        return { ...prev, customKeys: list };
      });
    },
    [updateConfig],
  );

  const resetDefaults = useCallback(() => {
    updateConfig((prev) => ({
      ...prev,
      builtinOrder: [...DEFAULT_BUILTIN_ORDER],
      hiddenBuiltins: [],
    }));
  }, [updateConfig]);

  const setSmartRailEnabled = useCallback(
    (enabled: boolean) => {
      updateConfig((prev) => ({
        ...prev,
        smartRailEnabled: enabled,
      }));
    },
    [updateConfig],
  );

  return {
    config,
    addCustomKey,
    removeCustomKey,
    toggleBuiltinHidden,
    reorderBuiltins,
    toggleCustomHidden,
    reorderCustomKeys,
    resetDefaults,
    setSmartRailEnabled,
  };
}
