import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ModalSurface } from './overlays/RadixOverlays';
import { Settings, X } from 'lucide-react';
import { useTranslation } from '../i18n';

interface MobileRightDrawerProps {
  open: boolean;
  onClose: () => void;
  side?: 'left' | 'right';
  surfaceClassName?: string;
  headerLeft?: React.ReactNode;
  onOpenSettings?: () => void;
  children: React.ReactNode;
  preserveContent?: boolean;
}

// Keep a stable portal target: Radix can unmount its focus trap and backdrop
// while the workspace list retains its nodes, measurements and scroll offset.
const drawerScrollPositions = new WeakMap<HTMLElement, Map<HTMLElement, {top:number;left:number}>>();
function DrawerContentSlot({ target }: { target: HTMLDivElement }) {
  const slot = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    slot.current?.appendChild(target);
    target.style.display = 'flex';
    const positions = drawerScrollPositions.get(target) ?? new Map<HTMLElement,{top:number;left:number}>();
    drawerScrollPositions.set(target,positions);
    const remember = (event: Event) => {
      const element=event.target;
      if(element instanceof HTMLElement && element.getClientRects().length) positions.set(element,{top:element.scrollTop,left:element.scrollLeft});
    };
    const restore = () => positions.forEach((position,element)=>{element.scrollTop=position.top;element.scrollLeft=position.left;});
    restore();
    const frame=requestAnimationFrame(restore);
    target.addEventListener('scroll',remember,true);
    return () => {
      cancelAnimationFrame(frame);
      target.removeEventListener('scroll',remember,true);
      target.style.display = 'none'; document.body.appendChild(target);
    };
  }, [target]);
  return <div ref={slot} className="flex flex-1 min-h-0 flex-col overflow-hidden" />;
}

export const MobileRightDrawer: React.FC<MobileRightDrawerProps> = ({
  open,
  onClose,
  side = 'right',
  surfaceClassName = 'bg-[#171717]',
  headerLeft,
  onOpenSettings,
  children,
  preserveContent = false,
}) => {
  const { t } = useTranslation();
  const isLeft = side === 'left';
  const [hasOpened, setHasOpened] = useState(open);
  if (open && !hasOpened) setHasOpened(true);
  const [retainedTarget] = useState(() => {
    const element = document.createElement('div');
    element.className = 'flex h-full min-h-0 flex-1 flex-col overflow-hidden';
    element.style.display = 'none';
    return element;
  });
  useEffect(() => () => retainedTarget.remove(), [retainedTarget]);
  return (
    <>
    {preserveContent && hasOpened && createPortal(children, retainedTarget)}
    <ModalSurface
      open={open}
      onClose={onClose}
      title={isLeft ? 'Workspaces' : 'Workspace sidebar'}
      className={`md:hidden fixed inset-0 z-40 flex bg-black/55 ${isLeft ? 'justify-start' : 'justify-end'}`}
    >
      <div
        className={`relative w-[88vw] max-w-[360px] h-full ${surfaceClassName} ${
          isLeft ? 'border-r' : 'border-l'
        } border-white/[0.08] flex flex-col overflow-hidden text-[#fafafa]`}
        data-overlay-motion={side}
        style={{ boxShadow: isLeft ? '2px 0 10px rgba(0,0,0,.2)' : '-2px 0 10px rgba(0,0,0,.2)' }}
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
        {preserveContent ? <DrawerContentSlot target={retainedTarget} /> : <div className="flex-1 min-h-0 flex flex-col overflow-hidden">{children}</div>}
      </div>
    </ModalSurface>
    </>
  );
};
