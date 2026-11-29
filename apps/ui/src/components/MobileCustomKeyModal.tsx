import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronLeft, ChevronRight, Trash2 } from 'lucide-react';
import { useTranslation } from '../i18n';
import {
  COMBO_PICKER_GROUPS,
  type CustomTerminalKey,
  encodeKeyCombo,
  formatComboLabel,
} from '../utils/mobileTerminalKeys';

const SHEET_CURVE = 'cubic-bezier(0.32, 0.72, 0, 1)';
const SHEET_SHOW_MS = 480;
const SHEET_HIDE_MS = 300;

/** Shared animated iOS-style bottom sheet shell (slide up/down on iOS sheet curve + drag handle to dismiss). */
export const AnimatedBottomSheet: React.FC<{
  open: boolean;
  onClose: () => void;
  onAfterClose?: () => void;
  zIndexClass?: string;
  maxWidthClass?: string;
  children: React.ReactNode;
}> = ({
  open,
  onClose,
  onAfterClose,
  zIndexClass = 'z-[120]',
  maxWidthClass = 'sm:max-w-[420px]',
  children,
}) => {
  const [mounted, setMounted] = useState(open);
  const [entered, setEntered] = useState(false);
  const [dragY, setDragY] = useState(0);
  const [dragging, setDragging] = useState(false);
  const dragStartYRef = useRef(0);
  const sheetRef = useRef<HTMLDivElement | null>(null);
  const onAfterCloseRef = useRef(onAfterClose);
  onAfterCloseRef.current = onAfterClose;

  useEffect(() => {
    if (open) {
      setMounted(true);
      setDragY(0);
      setDragging(false);
      return;
    }
    setEntered(false);
    const timer = window.setTimeout(() => {
      setMounted(false);
      setDragY(0);
      setDragging(false);
      onAfterCloseRef.current?.();
    }, SHEET_HIDE_MS);
    return () => window.clearTimeout(timer);
  }, [open]);

  // Run only AFTER `mounted` has committed to the DOM; force layout flush at translate3d(0,100%,0)
  // so 60Hz/120Hz browsers NEVER skip the initial frame and pop in instantaneously.
  useEffect(() => {
    if (!open || !mounted) return;
    sheetRef.current?.getBoundingClientRect();
    const raf = requestAnimationFrame(() => {
      setEntered(true);
    });
    return () => cancelAnimationFrame(raf);
  }, [open, mounted]);

  if (!mounted) return null;

  const handleDragStart = (e: React.PointerEvent<HTMLDivElement>) => {
    dragStartYRef.current = e.clientY;
    setDragging(true);
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const handleDragMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragging) return;
    const delta = Math.max(0, e.clientY - dragStartYRef.current);
    setDragY(delta);
  };

  const handleDragEnd = () => {
    if (!dragging) return;
    setDragging(false);
    if (dragY > 72) {
      onClose();
    } else {
      setDragY(0);
    }
  };

  const sheetTransform = entered
    ? dragY > 0
      ? `translate3d(0, ${dragY}px, 0)`
      : 'translate3d(0, 0, 0)'
    : 'translate3d(0, 100%, 0)';

  return createPortal(
    <div
      className={`fixed inset-0 ${zIndexClass} flex items-end sm:items-center justify-center`}
      onClick={onClose}
    >
      {/* Backdrop: exact rgba(0,0,0,0.55) with no blur, synced to sheet open/close curve */}
      <div
        className="absolute inset-0"
        style={{
          backgroundColor: 'rgba(0, 0, 0, 0.55)',
          opacity: entered ? Math.max(0, 1 - dragY / 320) : 0,
          transition: dragging
            ? 'none'
            : `opacity ${entered ? SHEET_SHOW_MS : SHEET_HIDE_MS}ms ${SHEET_CURVE}`,
        }}
      />
      {/* Sheet surface */}
      <div
        ref={sheetRef}
        role="dialog"
        aria-modal="true"
        onClick={(e) => e.stopPropagation()}
        style={{
          transform: sheetTransform,
          transition: dragging
            ? 'none'
            : `transform ${entered ? SHEET_SHOW_MS : SHEET_HIDE_MS}ms ${SHEET_CURVE}`,
          boxShadow: '0 -2px 10px rgba(0, 0, 0, 0.2)',
          willChange: 'transform',
        }}
        className={`relative w-full ${maxWidthClass} max-h-[88dvh] flex flex-col rounded-t-[24px] sm:rounded-[24px] bg-[#171717] overflow-hidden text-[#fafafa]`}
      >
        {/* Interactive drag handle (36x5, #898989 @ 0.5 opacity, pt-2 pb-3) */}
        <div
          onPointerDown={handleDragStart}
          onPointerMove={handleDragMove}
          onPointerUp={handleDragEnd}
          onPointerCancel={handleDragEnd}
          className="flex justify-center pt-2 pb-3 shrink-0 touch-none cursor-grab active:cursor-grabbing"
        >
          <div className="w-9 h-[5px] rounded-full bg-[#898989]/50" />
        </div>
        {children}
      </div>
    </div>,
    document.body,
  );
};

