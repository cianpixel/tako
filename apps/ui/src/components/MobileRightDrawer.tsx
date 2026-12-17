import React, { useEffect, useRef, useState } from 'react';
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
  const isLeft = side === 'left';
  return (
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
        <div className="flex-1 min-h-0 flex flex-col overflow-hidden">{children}</div>
      </div>
    </ModalSurface>
  );
};
