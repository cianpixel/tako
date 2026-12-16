import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

interface TakoTooltipProps {
  content: React.ReactNode;
  side?: 'top' | 'bottom' | 'left';
  delayMs?: number;
  children: React.ReactElement<React.HTMLAttributes<HTMLElement>>;
}

// Shared warmup timestamp so gliding across adjacent toolbar icons opens tooltips immediately (Radix-style).
let lastTooltipActiveAt = 0;
const SKIP_DELAY_WINDOW_MS = 320;
const EXIT_DURATION_MS = 105;

/**
 * Tako-style high-contrast light pill tooltip with directional caret arrow
 * and smooth spring-like enter/exit transitions.
 */
export const TakoTooltip: React.FC<TakoTooltipProps> = ({
  content,
  side = 'bottom',
  delayMs = 150,
  children,
}) => {
  const [mounted, setMounted] = useState(false);
  const [open, setOpen] = useState(false);
  const [coords, setCoords] = useState<{ x: number; y: number } | null>(null);
  const openTimerRef = useRef<number | null>(null);
  const closeTimerRef = useRef<number | null>(null);

  const clearTimers = useCallback(() => {
    if (openTimerRef.current !== null) {
      window.clearTimeout(openTimerRef.current);
      openTimerRef.current = null;
    }
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  }, []);

  const show = useCallback(
    (el: HTMLElement) => {
      clearTimers();
      const now = Date.now();
      const effectiveDelay = now - lastTooltipActiveAt < SKIP_DELAY_WINDOW_MS ? 0 : delayMs;

      const openNow = () => {
        const rect = el.getBoundingClientRect();
        const x = side === 'left' ? rect.left - 8 : Math.max(12, Math.min(rect.left + rect.width / 2, window.innerWidth - 12));
        const y = side === 'left' ? rect.top + rect.height / 2 : side === 'bottom' ? rect.bottom + 8 : rect.top - 8;
        setCoords({ x, y });
        setMounted(true);
        setOpen(true);
        lastTooltipActiveAt = Date.now();
      };

      if (effectiveDelay === 0) {
        openNow();
      } else {
        openTimerRef.current = window.setTimeout(openNow, effectiveDelay);
      }
    },
    [clearTimers, delayMs, side],
  );

  const hide = useCallback(
    (immediate = false) => {
      clearTimers();
      if (!mounted) return;
      lastTooltipActiveAt = Date.now();
      if (immediate) {
        setOpen(false);
        setMounted(false);
        return;
      }
      setOpen(false);
      closeTimerRef.current = window.setTimeout(() => {
        setMounted(false);
      }, EXIT_DURATION_MS);
    },
    [clearTimers, mounted],
  );

  useEffect(() => () => clearTimers(), [clearTimers]);

  const childProps = children.props;
  const cloned = React.cloneElement(children, {
    onMouseEnter: (e: React.MouseEvent<HTMLElement>) => {
      childProps.onMouseEnter?.(e);
      show(e.currentTarget);
    },
    onMouseLeave: (e: React.MouseEvent<HTMLElement>) => {
      childProps.onMouseLeave?.(e);
      hide(false);
    },
    onMouseDown: (e: React.MouseEvent<HTMLElement>) => {
      childProps.onMouseDown?.(e);
      hide(true);
    },
    onBlur: (e: React.FocusEvent<HTMLElement>) => {
      childProps.onBlur?.(e);
      hide(false);
    },
    onFocus: (e: React.FocusEvent<HTMLElement>) => { childProps.onFocus?.(e); if (e.currentTarget.matches(':focus-visible')) show(e.currentTarget); },
  });

  const animClass =
    side === 'bottom'
      ? open
        ? 'tako-tooltip-in-bottom'
        : 'tako-tooltip-out-bottom'
      : open
        ? 'tako-tooltip-in-top'
        : 'tako-tooltip-out-top';

  return (
    <>
      {cloned}
      {mounted &&
        coords &&
        content &&
        createPortal(
          <div
            role="tooltip"
            style={{
              left: coords.x,
              top: coords.y,
              transform: side === 'left' ? 'translate(-100%, -50%)' : side === 'bottom' ? 'translate(-50%, 0)' : 'translate(-50%, -100%)',
            }}
            className="fixed z-[100] pointer-events-none select-none"
          >
            <div
              className={`relative px-3 py-1.5 rounded-md bg-[#f0f0f0] text-[#0a0a0a] text-xs font-normal leading-tight whitespace-nowrap shadow-[0_8px_24px_rgba(0,0,0,0.45)] ${animClass}`}
            >
              {side === 'bottom' ? (
                <span
                  aria-hidden="true"
                  className="absolute -top-1 left-1/2 -translate-x-1/2 size-2.5 rotate-45 rounded-[2px] bg-[#f0f0f0]"
                />
              ) : side === 'left' ? (
                <span aria-hidden="true" className="absolute -right-1 top-1/2 -translate-y-1/2 size-2.5 rotate-45 rounded-[2px] bg-[#f0f0f0]" />
              ) : (
                <span
                  aria-hidden="true"
                  className="absolute -bottom-1 left-1/2 -translate-x-1/2 size-2.5 rotate-45 rounded-[2px] bg-[#f0f0f0]"
                />
              )}
              <span className="relative z-10">{content}</span>
            </div>
          </div>,
          document.body,
        )}
    </>
  );
};