/** Shared mobile switch: 51x31 track, 27px thumb, foreground-on-canvas contrast in dark mode. */
export const MobileSwitch: React.FC<{
  checked: boolean;
  disabled?: boolean;
  onChange: (next: boolean) => void;
  ariaLabel: string;
}> = ({ checked, disabled = false, onChange, ariaLabel }) => (
  <button
    type="button"
    role="switch"
    aria-checked={checked}
    aria-label={ariaLabel}
    disabled={disabled}
    onClick={(e) => {
      e.stopPropagation();
      if (!disabled) onChange(!checked);
    }}
    style={{
      transition: `background-color 260ms ${SHEET_CURVE}`,
    }}
    className={`relative inline-flex items-center w-[51px] h-[31px] rounded-full shrink-0 cursor-pointer ${
      checked ? 'bg-[#fafafa]' : 'bg-[rgba(120,120,128,0.36)]'
    } ${disabled ? 'opacity-40 pointer-events-none' : 'active:opacity-70'}`}
  >
    <span
      style={{
        transform: checked ? 'translateX(22px)' : 'translateX(2px)',
        transition: `transform 260ms ${SHEET_CURVE}, background-color 260ms ${SHEET_CURVE}`,
      }}
      className={`block w-[27px] h-[27px] rounded-full shadow-xs ${
        checked ? 'bg-[#0a0a0a]' : 'bg-[#fafafa]'
      }`}
    />
  </button>
);

type Kind = 'combo' | 'text';
type ShortcutModId = 'ctrl' | 'alt' | 'shift';

const SHORTCUT_MODIFIERS: readonly { id: ShortcutModId; label: string }[] = [
  { id: 'ctrl', label: 'Ctrl' },
  { id: 'alt', label: 'Alt' },
  { id: 'shift', label: 'Shift' },
];

const SPECIAL_KEY_BY_ID = new Map<string, { id: string; label: string; displayLabel: string }>(
  COMBO_PICKER_GROUPS.flatMap((g) => g.keys.map((k) => [k.id, k] as const)),
);

interface MobileCustomKeyModalProps {
  open: boolean;
  onClose: () => void;
  onAdd: (item: Omit<CustomTerminalKey, 'id'>) => void;
}

