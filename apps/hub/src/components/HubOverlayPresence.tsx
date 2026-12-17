import React, {
  createContext,
  useCallback,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
const Presence = createContext({ open: true, register: (_element: HTMLElement | null) => {} });
export const useHubOverlayPresence = () => useContext(Presence);
export function HubOverlayPresence({ children }: { children: React.ReactNode }) {
  const visible = React.isValidElement(children) ? children : null;
  const last = useRef<React.ReactElement | null>(null);
  const [, refresh] = useState(0);
  if (visible) last.current = visible;
  const current = useRef(visible);
  current.current = visible;
  const node = useRef<HTMLElement | null>(null);
  const register = useCallback((element: HTMLElement | null) => {
    node.current = element;
    if (!element)
      queueMicrotask(() => {
        if (!current.current && last.current) { last.current = null; refresh((value) => value + 1); }
      });
  }, []);
  useLayoutEffect(() => {
    if (!visible && !node.current && last.current) { last.current = null; refresh((value) => value + 1); }
  }, [!!visible]);
  return (
    <Presence.Provider value={{ open: !!visible, register }}>{visible || last.current}</Presence.Provider>
  );
}
