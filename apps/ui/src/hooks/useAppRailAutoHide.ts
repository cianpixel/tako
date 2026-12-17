import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';

export function useAppRailAutoHide(
  autoHide: boolean,
  navRef: RefObject<HTMLElement | null>,
  menuOpen: boolean
) {
  const [peeking, setPeeking] = useState(autoHide);
  const pointerInside = useRef(false);
  const menuRef = useRef(menuOpen);
  menuRef.current = menuOpen;
  const openTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const hideTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const scheduleHide = useCallback(
    function hide() {
      clearTimeout(hideTimer.current);
      hideTimer.current = setTimeout(() => {
        const nav = navRef.current;
        if (pointerInside.current || nav?.matches(':hover')) return;
        const focused = document.activeElement;
        if (
          menuRef.current ||
          (focused instanceof HTMLElement &&
            nav?.contains(focused) &&
            focused.matches(':focus-visible'))
        ) {
          hide();
          return;
        }
        setPeeking(false);
      }, 320);
    },
    [navRef]
  );
  useEffect(() => {
    clearTimeout(openTimer.current);
    clearTimeout(hideTimer.current);
    if (!autoHide) {
      pointerInside.current = false;
      return;
    }
    setPeeking(true);
    scheduleHide();
    const nav = navRef.current;
    const enter = () => {
      pointerInside.current = true;
      clearTimeout(hideTimer.current);
    };
    const leave = () => {
      pointerInside.current = false;
      scheduleHide();
    };
    nav?.addEventListener('pointerenter', enter);
    nav?.addEventListener('pointerleave', leave);
    return () => {
      clearTimeout(openTimer.current);
      clearTimeout(hideTimer.current);
      nav?.removeEventListener('pointerenter', enter);
      nav?.removeEventListener('pointerleave', leave);
    };
  }, [autoHide, navRef, scheduleHide]);
  useEffect(() => {
    if (autoHide && peeking && !pointerInside.current) scheduleHide();
  }, [autoHide, peeking, menuOpen, scheduleHide]);
  return {
    peeking: autoHide && peeking,
    lipHandlers: {
      onPointerEnter: (event: React.PointerEvent) => {
        if (event.buttons) return;
        pointerInside.current = true;
        clearTimeout(hideTimer.current);
        clearTimeout(openTimer.current);
        openTimer.current = setTimeout(() => setPeeking(true), 90);
      },
      onPointerLeave: () => {
        pointerInside.current = false;
        clearTimeout(openTimer.current);
        scheduleHide();
      },
    },
    navHandlers: {
      onFocusCapture: (event: React.FocusEvent) => {
        if (
          autoHide &&
          navRef.current?.contains(event.target as Node) &&
          (event.target as HTMLElement).matches(':focus-visible')
        ) {
          clearTimeout(hideTimer.current);
          setPeeking(true);
        }
      },
      onBlurCapture: () => {
        if (autoHide && !pointerInside.current) scheduleHide();
      },
    },
  };
}
