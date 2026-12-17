import { api, type TerminalInfo } from '../api/client';
import { loadSettings, NotificationSettings, NotificationSoundPreset } from './settings';
import { normalizePathKey } from './workspaceNames';
import { terminalActivityKey } from './activityInbox';
import { resolveTerminalProvider } from './terminalProvider';
import { p2pSession } from '../p2p/p2pSession';

function isWorkspaceMuted(cwd?: string): boolean {
  if (!cwd || typeof localStorage === 'undefined') return false;
  try {
    const raw = localStorage.getItem('tako_worktree_ui_meta_v1');
    if (!raw) return false;
    const map = JSON.parse(raw) as Record<string, { muted?: boolean }>;
    const key = normalizePathKey(cwd);
    return Boolean(key && map[key]?.muted);
  } catch {
    return false;
  }
}

export type NotificationKind = 'done' | 'needs_input' | 'failed' | 'unconfirmed' | 'info';

export interface TakoNotification {
  id: string;
  kind: NotificationKind;
  title: string;
  body: string;
  workspaceName?: string;
  cwd?: string;
  projectId?: string;
  terminalId?: string;
  provider?: 'codex' | 'antigravity';
  activityKey?: string;
  createdAt: number;
  read: boolean;
}

export interface NotificationSnapshot {
  history: TakoNotification[];
  unreadCount: number;
}

type JumpHandler = (n: TakoNotification) => void;

const MAX_HISTORY = 500;
const DEDUPE_COOLDOWN_MS = 2500;
const HISTORY_STORAGE_KEY = 'tako_notifications_history_v1';

let sharedAudioCtx: AudioContext | null = null;

function getAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const Ctor =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return null;
  if (!sharedAudioCtx || sharedAudioCtx.state === 'closed') {
    try {
      sharedAudioCtx = new Ctor();
    } catch {
      return null;
    }
  }
  return sharedAudioCtx;
}

export function playNotificationSound(preset: NotificationSoundPreset, volumePct: number, kind: NotificationKind = 'done'): void {
  if (preset === 'none' || preset === 'system' || volumePct <= 0) return;
  const ctx = getAudioContext();
  if (!ctx) return;
  try {
    if (ctx.state === 'suspended') {
      void ctx.resume().catch(() => {});
    }
    const now = ctx.currentTime;
    const peak = Math.max(0.01, Math.min(1, volumePct / 100)) * 0.16;

    const playTone = (freq: number, startOffset: number, duration: number, type: OscillatorType = 'sine', gainScale = 1) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, now + startOffset);
      gain.gain.setValueAtTime(0.0001, now + startOffset);
      gain.gain.exponentialRampToValueAtTime(peak * gainScale, now + startOffset + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + startOffset + duration);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + startOffset);
      osc.stop(now + startOffset + duration + 0.02);
    };

    const playSweep = (
      fromFreq: number,
      toFreq: number,
      startOffset: number,
      duration: number,
      type: OscillatorType = 'sine',
      gainScale = 1,
    ) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(fromFreq, now + startOffset);
      osc.frequency.exponentialRampToValueAtTime(toFreq, now + startOffset + duration);
      gain.gain.setValueAtTime(0.0001, now + startOffset);
      gain.gain.exponentialRampToValueAtTime(peak * gainScale, now + startOffset + 0.008);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + startOffset + duration);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + startOffset);
      osc.stop(now + startOffset + duration + 0.02);
    };

    switch (preset) {
      case 'bong':
        playTone(220, 0, 0.42, 'sine', 1.0);
        playTone(440, 0, 0.28, 'triangle', 0.45);
        return;
      case 'thump':
        playSweep(165, 58, 0, 0.16, 'sine', 1.1);
        return;
      case 'blip':
        playSweep(620, 980, 0, 0.09, 'sine', 0.85);
        return;
      case 'sonar':
        playTone(1046.5, 0, 0.38, 'sine', 0.9);
        playTone(1046.5, 0.18, 0.26, 'sine', 0.35);
        return;
      case 'blop':
        playSweep(320, 560, 0, 0.13, 'sine', 0.95);
        return;
      case 'ding':
        playTone(kind === 'failed' ? 523.25 : 1174.66, 0, 0.34, 'sine', 0.9);
        playTone(kind === 'failed' ? 783.99 : 2349.32, 0, 0.18, 'sine', 0.3);
        return;
      case 'clack':
        playSweep(1400, 320, 0, 0.045, 'triangle', 1.0);
        playSweep(900, 240, 0.035, 0.04, 'square', 0.35);
        return;
      case 'beep':
        playTone(kind === 'failed' ? 440 : 880, 0, 0.14, 'square', 0.55);
        return;
      case 'two-tone':
      default:
        if (kind === 'failed') {
          playTone(440, 0, 0.16, 'triangle', 0.9);
          playTone(349.23, 0.11, 0.24, 'triangle', 0.85);
        } else if (kind === 'needs_input') {
          playTone(587.33, 0, 0.14, 'sine', 0.95);
          playTone(783.99, 0.1, 0.22, 'sine', 0.95);
        } else {
          playTone(659.25, 0, 0.14, 'sine', 0.9);
          playTone(880, 0.09, 0.24, 'sine', 0.85);
        }
        return;
    }
  } catch {
    // Ignore autoplay/audio device errors
  }
}

