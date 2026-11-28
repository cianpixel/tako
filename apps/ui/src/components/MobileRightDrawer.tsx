import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Settings, X } from 'lucide-react';
import { useTranslation } from '../i18n';

const DRAWER_CURVE = 'cubic-bezier(0.32, 0.72, 0, 1)';
const DRAWER_SHOW_MS = 480;
const DRAWER_HIDE_MS = 300;

interface MobileRightDrawerProps {
  open: boolean;
  onClose: () => void;
  side?: 'left' | 'right';
  surfaceClassName?: string;
  headerLeft?: React.ReactNode;
  onOpenSettings?: () => void;
  children: React.ReactNode;
}

export const MobileRightDrawer: React.FC<MobileRightDrawerProps> = ({
  open,
  onClose,
  side = 'right',
  surfaceClassName = 'bg-[#171717]',
  headerLeft,
  onOpenSettings,
  children,
}) => {
  const { t } = useTranslation();
  const [mounted, setMounted] = useState(open);
  const [entered, setEntered] = useState(false);
  const panelRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (open) {
      setMounted(true);
      return;
    }
    setEntered(false);
    const timer = window.setTimeout(() => {
      setMounted(false);
    }, DRAWER_HIDE_MS);
    return () => window.clearTimeout(timer);
  }, [open]);

  // Run only AFTER `mounted` has committed to the DOM; force layout flush at closed transform
  // so 60Hz/120Hz browsers NEVER skip the initial frame and pop in instantaneously.
  useEffect(() => {
    if (!open || !mounted) return;
    panelRef.current?.getBoundingClientRect();
    const raf = requestAnimationFrame(() => {
      setEntered(true);
    });
    return () => cancelAnimationFrame(raf);
  }, [open, mounted]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!mounted) return null;

  const isLeft = side === 'left';
  const closedTransform = isLeft ? 'translate3d(-100%, 0, 0)' : 'translate3d(100%, 0, 0)';
  const shadow = isLeft ? '2px 0 10px rgba(0, 0, 0, 0.2)' : '-2px 0 10px rgba(0, 0, 0, 0.2)';

  return createPortal(
    <div
      className={`md:hidden fixed inset-0 z-[110] flex ${isLeft ? 'justify-start' : 'justify-end'}`}
      onClick={onClose}
    >
      {/* Backdrop: exact rgba(0,0,0,0.55) with no blur, synced to slide timing */}
      <div
        className="absolute inset-0"
        style={{
          backgroundColor: 'rgba(0, 0, 0, 0.55)',
          opacity: entered ? 1 : 0,
          transition: `opacity ${entered ? DRAWER_SHOW_MS : DRAWER_HIDE_MS}ms ${DRAWER_CURVE}`,
        }}
      />

      {/* Slide-Over Panel */}
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        onClick={(e) => e.stopPropagation()}
        style={{
          transform: entered ? 'translate3d(0, 0, 0)' : closedTransform,
          transition: `transform ${entered ? DRAWER_SHOW_MS : DRAWER_HIDE_MS}ms ${DRAWER_CURVE}`,
          boxShadow: shadow,
          willChange: 'transform',
        }}
        className={`relative w-[88vw] max-w-[360px] h-full ${surfaceClassName} ${
          isLeft ? 'border-r' : 'border-l'
        } border-white/[0.08] flex flex-col overflow-hidden text-[#fafafa]`}
      >
        <div
          className={`h-11 shrink-0 flex items-center ${
            headerLeft ? 'justify-between' : 'justify-end'
          } gap-1 px-3 border-b border-white/[0.07] ${surfaceClassName}`}
        >
          {headerLeft}
          <div className="flex items-center gap-1">
            {onOpenSettings && (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onOpenSettings();
                }}
                aria-label={t('app.settingsTooltip', 'Settings')}
                className="flex size-8 items-center justify-center rounded-lg text-[#acacac] hover:text-[#f0f0f0] active:bg-white/[0.08] transition-colors cursor-pointer"
              >
                <Settings size={15} />
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label={t('common.close', 'Close')}
              className="flex size-8 items-center justify-center rounded-lg bg-white/[0.06] text-[#d4d4d4] hover:text-[#f0f0f0] active:bg-white/[0.12] transition-colors cursor-pointer"
            >
              <X size={16} />
            </button>
          </div>
        </div>
        <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
          {children}
        </div>
      </div>
    </div>,
    document.body,
  );
};
