import React, { useEffect, useState } from 'react';
import { Minimize2, Smartphone } from 'lucide-react';
import { useTranslation } from '../i18n';

export interface MobileDriverOverlayProps {
  mode: 'driving' | 'held';
  driverClientId: string | null;
  onAction: () => void | Promise<void>;
  onAllAction?: () => void | Promise<void>;
}

/**
 * Floating terminal overlay when a phone is actively driving the PTY ("Your phone is in control")
 * or after the phone session ends while the PTY stays parked at phone dimensions
 * ("Still sized for your phone"). Omits full-pane scrims so streaming output stays readable.
 */
export const MobileDriverOverlay: React.FC<MobileDriverOverlayProps> = ({
  mode,
  driverClientId,
  onAction,
  onAllAction,
}) => {
  const { t } = useTranslation();
  const [collapsedForDriver, setCollapsedForDriver] = useState<string | null>(null);
  const [actionPending, setActionPending] = useState(false);
  const [allActionPending, setAllActionPending] = useState(false);

  const isCollapsed = mode === 'driving' && driverClientId !== null && collapsedForDriver === driverClientId;

  useEffect(() => {
    setActionPending(false);
    setAllActionPending(false);
  }, [mode, driverClientId]);

  const handleAction = async () => {
    if (actionPending || allActionPending) return;
    setActionPending(true);
    try {
      await onAction();
    } finally {
      setActionPending(false);
    }
  };

  const handleAllAction = async () => {
    if (!onAllAction || actionPending || allActionPending) return;
    setAllActionPending(true);
    try {
      await onAllAction();
    } finally {
      setAllActionPending(false);
    }
  };

  if (isCollapsed) {
    return (
      <div className="absolute right-2.5 top-2.5 z-40 flex items-center gap-1.5 rounded-full border border-white/[0.12] bg-[#18181b]/95 px-2.5 py-1 text-xs font-medium text-[#f0f0f0] shadow-lg backdrop-blur-xs">
        <Smartphone className="w-3.5 h-3.5 text-[#f0f0f0] shrink-0" />
        <button
          type="button"
          onClick={() => setCollapsedForDriver(null)}
          className="px-1 text-xs font-medium text-[#e5e5e5] hover:text-white cursor-pointer"
        >
          {t('terminal.phoneDrivingChip', 'Phone driving')}
        </button>
        <button
          type="button"
          disabled={actionPending}
          onClick={() => void handleAction()}
          className="rounded-full bg-[#f0f0f0] hover:bg-white text-[#111111] px-2.5 py-0.5 text-[11px] font-medium transition-colors disabled:opacity-50 cursor-pointer"
        >
          {t('terminal.takeBack', 'Take back')}
        </button>
      </div>
    );
  }

  const isHeld = mode === 'held';
  const title = isHeld
    ? t('terminal.stillSizedForPhoneTitle', 'Still sized for your phone')
    : t('terminal.phoneInControlTitle', 'Your phone is in control');
  const body = isHeld
    ? t(
        'terminal.stillSizedForPhoneBody',
        'Your phone session ended. Restore to fit this window.',
      )
    : t(
        'terminal.phoneInControlBody',
        'Desktop typing is paused. Output keeps streaming.',
      );
  const actionLabel = isHeld
    ? t('terminal.restoreFit', 'Restore')
    : t('terminal.takeBack', 'Take back');
  const allActionLabel = isHeld
    ? t('terminal.restoreAllFit', 'Restore all')
    : t('terminal.takeBackAll', 'Take back all');

  return (
    <div
      role="dialog"
      aria-live="assertive"
      className="pointer-events-none absolute inset-0 z-40 flex items-center justify-center p-6"
    >
      <div className="pointer-events-auto relative flex w-full max-w-sm gap-3 rounded-[12px] border border-white/[0.12] bg-[#18181b]/95 p-4 text-[#f0f0f0] shadow-2xl">
        <div className="relative mt-0.5 shrink-0">
          <Smartphone className="w-4 h-4 text-[#a3a3a3]" aria-hidden="true" />
          {!isHeld && (
            <span
              aria-hidden="true"
              className="absolute -right-0.5 -top-0.5 size-1.5 animate-pulse rounded-full bg-[#f0f0f0] ring-2 ring-[#18181b]"
            />
          )}
        </div>
        <div className="flex min-w-0 flex-1 flex-col">
          <div className="pr-6 text-[13px] font-semibold leading-5 text-[#f5f5f5]">
            {title}
          </div>
          <div className="mt-0.5 text-[12.5px] leading-5 text-[#a3a3a3]">{body}</div>
          <div className="mt-3.5 flex flex-wrap justify-end gap-2">
            {onAllAction && (
              <button
                type="button"
                disabled={actionPending || allActionPending}
                onClick={() => void handleAllAction()}
                className="h-8 px-3 rounded-lg text-[12.5px] font-medium text-[#e5e5e5] hover:bg-white/[0.08] transition-colors disabled:opacity-50 cursor-pointer"
              >
                {allActionLabel}
              </button>
            )}
            <button
              type="button"
              disabled={actionPending || allActionPending}
              onClick={() => void handleAction()}
              className="h-8 px-3.5 rounded-lg bg-[#f0f0f0] hover:bg-white text-[#111111] text-[12.5px] font-semibold transition-colors disabled:opacity-50 cursor-pointer"
            >
              {actionLabel}
            </button>
          </div>
        </div>
        {!isHeld && driverClientId && (
          <button
            type="button"
            title={t('terminal.minimizeOverlay', 'Minimize')}
            onClick={() => setCollapsedForDriver(driverClientId)}
            className="absolute right-2 top-2 h-6 w-6 inline-flex items-center justify-center rounded-md text-[#a3a3a3] hover:text-[#f0f0f0] hover:bg-white/[0.08] transition-colors cursor-pointer"
          >
            <Minimize2 className="w-3.5 h-3.5" />
          </button>
        )}
      </div>
    </div>
  );
};
