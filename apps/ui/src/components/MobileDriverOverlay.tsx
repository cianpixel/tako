import * as DriverDialog from 'radix-ui/dialog';
import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Minimize2, Smartphone } from 'lucide-react';
import { TakoTooltip } from './TakoTooltip';
import { useTranslation } from '../i18n';

const ACTION_DEADLINE_MS = 15_000;

function withDeadline<T>(promise: Promise<T>): Promise<T | void> {
  return Promise.race([
    promise,
    new Promise<void>((resolve) => window.setTimeout(resolve, ACTION_DEADLINE_MS)),
  ]);
}

/**
 * Only auto-focus the overlay's primary action button when focus is on body/null
 * or inside THIS pane's own xterm helper textarea. Never steal focus from editable inputs
 * or other split panes (prevents accidental Space/Enter triggering Take back / Restore).
 */
function shouldFocusMobileDriverAction(
  activeElement: Element | null,
  body: HTMLElement | null,
  paneScope: HTMLElement | null | undefined,
): boolean {
  if (!activeElement || activeElement === body) {
    return true;
  }
  const el = activeElement as HTMLElement;
  if (el.classList?.contains('xterm-helper-textarea')) {
    return Boolean(paneScope && paneScope.contains(el));
  }
  if (el.tagName === 'WEBVIEW' || el.isContentEditable) {
    return false;
  }
  if (el.closest?.('input, textarea, select, [contenteditable="true"], [contenteditable=""]')) {
    return false;
  }
  return true;
}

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
  const titleId = useId();
  const bodyId = useId();
  const [collapseState, setCollapseState] = useState<{
    driverClientId: string | null;
    collapsed: boolean;
  }>(() => ({ driverClientId, collapsed: false }));
  const [actionPending, setActionPending] = useState(false);
  const [allActionPending, setAllActionPending] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const actionBtnRef = useRef<HTMLButtonElement | null>(null);
  const mountedRef = useRef(false);

  // Reset collapse state whenever a new mobile driver takes over (even if prior driver collapsed)
  const effectiveCollapse =
    collapseState.driverClientId === driverClientId
      ? collapseState
      : { driverClientId, collapsed: false };
  if (effectiveCollapse !== collapseState) {
    setCollapseState(effectiveCollapse);
  }
  const isCollapsed = mode === 'driving' && effectiveCollapse.collapsed;

  const setRootNodeRef = useCallback((node: HTMLDivElement | null) => {
    rootRef.current = node;
    mountedRef.current = node !== null;
    if (node) {
      setActionPending(false);
      setAllActionPending(false);
    }
  }, []);

  useEffect(() => {
    if (isCollapsed) return;
    const paneScope = rootRef.current?.parentElement;
    if (shouldFocusMobileDriverAction(document.activeElement, document.body, paneScope)) {
      actionBtnRef.current?.focus();
    }
  }, [mode, driverClientId, isCollapsed]);

  const handleAction = async () => {
    if (actionPending || allActionPending) return;
    setActionPending(true);
    try {
      await withDeadline(Promise.resolve(onAction()));
    } finally {
      if (mountedRef.current) setActionPending(false);
    }
  };

  const handleAllAction = async () => {
    if (!onAllAction || actionPending || allActionPending) return;
    setAllActionPending(true);
    try {
      await withDeadline(Promise.resolve(onAllAction()));
    } finally {
      if (mountedRef.current) setAllActionPending(false);
    }
  };

  if (isCollapsed) {
    return (
      <div
        ref={setRootNodeRef}
        className="absolute right-2 top-2 z-50 flex items-center gap-1.5 rounded-full border border-white/[0.12] bg-[#18181b] px-2 py-1 text-xs font-medium text-[#f0f0f0] shadow-xs"
      >
        <Smartphone className="size-3 text-[#f0f0f0] shrink-0" aria-hidden="true" />
        <button
          type="button"
          onClick={() => setCollapseState({ driverClientId, collapsed: false })}
          className="px-1 text-xs font-medium text-[#e5e5e5] hover:text-white cursor-pointer"
        >
          {t('terminal.phoneDrivingChip', 'Phone driving')}
        </button>
        <button
          type="button"
          disabled={actionPending}
          onClick={() => void handleAction()}
          className="rounded-md bg-[#f0f0f0] hover:bg-white text-[#111111] px-2 py-0.5 text-[11px] font-medium transition-colors disabled:opacity-50 cursor-pointer"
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
  const minimizeLabel = t('terminal.minimizeOverlay', 'Minimize');

  return (
    <DriverDialog.Root open modal={false}><DriverDialog.Content asChild aria-describedby={bodyId} onOpenAutoFocus={event=>event.preventDefault()} onCloseAutoFocus={event=>event.preventDefault()} onInteractOutside={event=>event.preventDefault()} onEscapeKeyDown={event=>event.preventDefault()}>
    <div
      ref={setRootNodeRef}
      role="dialog"
      data-overlay-focus-scope="parent"
      aria-live="assertive"
      aria-labelledby={titleId}
      aria-describedby={bodyId}
      className="pointer-events-none absolute inset-0 z-50 flex items-center justify-center p-6"
    >
      <DriverDialog.Title className="sr-only">{title}</DriverDialog.Title><DriverDialog.Description className="sr-only">{body}</DriverDialog.Description>
      <div className="pointer-events-auto relative flex w-full max-w-sm gap-3 rounded-lg border border-white/[0.12] bg-[#18181b] p-4 text-[#f0f0f0] shadow-2xl">
        <div className="relative mt-0.5 shrink-0">
          <Smartphone className="size-4 text-[#a3a3a3]" aria-hidden="true" />
          {!isHeld && (
            <span
              aria-hidden="true"
              className="absolute -right-0.5 -top-0.5 size-1.5 animate-pulse rounded-full bg-[#f0f0f0] ring-2 ring-[#18181b] motion-reduce:animate-none"
            />
          )}
        </div>
        <div className="flex min-w-0 flex-1 flex-col">
          <div id={titleId} className="pr-6 text-sm font-semibold leading-5 text-[#f5f5f5]">
            {title}
          </div>
          <div id={bodyId} className="mt-0.5 text-sm text-[#a3a3a3]">
            {body}
          </div>
          <div className="mt-3 flex flex-wrap justify-end gap-1.5">
            {onAllAction && (
              <button
                type="button"
                disabled={actionPending || allActionPending}
                onClick={() => void handleAllAction()}
                className="h-8 px-3 rounded-md text-xs font-medium text-[#e5e5e5] hover:bg-white/[0.08] transition-colors disabled:opacity-50 cursor-pointer"
              >
                {allActionLabel}
              </button>
            )}
            <button
              ref={actionBtnRef}
              type="button"
              disabled={actionPending || allActionPending}
              onClick={() => void handleAction()}
              className="h-8 px-3.5 rounded-md bg-[#f0f0f0] hover:bg-white text-[#111111] text-xs font-semibold transition-colors disabled:opacity-50 cursor-pointer"
            >
              {actionLabel}
            </button>
          </div>
        </div>
        {!isHeld && (
          <div className="absolute right-2 top-2">
            <TakoTooltip content={minimizeLabel} side="top">
              <button
                type="button"
                aria-label={minimizeLabel}
                onClick={() => setCollapseState({ driverClientId, collapsed: true })}
                className="h-6 w-6 inline-flex items-center justify-center rounded-md text-[#a3a3a3] hover:text-[#f0f0f0] hover:bg-white/[0.08] transition-colors cursor-pointer"
              >
                <Minimize2 className="size-3.5" />
              </button>
            </TakoTooltip>
          </div>
        )}
      </div>
    </div>
    </DriverDialog.Content></DriverDialog.Root>
  );
};