function getDesktopNotifyBridge():
  | ((title: string, body: string, silent: boolean, notificationId?: string) => Promise<void> | void)
  | null {
  if (typeof window === 'undefined') return null;
  const fn = window.takoDesktop?.ShowNotification;
  return typeof fn === 'function' ? fn : null;
}

export function getDesktopNotificationPermission(): NotificationPermission | 'unsupported' {
  if (getDesktopNotifyBridge()) return 'granted';
  if (typeof window === 'undefined' || typeof Notification === 'undefined') {
    return 'unsupported';
  }
  return Notification.permission;
}

export async function requestDesktopNotificationPermission(): Promise<NotificationPermission | 'unsupported'> {
  if (getDesktopNotifyBridge()) return 'granted';
  if (typeof window === 'undefined' || typeof Notification === 'undefined') {
    return 'unsupported';
  }
  if (Notification.permission === 'granted') return 'granted';
  try {
    return await Notification.requestPermission();
  } catch {
    return Notification.permission;
  }
}

function historyScope(): string { return p2pSession.getState().host?.id || 'local'; }
function historyKey(scope: string): string { return scope === 'local' ? HISTORY_STORAGE_KEY : `${HISTORY_STORAGE_KEY}:host:${encodeURIComponent(scope)}`; }

function loadInitialHistory(scope = historyScope()): TakoNotification[] {
  try {
    const key = historyKey(scope);
    const raw = localStorage.getItem(key) ?? sessionStorage.getItem(key);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.slice(0, MAX_HISTORY);
  } catch {
    return [];
  }
}

function persistHistory(items: TakoNotification[], scope: string): void {
  try {
    const serialized = JSON.stringify(items.slice(0, MAX_HISTORY));
    localStorage.setItem(historyKey(scope), serialized);
    sessionStorage.setItem(historyKey(scope), serialized);
  } catch {
    // ignore storage quota errors
  }
}

class NotificationStore {
  private currentScope = historyScope();
  private history: TakoNotification[] = loadInitialHistory(this.currentScope);
  private listeners = new Set<() => void>();
  private dedupeMap = new Map<string, number>();
  private jumpHandler: JumpHandler | null = null;
  private snapshot: NotificationSnapshot;

  constructor() {
    this.snapshot = this.buildSnapshot();
    if (typeof window !== 'undefined') {
      window.addEventListener('storage', (event) => {
        if (event.key !== historyKey(this.currentScope)) return;
        this.history = loadInitialHistory(this.currentScope);
        this.snapshot = this.buildSnapshot();
        for (const listener of this.listeners) listener();
      });
      window.addEventListener('tako:native-notification-click', (ev) => {
        const id = (ev as CustomEvent<{ id?: string }>).detail?.id;
        if (id) {
          this.jumpToById(id);
        }
      });
    }
  }

  private buildSnapshot(): NotificationSnapshot {
    let unreadCount = 0;
    for (const item of this.history) {
      if (!item.read) unreadCount++;
    }
    return {
      history: this.history,
      unreadCount,
    };
  }

