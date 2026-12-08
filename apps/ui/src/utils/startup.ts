import { useSyncExternalStore } from 'react';

let backgroundReleased = false;
let terminalReady = false;
let startupSettled = false;
const recorded = new Set<string>();
export function markStartup(stage: 'ui-shell' | 'data-ready' | 'terminal-ready'): void {
  if (recorded.has(stage)) return;
  recorded.add(stage);
  performance.mark(`tako:${stage}`);
  void window.takoDesktop?.StartupMark?.(stage).catch(() => {});
}
export function markTerminalReady(): void {
  if (terminalReady) return;
  terminalReady = true;
  requestAnimationFrame(() => {
    markStartup('terminal-ready');
    releaseStartupBackground();
  });
}

// Empty workspaces should not spend a grace period waiting for a nonexistent terminal.
export function releaseStartupBackground(settled = true): void {
  if (settled && !startupSettled) {
    startupSettled = true;
    subscribers.forEach((listener) => listener());
  }
  if (backgroundReleased) return;
  backgroundReleased = true;
  window.dispatchEvent(new Event('tako:startup-background'));
  scheduleBackground();
}

// One scheduler for the entire UI, rather than a fallback/idle callback per project.
const subscribers = new Set<() => void>();
let ready = false;
let fallback: number | undefined;
let idle: number | undefined;
let idleUsesCallback = false;
function cancelScheduled(): void {
  if (fallback !== undefined) window.clearTimeout(fallback);
  if (idle !== undefined) {
    if (idleUsesCallback) window.cancelIdleCallback(idle);
    else window.clearTimeout(idle);
  }
  fallback = idle = undefined;
}
function scheduleBackground(): void {
  if (ready || subscribers.size === 0) return;
  if (backgroundReleased) {
    if (fallback !== undefined) window.clearTimeout(fallback);
    fallback = undefined;
    if (idle !== undefined) return;
    const complete = () => {
      idle = undefined;
      ready = true;
      subscribers.forEach((listener) => listener());
    };
    idleUsesCallback = typeof window.requestIdleCallback === 'function';
    idle = idleUsesCallback
      ? window.requestIdleCallback(complete, { timeout: 1000 })
      : window.setTimeout(complete, 0);
  } else if (fallback === undefined) {
    fallback = window.setTimeout(() => {
      fallback = undefined;
      releaseStartupBackground(false);
    }, 2500);
  }
}
function subscribe(listener: () => void): () => void {
  subscribers.add(listener);
  scheduleBackground();
  return () => {
    subscribers.delete(listener);
    if (subscribers.size === 0) cancelScheduled();
  };
}
const snapshot = () => ready;
const settledSnapshot = () => ready && startupSettled;
const inactiveSnapshot = () => false;
const inactiveSubscribe = () => () => {};
export function useStartupBackground(enabled: boolean, requireSettled = false): boolean {
  return useSyncExternalStore(
    enabled ? subscribe : inactiveSubscribe,
    enabled ? (requireSettled ? settledSnapshot : snapshot) : inactiveSnapshot,
    inactiveSnapshot,
  );
}
