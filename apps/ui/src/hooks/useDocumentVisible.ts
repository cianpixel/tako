import { useSyncExternalStore } from 'react';
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((listener) => listener());
function subscribe(listener: () => void) {
  if (listeners.size === 0) document.addEventListener('visibilitychange', changed);
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) document.removeEventListener('visibilitychange', changed);
  };
}
const snapshot = () => !document.hidden;
export function useDocumentVisible() {
  return useSyncExternalStore(subscribe, snapshot, () => true);
}