  private emit(): void {
    this.snapshot = this.buildSnapshot();
    persistHistory(this.history, this.currentScope);
    for (const fn of this.listeners) {
      fn();
    }
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getSnapshot = (): NotificationSnapshot => {
    return this.snapshot;
  };

  switchScope(): void {
    const next = historyScope();
    if (next === this.currentScope) return;
    this.currentScope = next;
    this.history = loadInitialHistory(next);
    this.snapshot = this.buildSnapshot();
    for (const listener of this.listeners) listener();
  }

  setJumpHandler(handler: JumpHandler | null): void {
    this.jumpHandler = handler;
  }

  jumpTo(n: TakoNotification): void {
    this.markRead(n.id);
    this.jumpHandler?.(n);
  }

  jumpToById(
    id: string,
    fallbackTarget?: { terminalId?: string; projectId?: string; cwd?: string },
  ): void {
    const cleanId = id.replace(/\/+$/, '').trim();
    const found = this.history.find((n) => n.id === cleanId);
    if (found) {
      this.jumpTo(found);
      return;
    }
    if (fallbackTarget?.terminalId || fallbackTarget?.cwd) {
      this.jumpHandler?.({
        id: cleanId,
        kind: 'info',
        title: '',
        body: '',
        terminalId: fallbackTarget.terminalId,
        projectId: fallbackTarget.projectId,
        cwd: fallbackTarget.cwd,
        createdAt: Date.now(),
        read: true,
      });
    }
  }

  markRead(id: string): void {
    let changed = false;
    this.history = this.history.map((n) => {
      if (n.id === id && !n.read) {
        changed = true;
        return { ...n, read: true };
      }
      return n;
    });
    if (changed) this.emit();
  }

  markAllRead(): void {
    if (this.snapshot.unreadCount === 0) return;
    this.history = this.history.map((n) => (n.read ? n : { ...n, read: true }));
    this.emit();
  }

  setRead(ids: readonly string[], read: boolean): void {
    const selected = new Set(ids);
    this.history = this.history.map((item) => selected.has(item.id) ? { ...item, read } : item);
    this.emit();
  }

  dismiss(ids: readonly string[]): void {
    const selected = new Set(ids);
    this.history = this.history.filter((item) => !selected.has(item.id));
    this.emit();
  }

  markReadForTerminal(terminalId: string | null): void {
    if (!terminalId || this.snapshot.unreadCount === 0) return;
    let changed = false;
    this.history = this.history.map((n) => {
      if (n.terminalId === terminalId && !n.read) {
        changed = true;
        return { ...n, read: true };
      }
      return n;
    });
    if (changed) this.emit();
  }

  clearHistory(): void {
    this.history = [];
    this.emit();
  }

  notify(
    input: {
      kind: NotificationKind;
      title: string;
      body: string;
      workspaceName?: string;
      cwd?: string;
      projectId?: string;
      terminalId?: string;
      provider?: 'codex' | 'antigravity';
      activityKey?: string;
      dedupeKey?: string;
      completedTurnId?: string;
      activityState?: 'permission' | 'failed';
      activityRevision?: number;
      forceDeliver?: boolean;
    },
    opts?: {
      isViewingTarget?: boolean;
      settingsOverride?: NotificationSettings;
      alertEnabled?: boolean;
    },
  ): TakoNotification | null {
    const cfg = opts?.settingsOverride ?? loadSettings().notifications;

    // Deduplicate rapid duplicate signals for the same terminal + event kind
    if (input.dedupeKey && !input.forceDeliver) {
      const now = Date.now();
      const prevTs = this.dedupeMap.get(input.dedupeKey) ?? 0;
      if (now - prevTs < DEDUPE_COOLDOWN_MS) {
        return null;
      }
      this.dedupeMap.set(input.dedupeKey, now);
      if (this.dedupeMap.size > 120) {
        // Prune stale dedupe entries to avoid unbounded growth
        for (const [k, ts] of this.dedupeMap.entries()) {
          if (now - ts > DEDUPE_COOLDOWN_MS * 4) this.dedupeMap.delete(k);
        }
      }
    }

    const isAppFocused =
      typeof document !== 'undefined' &&
      document.visibilityState === 'visible' &&
      document.hasFocus();
    const isFocusedOnTarget = Boolean(opts?.isViewingTarget) && isAppFocused;
    const suppressAlert = !input.forceDeliver && cfg.suppressWhenFocused && isFocusedOnTarget;

    const item: TakoNotification = {
      id: `ntf_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      kind: input.kind,
      title: input.title,
      body: input.body,
      workspaceName: input.workspaceName,
      cwd: input.cwd,
      projectId: input.projectId,
      terminalId: input.terminalId,
      provider: input.provider,
      activityKey: input.activityKey,
      createdAt: Date.now(),
      read: isFocusedOnTarget,
    };

    this.history = [item, ...this.history].slice(0, MAX_HISTORY);
    this.emit();

    // Notification preferences control alerts; Activity still records the agent's outcome.
    if ((!cfg.enabled || opts?.alertEnabled === false) && !input.forceDeliver) return item;

    // Play custom synthesized sound only when a non-system preset is selected
    const useCustomWebAudio = cfg.sound !== 'none' && cfg.sound !== 'system' && cfg.soundVolume > 0;
    if (!suppressAlert && useCustomWebAudio) {
      playNotificationSound(cfg.sound, cfg.soundVolume, item.kind);
    }

    // Let OS play its native sound ONLY when preset === 'system'; mute OS sound for custom/none
    const osSilent = cfg.sound !== 'system';

    // Deliver OS native notification via Go daemon's direct WinRT COM ToastNotificationManager
    // (30ms, zero PowerShell/VBS, modern Windows 11 ToastGeneric + click restores & jumps to exact tab).
    // Falls back to Wails tray bridge or Web Notification API if daemon returns unsupported (non-Windows).
    if (!suppressAlert && cfg.desktopNotifications) {
      void api
        .sendNativeNotification({
          id: item.id,
          title: item.title,
          body: item.body,
          silent: osSilent,
          completed_turn_id: input.completedTurnId,
          activity_state: input.activityState,
          activity_revision: input.activityRevision,
          terminal_id: item.terminalId,
          project_id: item.projectId,
          cwd: item.cwd,
        })
        .then((res) => {
          if (res?.status === 'ok' || res?.status === 'skipped') return;
          const desktopNotify = getDesktopNotifyBridge();
          if (desktopNotify) {
            void desktopNotify(item.title, item.body, osSilent, item.id);
          } else if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
            const osNotif = new Notification(item.title, {
              body: item.body,
              tag: item.terminalId ? `tako-term-${item.terminalId}` : item.id,
              silent: osSilent,
            });
            osNotif.onclick = () => {
              try {
                window.focus();
              } catch {
                // ignore
              }
              this.jumpTo(item);
              osNotif.close();
            };
          }
        })
        .catch(() => {
          if (input.completedTurnId) return;
          const desktopNotify = getDesktopNotifyBridge();
          if (desktopNotify) {
            try {
              void desktopNotify(item.title, item.body, osSilent, item.id);
            } catch {
              // ignore
            }
          }
        });
    }

    return item;
  }

  handleTurnCompleted(term: TerminalInfo, activeTerminalId: string | null, accounts: readonly { id: string; provider: string }[] = []): void {
    if (!term.activity_turn_id) return;
    const provider = resolveTerminalProvider(term, accounts);
    if (!provider) return;
    const agent = provider === 'antigravity' ? 'Antigravity' : 'Codex';
    const workspace = term.cwd?.split(/[\\/]/).filter(Boolean).pop() || term.title || 'Workspace';
    const reply = (term.last_preview || '').replace(/\s+/g, ' ').trim();
    this.notify({
      kind: 'done',
      title: `${workspace} - ${agent} finished`,
      body: reply.length > 180 ? `${reply.slice(0, 179)}…` : reply || `${agent} finished.`,
      workspaceName: workspace,
      cwd: term.cwd,
      projectId: term.project_id ?? undefined,
      terminalId: term.id,
      provider: agent === 'Antigravity' ? 'antigravity' : 'codex',
      activityKey: terminalActivityKey(term, 'done'),
      completedTurnId: term.activity_turn_id,
      dedupeKey: `${term.id}:done:${term.activity_turn_id}`,
    }, { isViewingTarget: activeTerminalId === term.id, alertEnabled: loadSettings().notifications.agentTaskComplete && !isWorkspaceMuted(term.cwd) });
  }

  /**
   * Evaluates a live terminal activity_state / exit transition and dispatches a notification
   * when appropriate. Only fires on real transitions (never on initial list hydration).
   */
  handleTerminalTransition(
    prev: TerminalInfo | undefined,
    next: TerminalInfo,
    activeTerminalId: string | null,
    sessionContext?: { title?: string; latestPreview?: string },
    accounts: readonly { id: string; provider: string }[] = [],
  ): void {
    if (!prev) return;
    const cfg = loadSettings().notifications;

    // Only emit agent alerts for actual AI agent terminals (skip plain PowerShell/cmd tabs)
    const provider = resolveTerminalProvider(next, accounts);
    if (!provider) return;

    const prevState = prev.activity_state ?? '';
    const nextState = next.activity_state ?? '';
    const wsName =
      next.cwd?.split(/[\\/]/).filter(Boolean).pop() || next.title || 'Workspace';
    const isAgy = provider === 'antigravity';
    const agentLabel = isAgy ? 'Antigravity' : 'Codex';
    const rawTermTitle = (next.title || '').trim();
    const isGenericTitle =
      !rawTermTitle ||
      ['codex', 'agy', 'antigravity', 'claude', 'powershell', 'pwsh', 'cmd', 'bash', 'zsh', 'terminal'].includes(
        rawTermTitle.toLowerCase(),
      );
    const tabLabel =
      (!isGenericTitle ? rawTermTitle : sessionContext?.title?.trim()) || rawTermTitle || agentLabel;
    const rawPreview = (sessionContext?.latestPreview || '').replace(/\s+/g, ' ').trim();
    const shortPreview =
      rawPreview.length > 180 ? `${rawPreview.slice(0, 179).trimEnd()}…` : rawPreview;
    const isViewingTarget = activeTerminalId === next.id;
    const projectId = next.project_id ?? undefined;

    // 1. Approval / permission required
    if (['permission', 'waiting', 'blocked'].includes(nextState) && !['permission', 'waiting', 'blocked'].includes(prevState)) {
      this.notify(
        {
          kind: 'needs_input',
          title: `${wsName} - ${agentLabel} needs input`,
          body: shortPreview || `${tabLabel} is waiting for your confirmation.`,
          workspaceName: wsName,
          cwd: next.cwd,
          projectId,
          terminalId: next.id,
          provider: isAgy ? 'antigravity' : 'codex',
          activityKey: terminalActivityKey(next, nextState),
          activityState: 'permission', activityRevision: next.activity_revision,
          dedupeKey: `${terminalActivityKey(next, nextState)}:${next.activity_revision ?? next.activity_updated_at ?? ''}`,
        },
        { isViewingTarget, alertEnabled: cfg.agentNeedsInput && !isWorkspaceMuted(next.cwd) },
      );
      return;
    }

    // 2. Authoritative agent turn failure (Orca rollout / hook verdict)
    if (nextState === 'failed' && prevState !== 'failed') {
      this.notify(
        {
          kind: 'failed',
          title: `${wsName} - ${agentLabel} failed`,
          body: shortPreview || `${tabLabel} encountered an error and stopped the turn.`,
          workspaceName: wsName,
          cwd: next.cwd,
          projectId,
          terminalId: next.id,
          provider: isAgy ? 'antigravity' : 'codex',
          activityKey: terminalActivityKey(next, 'failed'),
          activityState: 'failed', activityRevision: next.activity_revision,
          dedupeKey: `${next.id}:turn-failed:${next.activity_turn_id || next.activity_revision || ''}`,
        },
        { isViewingTarget, alertEnabled: cfg.agentFailed && !isWorkspaceMuted(next.cwd) },
      );
      return;
    }
  }
}

export const notificationStore = new NotificationStore();
