import {menuTrigger} from '../overlays/RadixOverlays';
import React, { useEffect, useRef, useState } from 'react';
import { Loader2, MoreHorizontal } from 'lucide-react';
import { useTranslation } from '../../i18n';
import { ORCA_MENU_ITEM, SourceControlMenuPortal } from './SourceControlMenu';

const ABORT_ARM_MS = 3000;
const ABORT_CONFIRM_MIN_MS = 500;

export function SourceControlOperationRow({
  operation,
  branch,
  conflictCount,
  busy,
  onContinue,
  onAbort,
}: {
  operation: 'merge' | 'rebase' | 'cherry-pick' | 'revert';
  branch?: string;
  conflictCount: number;
  busy: string;
  onContinue: () => void;
  onAbort: () => void;
}) {
  const { t } = useTranslation();
  const [menuOpen, setMenuOpen] = useState(false);
  const [armedAt, setArmedAt] = useState<number | null>(null);
  const moreBtnRef = useRef<HTMLButtonElement>(null);
  const targetKey = `${operation}:${branch || ''}:${conflictCount}`;

  useEffect(() => {
    setArmedAt(null);
  }, [targetKey]);

  useEffect(() => {
    if (armedAt === null) return;
    const timer = window.setTimeout(() => {
      setArmedAt(current => (current === armedAt ? null : current));
    }, ABORT_ARM_MS);
    return () => window.clearTimeout(timer);
  }, [armedAt]);

  const verb =
    operation === 'rebase'
      ? t('sc.opRebasing', 'Rebasing')
      : operation === 'merge'
        ? t('sc.opMerging', 'Merging')
        : operation === 'revert'
          ? t('sc.opReverting', 'Reverting')
          : t('sc.opCherryPicking', 'Cherry-picking');

  const abortLabel =
    operation === 'rebase'
      ? t('sc.abortRebase', 'Abort rebase')
      : operation === 'merge'
        ? t('sc.abortMerge', 'Abort merge')
        : operation === 'revert'
          ? t('sc.abortRevert', 'Abort revert')
          : t('sc.abortCherryPick', 'Abort cherry-pick');

  const subtitle =
    conflictCount > 0
      ? t('sc.unresolvedCount', '{{count}} unresolved conflict(s)', { count: conflictCount })
      : branch || '';

  const handleAbortClick = () => {
    const now = performance.now();
    if (armedAt === null || now - armedAt > ABORT_ARM_MS) {
      setArmedAt(now);
      return;
    }
    if (now - armedAt < ABORT_CONFIRM_MIN_MS) {
      return;
    }
    setArmedAt(null);
    setMenuOpen(false);
    onAbort();
  };

  return (
    <div className="flex min-h-7 min-w-0 items-center gap-1.5">
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-xs leading-4 font-medium text-[#f0f0f0]">{verb}</span>
        {subtitle && (
          <span className="truncate text-[11px] leading-3.5 text-[#acacac]">{subtitle}</span>
        )}
      </span>
      <span className="flex shrink-0 items-center gap-0.5">
        {conflictCount === 0 && (
          <button
            type="button"
            disabled={Boolean(busy)}
            onClick={onContinue}
            className="inline-flex h-6 items-center gap-1 rounded-md bg-[#e5e5e5] px-2 text-xs font-medium text-[#171717] transition-colors hover:bg-[#e5e5e5]/90 disabled:opacity-50"
          >
            {busy === 'continue' && <Loader2 className="size-3 animate-spin" />}
            {t('sc.continue', 'Continue')}
          </button>
        )}
        <button
          ref={moreBtnRef}
          type="button"
          aria-label={t('sc.operationMoreActions', 'More actions')}
          aria-expanded={menuOpen}
          disabled={Boolean(busy)}
          {...menuTrigger(() => {
            setMenuOpen(v => !v);
            setArmedAt(null);
          })}
          className="inline-flex size-6 items-center justify-center rounded-md text-[#acacac] hover:bg-[#404040]/50 hover:text-[#f0f0f0] disabled:opacity-50"
        >
          {busy === 'abort' ? <Loader2 className="size-3.5 animate-spin" /> : <MoreHorizontal className="size-3.5" />}
        </button>
      </span>

      <SourceControlMenuPortal
        anchorRef={moreBtnRef}
        open={menuOpen}
        align="end"
        className="min-w-44"
        onClose={() => {
          setMenuOpen(false);
          setArmedAt(null);
        }}
      >
        <button
          type="button"
          role="menuitem"
          disabled={Boolean(busy)}
          onClick={handleAbortClick}
          className={ORCA_MENU_ITEM}
        >
          {armedAt !== null ? (
            <span className="font-medium">{t('sc.selectAgainToAbort', 'Select again to abort')}</span>
          ) : (
            abortLabel
          )}
        </button>
      </SourceControlMenuPortal>
    </div>
  );
}
