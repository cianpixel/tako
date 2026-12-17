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
  const [last, setLast] = useState<React.ReactElement | null>(null);
  const current = useRef(visible);
  current.current = visible;
  const node = useRef<HTMLElement | null>(null);
  const register = useCallback((element: HTMLElement | null) => {
    node.current = element;
    if (!element)
      queueMicrotask(() => {
        if (!current.current) setLast(null);
      });
  }, []);
  useLayoutEffect(() => {
    if (visible) setLast(visible);
    else if (!node.current) setLast(null);
  }, [visible]);
  return (
    <Presence.Provider value={{ open: !!visible, register }}>{visible || last}</Presence.Provider>
  );
}
