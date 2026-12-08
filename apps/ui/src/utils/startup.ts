import { useEffect, useState } from 'react';

let backgroundReleased = false;
let terminalReady = false;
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
export function releaseStartupBackground(): void {
  if (backgroundReleased) return;
  backgroundReleased = true;
  window.dispatchEvent(new Event('tako:startup-background'));
}
// The visible terminal gets the first turn. No-terminal/offline sessions have a
// bounded fallback; cancel all scheduled work when authentication/host changes.
export function useStartupBackground(enabled: boolean): boolean {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    setReady(false);
    if (!enabled) return;
    let cancelled = false;
    let idle: number | undefined;
    const activate = () => {
      clearTimeout(fallback);
      window.removeEventListener('tako:startup-background', activate);
      if (typeof window.requestIdleCallback === 'function')
        idle = window.requestIdleCallback(
          () => {
            if (!cancelled) setReady(true);
          },
          { timeout: 1000 },
        );
      else
        idle = (window as Window).setTimeout(() => {
          if (!cancelled) setReady(true);
        }, 0);
    };
    const fallback = window.setTimeout(activate, 2500);
    window.addEventListener('tako:startup-background', activate);
    if (backgroundReleased) activate();
    return () => {
      cancelled = true;
      clearTimeout(fallback);
      window.removeEventListener('tako:startup-background', activate);
      if (idle !== undefined) {
        if ('cancelIdleCallback' in window) window.cancelIdleCallback(idle);
        else clearTimeout(idle);
      }
    };
  }, [enabled]);
  return enabled && ready;
}
