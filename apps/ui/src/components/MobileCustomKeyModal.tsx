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
const AnimatedBottomSheet: React.FC<{
  open: boolean;
  onClose: () => void;
  zIndexClass?: string;
  maxWidthClass?: string;
  children: React.ReactNode;
}> = ({
  open,
  onClose,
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

type Step = 'choose-type' | 'shortcut-combo' | 'special-keys' | 'text-macro';

type ShortcutModId = 'ctrl' | 'alt' | 'shift';

const SHORTCUT_MODIFIERS: readonly { id: ShortcutModId; label: string; glyph?: string }[] = [
  { id: 'ctrl', label: 'Ctrl' },
  { id: 'alt', label: 'Alt', glyph: '⌥' },
  { id: 'shift', label: 'Shift' },
];

const SPECIAL_KEY_BY_ID = new Map<string, { id: string; label: string; displayLabel: string }>(
  COMBO_PICKER_GROUPS.flatMap((g) => g.keys.map((k) => [k.id, k] as const)),
);

interface MobileCustomKeyModalProps {
  open: boolean;
  onClose: () => void;
  onAdd: (item: Omit<CustomTerminalKey, 'id'>) => void;
  onManageShortcuts?: () => void;
  smartRail?: { enabled: boolean; onChange: (enabled: boolean) => void };
}

export const MobileCustomKeyModal: React.FC<MobileCustomKeyModalProps> = ({
  open,
  onClose,
  onAdd,
  onManageShortcuts,
  smartRail,
}) => {
  const { t } = useTranslation();
  const [step, setStep] = useState<Step>('choose-type');

  // Shortcut Combo draft (matches reference: defaults to Ctrl + C)
  const [shortcutKey, setShortcutKey] = useState('c');
  const [shortcutModifiers, setShortcutModifiers] = useState<ShortcutModId[]>(['ctrl']);

  // Text Macro draft
  const [macroLabel, setMacroLabel] = useState('');
  const [macroText, setMacroText] = useState('');
  const [macroEnter, setMacroEnter] = useState(true);

  useEffect(() => {
    if (!open) return;
    setStep('choose-type');
    setShortcutKey('c');
    setShortcutModifiers(['ctrl']);
    setMacroLabel('');
    setMacroText('');
    setMacroEnter(true);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  const orderedActiveModifiers = useMemo(
    () => SHORTCUT_MODIFIERS.filter((m) => shortcutModifiers.includes(m.id)),
    [shortcutModifiers],
  );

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

  const toggleModifier = (mod: ShortcutModId) => {
    setShortcutModifiers((cur) =>
      cur.includes(mod) ? cur.filter((x) => x !== mod) : [...cur, mod],
    );
  };

  const handleShortcutSave = () => {
    if (!shortcutKey || !shortcutBytes) return;
    const label = formatComboLabel(previewKeyLabel || shortcutKey, {
      ctrl: shortcutModifiers.includes('ctrl'),
      alt: shortcutModifiers.includes('alt'),
      shift: shortcutModifiers.includes('shift'),
    });
    onAdd({ kind: 'combo', label, bytes: shortcutBytes });
    onClose();
  };

  const handleMacroSave = () => {
    const text = macroText;
    const label = macroLabel.trim() || text.trim().slice(0, 12);
    if (!label || !text.trim()) return;
    const bytes = macroEnter ? `${text}\r` : text;
    onAdd({ kind: 'macro', label, bytes, command: text, pressEnter: macroEnter });
    onClose();
  };

  const showBack = step !== 'choose-type';
  const handleBack = () => {
    if (step === 'special-keys') {
      setStep('shortcut-combo');
    } else {
      setStep('choose-type');
    }
  };

  const specialSelected = SPECIAL_KEY_BY_ID.get(shortcutKey);

  return (
    <AnimatedBottomSheet open={open} onClose={onClose} zIndexClass="z-[120]">
        {/* Header: Back (30x30) | Centered 15px semibold title | 30px spacer (no border, no X) */}
        <div className="flex items-center px-4 pb-2 pt-1 shrink-0">
          {showBack ? (
            <button
              type="button"
              onClick={handleBack}
              aria-label={t('common.back', 'Back')}
              className="w-[30px] h-[30px] rounded-[12px] inline-flex items-center justify-center text-[#acacac] active:bg-white/[0.07] cursor-pointer"
            >
              <ChevronLeft size={18} />
            </button>
          ) : (
            <div className="w-[30px]" />
          )}
          <h3 className="flex-1 text-center text-[15px] font-semibold text-[#fafafa] truncate">
            {step === 'choose-type' && t('mobileKeys.addShortcut', 'Add Shortcut')}
            {step === 'shortcut-combo' && t('mobileKeys.shortcutCombo', 'Shortcut Combo')}
            {step === 'special-keys' && t('mobileKeys.pickKey', 'Pick a key')}
            {step === 'text-macro' && t('mobileKeys.textMacro', 'Text Macro')}
          </h3>
          <div className="w-[30px]" />
        </div>

        {/* Body */}
        <div className="overflow-y-auto px-4 pb-[max(1.25rem,env(safe-area-inset-bottom))]">
          {/* Step 1: Choose Type (iOS-style grouped ListGroup) */}
          {step === 'choose-type' && (
            <div className="rounded-[16px] bg-[#262626] overflow-hidden divide-y divide-white/[0.07]">
              <button
                type="button"
                onClick={() => setStep('shortcut-combo')}
                className="w-full flex items-center justify-between gap-3 px-4 py-3.5 text-left active:bg-white/[0.05] transition-colors cursor-pointer"
              >
                <div className="min-w-0">
                  <div className="text-[14px] font-medium text-[#fafafa]">
                    {t('mobileKeys.shortcutCombo', 'Shortcut Combo')}
                  </div>
                  <div className="text-[12px] text-[#898989] mt-0.5">
                    {t('mobileKeys.shortcutComboDesc', 'Build Ctrl, Alt, and Shift key chords')}
                  </div>
                </div>
                <ChevronRight size={16} className="text-[#898989] shrink-0" />
              </button>

              <button
                type="button"
                onClick={() => setStep('text-macro')}
                className="w-full flex items-center justify-between gap-3 px-4 py-3.5 text-left active:bg-white/[0.05] transition-colors cursor-pointer"
              >
                <div className="min-w-0">
                  <div className="text-[14px] font-medium text-[#fafafa]">
                    {t('mobileKeys.textMacro', 'Text Macro')}
                  </div>
                  <div className="text-[12px] text-[#898989] mt-0.5">
                    {t('mobileKeys.textMacroDesc', 'Send custom text command')}
                  </div>
                </div>
                <ChevronRight size={16} className="text-[#898989] shrink-0" />
              </button>

              {onManageShortcuts && (
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onManageShortcuts();
                  }}
                  className="w-full flex items-center justify-between gap-3 px-4 py-3.5 text-left active:bg-white/[0.05] transition-colors cursor-pointer"
                >
                  <div className="min-w-0">
                    <div className="text-[14px] font-medium text-[#fafafa]">
                      {t('mobileKeys.manageShortcuts', 'Manage Shortcuts')}
                    </div>
                    <div className="text-[12px] text-[#898989] mt-0.5">
                      {t('mobileKeys.manageShortcutsDesc', 'Show, hide, or reorder shortcut keys')}
                    </div>
                  </div>
                  <ChevronRight size={16} className="text-[#898989] shrink-0" />
                </button>
              )}
            </div>
          )}

          {step === 'choose-type' && smartRail && (
            <div className="mt-3 rounded-[16px] bg-[#262626] overflow-hidden">
              <div className="flex items-center justify-between gap-3 px-4 py-3.5">
                <div className="min-w-0">
                  <div className="text-[14px] font-medium text-[#fafafa]">
                    {t('mobileKeys.smartRailTitle', 'Smart rail')}
                  </div>
                  <div className="text-[12px] text-[#898989] mt-0.5">
                    {t('mobileKeys.smartRailDesc', 'Shows keys for what your agent is doing')}
                  </div>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={smartRail.enabled}
                  aria-label={t('mobileKeys.smartRailTitle', 'Smart rail')}
                  onClick={() => smartRail.onChange(!smartRail.enabled)}
                  className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors cursor-pointer ${
                    smartRail.enabled ? 'bg-[#3276f2]' : 'bg-[rgba(120,120,128,0.36)]'
                  }`}
                >
                  <span
                    className={`inline-block h-5 w-5 rounded-full bg-white shadow-xs transition-transform ${
                      smartRail.enabled ? 'translate-x-5.5' : 'translate-x-0.5'
                    }`}
                  />
                </button>
              </div>
            </div>
          )}

          {/* Step 2: Shortcut Combo */}
          {step === 'shortcut-combo' && (
            <div className="pt-2">
              {/* Live Keycap Preview (no outer card, centered 48px keycaps) */}
              <div className="flex items-center justify-center flex-wrap gap-2 py-5">
                {orderedActiveModifiers.map((mod, idx) => (
                  <React.Fragment key={mod.id}>
                    {idx > 0 && <span className="text-[16px] text-[#898989]">+</span>}
                    <span className="h-12 px-3 rounded-[12px] bg-[#262626] border border-white/[0.07] inline-flex items-center justify-center font-mono text-[14px] font-semibold text-[#acacac]">
                      {mod.label}
                    </span>
                  </React.Fragment>
                ))}
                {orderedActiveModifiers.length > 0 && (
                  <span className="text-[16px] text-[#898989]">+</span>
                )}
                <span
                  className={`min-w-[48px] h-12 px-3 rounded-[12px] bg-[#262626] border inline-flex items-center justify-center font-mono text-[17px] font-semibold ${
                    shortcutBytes
                      ? 'border-white/[0.07] text-[#fafafa]'
                      : 'border-[#eab308] text-[#eab308]'
                  }`}
                >
                  {previewKeyLabel}
                </span>
              </div>

              {/* Modifiers Section (40px pill chips) */}
              <div className="mt-3">
                <div className="text-[11px] uppercase tracking-[0.8px] text-[#898989] mb-2 pl-0.5">
                  {t('mobileKeys.modifiers', 'Modifiers')}
                </div>
                <div className="flex items-center gap-2">
                  {SHORTCUT_MODIFIERS.map((mod) => {
                    const selected = shortcutModifiers.includes(mod.id);
                    return (
                      <button
                        key={mod.id}
                        type="button"
                        aria-pressed={selected}
                        onClick={() => toggleModifier(mod.id)}
                        className={`flex-1 h-10 rounded-full inline-flex items-center justify-center gap-1 transition-colors cursor-pointer ${
                          selected
                            ? 'bg-[#fafafa]'
                            : 'bg-[#262626] active:bg-white/[0.07]'
                        }`}
                      >
                        <span
                          className={`text-[14px] font-medium ${
                            selected ? 'text-[#0a0a0a]' : 'text-[#acacac]'
                          }`}
                        >
                          {mod.label}
                        </span>
                        {mod.glyph && (
                          <span
                            className={`font-mono text-[13px] ${
                              selected ? 'text-[#0a0a0a]/50' : 'text-[#898989]'
                            }`}
                          >
                            {mod.glyph}
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Key Input Section (56px centered 22px mono input + underlined More keys link) */}
              <div className="mt-3">
                <div className="text-[11px] uppercase tracking-[0.8px] text-[#898989] mb-2 pl-0.5">
                  {t('mobileKeys.key', 'Key')}
                </div>
                <input
                  type="text"
                  value={shortcutKey.length === 1 ? shortcutKey.toUpperCase() : ''}
                  onChange={(e) => {
                    const v = e.target.value;
                    if (v === '') {
                      setShortcutKey('');
                      return;
                    }
                    const ch = v.slice(-1);
                    if (ch) setShortcutKey(ch.toLowerCase());
                  }}
                  placeholder={specialSelected?.displayLabel ?? 'C'}
                  maxLength={2}
                  autoComplete="off"
                  autoCorrect="off"
                  autoCapitalize="characters"
                  spellCheck={false}
                  className="w-full h-14 rounded-[12px] bg-[#1f1f1f] border border-[#737373] focus:border-[#3276f2] focus:ring-1 focus:ring-[#3276f2] px-3 text-center font-mono text-[22px] font-semibold text-[#fafafa] placeholder:text-[#898989] focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() => setStep('special-keys')}
                  className="w-full py-2 text-center text-[13px] text-[#acacac] underline active:opacity-60 cursor-pointer"
                >
                  {t('mobileKeys.moreKeys', 'More keys')}
                </button>
              </div>

              {/* Primary Add Button */}
              <button
                type="button"
                disabled={!shortcutBytes}
                onClick={handleShortcutSave}
                className={`w-full mt-3 py-3 rounded-[12px] text-[15px] font-semibold transition-opacity active:opacity-75 cursor-pointer ${
                  shortcutBytes
                    ? 'bg-[#fafafa] text-[#0a0a0a]'
                    : 'bg-white/[0.07] text-[#898989] cursor-not-allowed'
                }`}
              >
                {t('common.add', 'Add')}
              </button>
            </div>
          )}

          {/* Step 3: Special Keys ("Pick a key" — dedicated view, 4/4/6 grids, 40px cells) */}
          {step === 'special-keys' && (
            <div className="pt-1 pb-3 space-y-3">
              {COMBO_PICKER_GROUPS.map((group) => (
                <div key={group.id} className="space-y-1">
                  <div className="text-[11px] uppercase tracking-[0.8px] text-[#898989] pl-0.5 mb-1">
                    {t(group.titleKey, group.defaultTitle)}
                  </div>
                  <div
                    className={`grid gap-1 ${
                      group.cols === 6 ? 'grid-cols-6' : 'grid-cols-4'
                    }`}
                  >
                    {group.keys.map((k) => {
                      const selected = shortcutKey === k.id;
                      return (
                        <button
                          key={k.id}
                          type="button"
                          onClick={() => {
                            setShortcutKey(k.id);
                            setStep('shortcut-combo');
                          }}
                          className={`h-10 rounded-[12px] font-mono text-[13px] font-semibold transition-colors cursor-pointer ${
                            selected
                              ? 'bg-[#fafafa] text-[#0a0a0a]'
                              : 'bg-[#262626] text-[#fafafa] active:bg-white/[0.07]'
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
          )}

          {/* Step 4: Text Macro (single #262626 rounded-[16px] group card) */}
          {step === 'text-macro' && (
            <div className="rounded-[16px] bg-[#262626] p-3 space-y-2">
              <label className="block text-[13px] font-medium text-[#acacac]">
                {t('mobileKeys.macroLabel', 'Label')}
              </label>
              <input
                type="text"
                value={macroLabel}
                onChange={(e) => setMacroLabel(e.target.value)}
                placeholder={t('mobileKeys.labelPlaceholder', 'e.g. Build')}
                maxLength={24}
                autoComplete="off"
                autoCorrect="off"
                autoCapitalize="none"
                className="w-full h-11 rounded-[12px] bg-[#1f1f1f] border border-[#737373] focus:border-[#3276f2] focus:ring-1 focus:ring-[#3276f2] px-3 text-[16px] text-[#fafafa] placeholder:text-[#898989] focus:outline-none"
              />

              <label className="block text-[13px] font-medium text-[#acacac] pt-1">
                {t('mobileKeys.macroCommand', 'Command')}
              </label>
              <input
                type="text"
                value={macroText}
                onChange={(e) => setMacroText(e.target.value)}
                placeholder={t('mobileKeys.commandPlaceholder', 'e.g. pnpm build')}
                autoComplete="off"
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                className="w-full h-11 rounded-[12px] bg-[#1f1f1f] border border-[#737373] focus:border-[#3276f2] focus:ring-1 focus:ring-[#3276f2] px-3 font-mono text-[16px] text-[#fafafa] placeholder:text-[#898989] focus:outline-none"
              />

              <div className="flex items-center justify-between py-1">
                <span className="text-[14px] text-[#fafafa]">
                  {t('mobileKeys.pressEnter', 'Press Enter')}
                </span>
                <button
                  type="button"
                  role="switch"
                  aria-checked={macroEnter}
                  aria-label={t('mobileKeys.pressEnter', 'Press Enter')}
                  onClick={() => setMacroEnter((v) => !v)}
                  className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors cursor-pointer ${
                    macroEnter ? 'bg-[#3276f2]' : 'bg-[rgba(120,120,128,0.36)]'
                  }`}
                >
                  <span
                    className={`inline-block h-5 w-5 rounded-full bg-white shadow-xs transition-transform ${
                      macroEnter ? 'translate-x-5.5' : 'translate-x-0.5'
                    }`}
                  />
                </button>
              </div>

              <button
                type="button"
                disabled={!macroText.trim()}
                onClick={handleMacroSave}
                className={`w-full mt-2 py-3 rounded-[12px] text-[15px] font-semibold transition-opacity active:opacity-75 cursor-pointer ${
                  macroText.trim()
                    ? 'bg-[#fafafa] text-[#0a0a0a]'
                    : 'bg-white/[0.07] text-[#898989] cursor-not-allowed'
                }`}
              >
                {t('mobileKeys.addShortcut', 'Add Shortcut')}
              </button>
            </div>
          )}
        </div>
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

  useEffect(() => {
    if (!target) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCancel();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [target, onCancel]);

  return (
    <AnimatedBottomSheet
      open={Boolean(target)}
      onClose={onCancel}
      zIndexClass="z-[125]"
      maxWidthClass="sm:max-w-[360px]"
    >
      <div className="px-4 pt-2 pb-[max(1.25rem,env(safe-area-inset-bottom))] space-y-3">
        <div className="space-y-1 text-center">
          <div className="text-[15px] font-semibold">
            {t('mobileKeys.removeTitle', 'Remove shortcut?')}
          </div>
          <div className="text-[13px] text-[#898989]">
            {t('mobileKeys.removeDesc', 'Remove "{{label}}" from your mobile terminal bar.', {
              label: displayTarget?.label ?? '',
            })}
          </div>
        </div>
        <div className="flex flex-col sm:flex-row-reverse gap-2 pt-1">
          <button
            type="button"
            onClick={() => {
              if (displayTarget) onConfirm(displayTarget.id);
            }}
            className="w-full sm:w-auto flex-1 py-3 rounded-[12px] bg-[#ff6568]/15 active:opacity-75 text-[#ff6568] text-[15px] font-semibold flex items-center justify-center gap-1.5 cursor-pointer"
          >
            <Trash2 size={15} />
            <span>{t('common.remove', 'Remove')}</span>
          </button>
          <button
            type="button"
            onClick={onCancel}
            className="w-full sm:w-auto flex-1 py-3 rounded-[12px] bg-[#262626] active:opacity-75 text-[#fafafa] text-[15px] font-medium cursor-pointer"
          >
            {t('common.cancel', 'Cancel')}
          </button>
        </div>
      </div>
    </AnimatedBottomSheet>
  );
};