/** Add a key to the terminal's row: a key combo built from switches, or text to type. */
export const MobileCustomKeyModal: React.FC<MobileCustomKeyModalProps> = ({
  open,
  onClose,
  onAdd,
}) => {
  const { t } = useTranslation();
  const [kind, setKind] = useState<Kind>('combo');
  const [pickingKey, setPickingKey] = useState(false);

  // Key combo draft (defaults to Ctrl+C)
  const [shortcutKey, setShortcutKey] = useState('c');
  const [shortcutModifiers, setShortcutModifiers] = useState<ShortcutModId[]>(['ctrl']);

  // Text macro draft
  const [macroLabel, setMacroLabel] = useState('');
  const [macroText, setMacroText] = useState('');
  const [macroEnter, setMacroEnter] = useState(true);

  useEffect(() => {
    if (!open) return;
    setKind('combo');
    setPickingKey(false);
    setShortcutKey('c');
    setShortcutModifiers(['ctrl']);
    setMacroLabel('');
    setMacroText('');
    setMacroEnter(true);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (pickingKey) {
          setPickingKey(false);
        } else {
          onClose();
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, pickingKey, onClose]);

  const previewKeyLabel = useMemo(() => {
    const special = SPECIAL_KEY_BY_ID.get(shortcutKey);
    if (special) return special.displayLabel;
    return shortcutKey.length === 1 ? shortcutKey.toUpperCase() : shortcutKey;
  }, [shortcutKey]);

  const shortcutBytes = useMemo(() => {
    if (!shortcutKey) return '';
    return encodeKeyCombo(shortcutKey, {
      ctrl: shortcutModifiers.includes('ctrl'),
      alt: shortcutModifiers.includes('alt'),
      shift: shortcutModifiers.includes('shift'),
    });
  }, [shortcutKey, shortcutModifiers]);

  const shortcutLabel = useMemo(() => {
    if (!shortcutKey || !shortcutBytes) return '';
    return formatComboLabel(previewKeyLabel || shortcutKey, {
      ctrl: shortcutModifiers.includes('ctrl'),
      alt: shortcutModifiers.includes('alt'),
      shift: shortcutModifiers.includes('shift'),
    });
  }, [shortcutKey, shortcutBytes, previewKeyLabel, shortcutModifiers]);

  const macroName = macroLabel.trim() || macroText.trim().slice(0, 12);
  const canAdd = kind === 'combo' ? Boolean(shortcutKey && shortcutBytes) : macroText.trim().length > 0;

  const toggleModifier = (modifier: ShortcutModId, on: boolean) => {
    setShortcutModifiers((cur) =>
      on ? (cur.includes(modifier) ? cur : [...cur, modifier]) : cur.filter((x) => x !== modifier),
    );
  };

  const pickKey = (key: string) => {
    setShortcutKey(key);
    setPickingKey(false);
  };

  const handleAdd = () => {
    if (kind === 'combo') {
      if (!shortcutKey || !shortcutBytes) return;
      onAdd({ kind: 'combo', label: shortcutLabel, bytes: shortcutBytes });
      onClose();
      return;
    }
    if (!macroName || !macroText.trim()) return;
    const bytes = macroEnter ? `${macroText}\r` : macroText;
    onAdd({
      kind: 'macro',
      label: macroName,
      bytes,
      command: macroText,
      pressEnter: macroEnter,
    });
    onClose();
  };

  return (
    <AnimatedBottomSheet open={open} onClose={onClose} zIndexClass="z-[130]">
      {pickingKey ? (
        <>
          {/* SheetHeader: 52px height, 36x36 circular back button + centered 16px semibold title "Key" */}
          <div className="h-[52px] flex items-center justify-between px-1 shrink-0">
            <div className="w-[44px] flex items-center justify-start pl-1">
              <button
                type="button"
                onClick={() => setPickingKey(false)}
                aria-label={t('common.back', 'Back')}
                className="w-9 h-9 rounded-full bg-[#262626] active:opacity-70 inline-flex items-center justify-center text-[#fafafa] transition-opacity cursor-pointer"
              >
                <ChevronLeft size={18} strokeWidth={2.1} />
              </button>
            </div>
            <h3 className="flex-1 min-w-0 text-[16px] font-semibold text-[#fafafa] text-center truncate">
              {t('mobileKeys.keyLabel', 'Key')}
            </h3>
            <div className="w-[44px]" />
          </div>

          <div className="flex-1 overflow-y-auto px-4 pb-[calc(env(safe-area-inset-bottom)+16px)]">
            <div className="px-4 pt-1 pb-[6px] text-[13px] font-medium text-[#acacac]">
              {t('mobileKeys.letterOrSymbol', 'Letter, number or symbol')}
            </div>
            <input
              type="text"
              value=""
              autoFocus
              maxLength={1}
              autoCapitalize="characters"
              autoCorrect="off"
              spellCheck={false}
              onChange={(e) => {
                const raw = e.target.value;
                const ch = raw.slice(-1);
                if (ch && ch.trim().length === 1) {
                  pickKey(ch.toLowerCase());
                }
              }}
              placeholder={shortcutKey.length === 1 ? previewKeyLabel : 'C'}
              className="w-full h-[56px] rounded-[16px] bg-[#262626] text-center font-mono text-[22px] font-semibold text-[#fafafa] placeholder:text-[#898989] focus:outline-none"
            />

            {COMBO_PICKER_GROUPS.map((group) => (
              <div key={group.id}>
                <div className="px-4 pt-4 pb-[6px] text-[13px] font-medium text-[#acacac]">
                  {t(group.titleKey, group.defaultTitle)}
                </div>
                <div
                  className="grid gap-1"
                  style={{
                    gridTemplateColumns: `repeat(${group.cols}, minmax(0, 1fr))`,
                  }}
                >
                  {group.keys.map((k) => {
                    const selected = shortcutKey === k.id;
                    return (
                      <button
                        key={k.id}
                        type="button"
                        onClick={() => pickKey(k.id)}
                        className={`h-[44px] rounded-[12px] font-mono text-[13px] font-semibold inline-flex items-center justify-center select-none transition-colors cursor-pointer ${
                          selected
                            ? 'bg-[#e5e5e5] text-[#0a0a0a]'
                            : 'bg-[#262626] text-[#fafafa] active:bg-[rgba(120,120,128,0.36)]'
                        }`}
                      >
                        {k.label}
                      </button>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        </>
      ) : (
        <>
          {/* SheetHeader: 52px height, 84px side slots, 16px #fafafa Cancel / Add + 16px title + 12px subtitle */}
          <div className="h-[52px] flex items-center justify-between px-1 shrink-0">
            <div className="w-[84px] flex items-center justify-start">
              <button
                type="button"
                onClick={onClose}
                className="min-h-[44px] px-3 rounded-[12px] text-[16px] font-normal text-[#fafafa] active:bg-[rgba(120,120,128,0.36)] transition-colors cursor-pointer"
              >
                {t('common.cancel', 'Cancel')}
              </button>
            </div>
            <div className="flex-1 min-w-0 flex flex-col items-center justify-center px-1">
              <h3 className="text-[16px] font-semibold text-[#fafafa] leading-tight truncate">
                {t('mobileKeys.addAKey', 'Add a key')}
              </h3>
              <span className="text-[12px] text-[#acacac] leading-[16px] min-h-[16px] truncate max-w-full">
                {kind === 'combo' ? shortcutLabel : macroName}
              </span>
            </div>
            <div className="w-[84px] flex items-center justify-end">
              <button
                type="button"
                disabled={!canAdd}
                onClick={handleAdd}
                className="min-h-[44px] px-3 rounded-[12px] text-[16px] font-semibold text-[#fafafa] active:bg-[rgba(120,120,128,0.36)] disabled:opacity-40 transition-colors cursor-pointer disabled:cursor-not-allowed"
              >
                {t('mobileKeys.add', 'Add')}
              </button>
            </div>
          </div>

          <div className="flex-1 overflow-y-auto px-4 pb-[calc(env(safe-area-inset-bottom)+16px)]">
            {/* Segmented Control (onSheet): Key combo | Text */}
            <div
              role="radiogroup"
              className="mt-1 mb-3 flex items-center rounded-[12px] bg-[#262626] p-[3px]"
            >
              {(
                [
                  { value: 'combo' as const, label: t('mobileKeys.keyCombo', 'Key combo') },
                  { value: 'text' as const, label: t('mobileKeys.text', 'Text') },
                ] as const
              ).map((seg) => {
                const active = kind === seg.value;
                return (
                  <button
                    key={seg.value}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    onClick={() => setKind(seg.value)}
                    className={`flex-1 min-h-[34px] rounded-[9px] text-[13px] font-semibold transition-colors cursor-pointer ${
                      active
                        ? 'bg-[rgba(120,120,128,0.36)] text-[#fafafa]'
                        : 'text-[#acacac] active:opacity-70'
                    }`}
                  >
                    {seg.label}
                  </button>
                );
              })}
            </div>

            {kind === 'combo' ? (
              <div className="rounded-[16px] bg-[#262626] overflow-hidden">
                {SHORTCUT_MODIFIERS.map((mod) => {
                  const isOn = shortcutModifiers.includes(mod.id);
                  return (
                    <div
                      key={mod.id}
                      onClick={() => toggleModifier(mod.id, !isOn)}
                      className="relative min-h-[48px] px-4 py-2 flex items-center justify-between gap-3 cursor-pointer active:bg-[rgba(120,120,128,0.36)]"
                    >
                      <span className="text-[15px] font-normal text-[#fafafa]">{mod.label}</span>
                      <MobileSwitch
                        checked={isOn}
                        onChange={(next) => toggleModifier(mod.id, next)}
                        ariaLabel={mod.label}
                      />
                      <span className="pointer-events-none absolute bottom-0 left-4 right-0 h-px bg-white/[0.07]" />
                    </div>
                  );
                })}
                <button
                  type="button"
                  onClick={() => setPickingKey(true)}
                  className="w-full min-h-[48px] px-4 py-2 flex items-center justify-between gap-3 text-left active:bg-[rgba(120,120,128,0.36)] transition-colors cursor-pointer"
                >
                  <span className="text-[15px] font-normal text-[#fafafa]">
                    {t('mobileKeys.keyLabel', 'Key')}
                  </span>
                  <span className="inline-flex items-center gap-1.5 text-[15px] text-[#acacac]">
                    <span>{previewKeyLabel}</span>
                    <ChevronRight size={16} className="text-[#898989]" />
                  </span>
                </button>
              </div>
            ) : (
              <div>
                <div className="px-4 pt-1 pb-[6px] text-[13px] font-medium text-[#acacac]">
                  {t('mobileKeys.text', 'Text')}
                </div>
                <input
                  type="text"
                  value={macroText}
                  onChange={(e) => setMacroText(e.target.value)}
                  placeholder={t('mobileKeys.commandPlaceholder', 'e.g. pnpm build')}
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  className="w-full min-h-[48px] px-4 rounded-[16px] bg-[#262626] font-mono text-[16px] text-[#fafafa] placeholder:text-[#898989] focus:outline-none"
                />

                <div className="px-4 pt-4 pb-[6px] text-[13px] font-medium text-[#acacac]">
                  {t('mobileKeys.nameOnKey', 'Name on the key')}
                </div>
                <input
                  type="text"
                  value={macroLabel}
                  onChange={(e) => setMacroLabel(e.target.value)}
                  placeholder={
                    macroText.trim().slice(0, 12) ||
                    t('mobileKeys.labelPlaceholder', 'e.g. Build')
                  }
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  className="w-full min-h-[48px] px-4 rounded-[16px] bg-[#262626] text-[16px] text-[#fafafa] placeholder:text-[#898989] focus:outline-none"
                />

                <div className="mt-4 rounded-[16px] bg-[#262626] overflow-hidden">
                  <div
                    onClick={() => setMacroEnter((v) => !v)}
                    className="min-h-[48px] px-4 py-2 flex items-center justify-between gap-3 cursor-pointer active:bg-[rgba(120,120,128,0.36)]"
                  >
                    <span className="text-[15px] font-normal text-[#fafafa]">
                      {t('mobileKeys.pressEnter', 'Press Enter')}
                    </span>
                    <MobileSwitch
                      checked={macroEnter}
                      onChange={setMacroEnter}
                      ariaLabel={t('mobileKeys.pressEnter', 'Press Enter')}
                    />
                  </div>
                </div>
              </div>
            )}
          </div>
        </>
      )}
    </AnimatedBottomSheet>
  );
};

interface MobileRemoveKeySheetProps {
  target: CustomTerminalKey | null;
  onCancel: () => void;
  onConfirm: (id: string) => void;
}

export const MobileRemoveKeySheet: React.FC<MobileRemoveKeySheetProps> = ({
  target,
  onCancel,
  onConfirm,
}) => {
  const { t } = useTranslation();
  const lastTargetRef = useRef<CustomTerminalKey | null>(target);
  if (target) lastTargetRef.current = target;
  const displayTarget = target ?? lastTargetRef.current;

  return (
    <AnimatedBottomSheet open={Boolean(target)} onClose={onCancel} zIndexClass="z-[130]" maxWidthClass="sm:max-w-[380px]">
      {displayTarget && (
        <div className="px-4 pb-[calc(env(safe-area-inset-bottom)+16px)] space-y-3">
          <div className="text-center px-2">
            <h3 className="text-[17px] font-semibold text-[#fafafa]">
              {t('mobileKeys.removeKeyTitle', 'Remove custom shortcut?')}
            </h3>
            <p className="mt-1 text-[13px] text-[#acacac]">
              {t(
                'mobileKeys.removeKeyDesc',
                'Delete "{{label}}" from your mobile terminal key bar.',
                { label: displayTarget.label },
              )}
            </p>
          </div>
          <div className="rounded-[16px] bg-[#262626] overflow-hidden">
            <button
              type="button"
              onClick={() => onConfirm(displayTarget.id)}
              className="w-full min-h-[48px] px-4 flex items-center justify-center gap-2 text-[15px] font-semibold text-[#ff6568] active:bg-white/[0.06] border-b border-white/[0.07] cursor-pointer"
            >
              <Trash2 size={16} />
              <span>{t('common.delete', 'Delete')}</span>
            </button>
            <button
              type="button"
              onClick={onCancel}
              className="w-full min-h-[48px] px-4 flex items-center justify-center text-[15px] font-medium text-[#fafafa] active:bg-white/[0.06] cursor-pointer"
            >
              {t('common.cancel', 'Cancel')}
            </button>
          </div>
        </div>
      )}
    </AnimatedBottomSheet>
  );
};
