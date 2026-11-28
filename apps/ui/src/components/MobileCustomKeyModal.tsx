import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Command,
  SlidersHorizontal,
  Terminal as TerminalIcon,
  Trash2,
  X,
} from 'lucide-react';
import { useTranslation } from '../i18n';
import {
  COMBO_PICKER_GROUPS,
  type CustomTerminalKey,
  encodeKeyCombo,
  formatComboLabel,
} from '../utils/mobileTerminalKeys';

type Step = 'choose' | 'combo' | 'macro';

interface MobileCustomKeyModalProps {
  open: boolean;
  onClose: () => void;
  onAdd: (item: Omit<CustomTerminalKey, 'id'>) => void;
  onManageShortcuts?: () => void;
}

export const MobileCustomKeyModal: React.FC<MobileCustomKeyModalProps> = ({
  open,
  onClose,
  onAdd,
  onManageShortcuts,
}) => {
  const { t } = useTranslation();
  const [step, setStep] = useState<Step>('choose');

  // Combo step state
  const [ctrl, setCtrl] = useState(true);
  const [alt, setAlt] = useState(false);
  const [shift, setShift] = useState(false);
  const [charInput, setCharInput] = useState('');
  const [specialKey, setSpecialKey] = useState<{ id: string; displayLabel: string } | null>(null);
  const [moreOpen, setMoreOpen] = useState(false);

  // Macro step state
  const [macroLabel, setMacroLabel] = useState('');
  const [macroCommand, setMacroCommand] = useState('');
  const [pressEnter, setPressEnter] = useState(true);

  useEffect(() => {
    if (!open) return;
    setStep('choose');
    setCtrl(true);
    setAlt(false);
    setShift(false);
    setCharInput('');
    setSpecialKey(null);
    setMoreOpen(false);
    setMacroLabel('');
    setMacroCommand('');
    setPressEnter(true);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  const activeBaseKey = specialKey ? specialKey.id : charInput.trim().slice(-1);
  const activeBaseDisplay = specialKey
    ? specialKey.displayLabel
    : activeBaseKey
      ? activeBaseKey.toUpperCase()
      : '';

  const previewParts: string[] = [];
  if (ctrl) previewParts.push('Ctrl');
  if (alt) previewParts.push('Alt');
  if (shift) previewParts.push('Shift');
  if (activeBaseDisplay) previewParts.push(activeBaseDisplay);

  const canSubmitCombo = Boolean(activeBaseKey);
  const canSubmitMacro = macroCommand.trim().length > 0;

  const handleAddCombo = () => {
    if (!activeBaseKey) return;
    const bytes = encodeKeyCombo(activeBaseKey, { ctrl, alt, shift });
    if (!bytes) return;
    const label = formatComboLabel(activeBaseDisplay || activeBaseKey, { ctrl, alt, shift });
    onAdd({ kind: 'combo', label, bytes });
    onClose();
  };

  const handleAddMacro = () => {
    const cmd = macroCommand;
    if (!cmd.trim()) return;
    const label = macroLabel.trim() || cmd.trim().slice(0, 12);
    const bytes = pressEnter ? `${cmd}\r` : cmd;
    onAdd({ kind: 'macro', label, bytes, command: cmd, pressEnter });
    onClose();
  };

  return createPortal(
    <div
      className="fixed inset-0 z-[120] flex items-end sm:items-center justify-center bg-black/60 backdrop-blur-[2px]"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        onClick={(e) => e.stopPropagation()}
        className="w-full sm:max-w-[420px] max-h-[88dvh] flex flex-col rounded-t-2xl sm:rounded-2xl bg-[#171717] border border-white/[0.1] shadow-2xl overflow-hidden text-[#f0f0f0]"
      >
        {/* Drag handle on mobile */}
        <div className="sm:hidden flex justify-center pt-2.5 pb-1 shrink-0">
          <div className="w-9 h-1 rounded-full bg-white/[0.18]" />
        </div>

        {/* Header */}
        <div className="flex items-center justify-between px-4 py-3 border-b border-white/[0.07] shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            {step !== 'choose' && (
              <button
                type="button"
                onClick={() => setStep('choose')}
                aria-label={t('common.back', 'Back')}
                className="p-1 -ml-1 rounded-lg text-[#acacac] hover:text-[#f0f0f0] hover:bg-white/[0.07] cursor-pointer"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>
            )}
            <h3 className="text-[15px] font-semibold tracking-tight truncate">
              {step === 'choose' && t('mobileKeys.addShortcut', 'Add Shortcut')}
              {step === 'combo' && t('mobileKeys.shortcutCombo', 'Shortcut Combo')}
              {step === 'macro' && t('mobileKeys.textMacro', 'Text Macro')}
            </h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t('common.close', 'Close')}
            className="p-1.5 rounded-lg text-[#acacac] hover:text-[#f0f0f0] hover:bg-white/[0.07] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="overflow-y-auto px-4 py-4 pb-[max(1.25rem,env(safe-area-inset-bottom))] space-y-3">
          {step === 'choose' && (
            <div className="space-y-2">
              <button
                type="button"
                onClick={() => setStep('combo')}
                className="w-full flex items-center gap-3 px-3.5 py-3 rounded-xl bg-[#202020] hover:bg-[#262626] active:bg-[#2c2c2c] border border-white/[0.08] text-left transition-colors cursor-pointer"
              >
                <div className="w-9 h-9 rounded-lg bg-[#2a2a2a] border border-white/[0.08] flex items-center justify-center shrink-0 text-[#f0f0f0]">
                  <Command className="w-4 h-4" />
                </div>
                <div className="flex-1 min-w-0">
                  <div className="text-[13.5px] font-medium text-[#f0f0f0]">
                    {t('mobileKeys.shortcutCombo', 'Shortcut Combo')}
                  </div>
                  <div className="text-[12px] text-[#8a8a8a] mt-0.5">
                    {t('mobileKeys.shortcutComboDesc', 'Build Ctrl, Alt, and Shift key chords')}
                  </div>
                </div>
                <ChevronRight className="w-4 h-4 text-[#737373] shrink-0" />
              </button>

              <button
                type="button"
                onClick={() => setStep('macro')}
                className="w-full flex items-center gap-3 px-3.5 py-3 rounded-xl bg-[#202020] hover:bg-[#262626] active:bg-[#2c2c2c] border border-white/[0.08] text-left transition-colors cursor-pointer"
              >
                <div className="w-9 h-9 rounded-lg bg-[#2a2a2a] border border-white/[0.08] flex items-center justify-center shrink-0 text-[#f0f0f0]">
                  <TerminalIcon className="w-4 h-4" />
                </div>
                <div className="flex-1 min-w-0">
                  <div className="text-[13.5px] font-medium text-[#f0f0f0]">
                    {t('mobileKeys.textMacro', 'Text Macro')}
                  </div>
                  <div className="text-[12px] text-[#8a8a8a] mt-0.5">
                    {t('mobileKeys.textMacroDesc', 'Send custom text command')}
                  </div>
                </div>
                <ChevronRight className="w-4 h-4 text-[#737373] shrink-0" />
              </button>

              {onManageShortcuts && (
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onManageShortcuts();
                  }}
                  className="w-full flex items-center gap-3 px-3.5 py-3 rounded-xl bg-[#1c1c1c] hover:bg-[#242424] active:bg-[#2a2a2a] border border-white/[0.07] text-left transition-colors cursor-pointer"
                >
                  <div className="w-9 h-9 rounded-lg bg-[#262626] border border-white/[0.07] flex items-center justify-center shrink-0 text-[#acacac]">
                    <SlidersHorizontal className="w-4 h-4" />
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="text-[13.5px] font-medium text-[#f0f0f0]">
                      {t('mobileKeys.manageShortcuts', 'Manage Shortcuts')}
                    </div>
                    <div className="text-[12px] text-[#8a8a8a] mt-0.5">
                      {t('mobileKeys.manageShortcutsDesc', 'Reorder, hide, or reset terminal bar keys')}
                    </div>
                  </div>
                  <ChevronRight className="w-4 h-4 text-[#737373] shrink-0" />
                </button>
              )}
            </div>
          )}

          {step === 'combo' && (
            <div className="space-y-4">
              {/* Live 48px keycap preview */}
              <div className="min-h-[56px] rounded-xl bg-[#0f0f0f] border border-white/[0.08] px-3 py-2 flex items-center justify-center gap-1.5 flex-wrap">
                {previewParts.length > 0 ? (
                  previewParts.map((part, idx) => (
                    <React.Fragment key={`${part}-${idx}`}>
                      {idx > 0 && <span className="text-xs text-[#737373] font-mono">+</span>}
                      <span className="h-10 min-w-[40px] px-3 rounded-xl bg-[#262626] border border-white/[0.14] shadow-xs inline-flex items-center justify-center font-mono text-sm font-semibold text-[#f0f0f0]">
                        {part}
                      </span>
                    </React.Fragment>
                  ))
                ) : (
                  <span className="text-xs text-[#737373] font-mono">
                    {t('mobileKeys.pickKeyPrompt', 'Select modifiers and a key')}
                  </span>
                )}
              </div>

              {/* 3 Modifier pill toggles */}
              <div className="grid grid-cols-3 gap-2">
                {(
                  [
                    { key: 'ctrl', label: 'Ctrl', active: ctrl, toggle: () => setCtrl((v) => !v) },
                    { key: 'alt', label: 'Alt ⌥', active: alt, toggle: () => setAlt((v) => !v) },
                    { key: 'shift', label: 'Shift', active: shift, toggle: () => setShift((v) => !v) },
                  ] as const
                ).map((m) => (
                  <button
                    key={m.key}
                    type="button"
                    aria-pressed={m.active}
                    onClick={m.toggle}
                    className={`h-10 rounded-xl border font-mono text-xs font-medium transition-colors cursor-pointer ${
                      m.active
                        ? 'bg-[#f0f0f0] border-[#f0f0f0] text-[#0a0a0a]'
                        : 'bg-[#222222] border-white/[0.09] text-[#d4d4d4] hover:bg-[#2a2a2a]'
                    }`}
                  >
                    {m.label}
                  </button>
                ))}
              </div>

              {/* Single-character input */}
              <div className="space-y-1.5">
                <label className="block text-[11.5px] font-medium text-[#9a9a9a]">
                  {t('mobileKeys.keyCharacter', 'Key character')}
                </label>
                <input
                  type="text"
                  value={specialKey ? '' : charInput}
                  onChange={(e) => {
                    const v = e.target.value;
                    setSpecialKey(null);
                    setCharInput(v ? v.slice(-1) : '');
                  }}
                  placeholder={specialKey ? specialKey.displayLabel : 'A–Z, 0–9, /, @…'}
                  autoComplete="off"
                  autoCorrect="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  className="w-full h-11 rounded-xl bg-[#0f0f0f] border border-white/[0.1] focus:border-white/[0.28] px-3 text-center font-mono text-base text-[#f0f0f0] placeholder:text-[#666666] focus:outline-none"
                />
              </div>

              {/* Expandable More keys picker */}
              <div className="rounded-xl border border-white/[0.08] bg-[#1c1c1c] overflow-hidden">
                <button
                  type="button"
                  onClick={() => setMoreOpen((v) => !v)}
                  className="w-full flex items-center justify-between px-3.5 py-2.5 text-xs font-medium text-[#d4d4d4] hover:bg-white/[0.04] cursor-pointer"
                >
                  <span>{t('mobileKeys.moreKeys', 'More keys')}</span>
                  {moreOpen ? (
                    <ChevronUp className="w-4 h-4 text-[#8a8a8a]" />
                  ) : (
                    <ChevronDown className="w-4 h-4 text-[#8a8a8a]" />
                  )}
                </button>
                {moreOpen && (
                  <div className="px-3 pb-3 pt-1 space-y-3 border-t border-white/[0.06]">
                    {COMBO_PICKER_GROUPS.map((group) => (
                      <div key={group.id} className="space-y-1.5">
                        <div className="text-[10.5px] font-medium uppercase tracking-wider text-[#737373]">
                          {t(group.titleKey, group.defaultTitle)}
                        </div>
                        <div
                          className={`grid gap-1.5 ${
                            group.cols === 6 ? 'grid-cols-6' : 'grid-cols-4'
                          }`}
                        >
                          {group.keys.map((k) => {
                            const selected = specialKey?.id === k.id;
                            return (
                              <button
                                key={k.id}
                                type="button"
                                onClick={() => {
                                  setCharInput('');
                                  setSpecialKey(selected ? null : { id: k.id, displayLabel: k.displayLabel });
                                }}
                                className={`h-8 rounded-lg border font-mono text-[11.5px] font-medium transition-colors cursor-pointer ${
                                  selected
                                    ? 'bg-[#f0f0f0] border-[#f0f0f0] text-[#0a0a0a]'
                                    : 'bg-[#262626] border-white/[0.07] text-[#e5e5e5] hover:bg-[#303030]'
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
              </div>

              <button
                type="button"
                disabled={!canSubmitCombo}
                onClick={handleAddCombo}
                className="w-full h-10 rounded-xl bg-[#f0f0f0] hover:bg-white disabled:opacity-35 disabled:hover:bg-[#f0f0f0] text-[#0a0a0a] text-[13.5px] font-semibold transition-colors cursor-pointer"
              >
                {t('common.add', 'Add')}
              </button>
            </div>
          )}

          {step === 'macro' && (
            <div className="space-y-3.5">
              <div className="space-y-1.5">
                <label className="block text-[11.5px] font-medium text-[#9a9a9a]">
                  {t('mobileKeys.macroLabel', 'Label (optional)')}
                </label>
                <input
                  type="text"
                  value={macroLabel}
                  onChange={(e) => setMacroLabel(e.target.value)}
                  placeholder={t('mobileKeys.macroLabelPlaceholder', 'Auto from command')}
                  maxLength={24}
                  className="w-full h-10 rounded-xl bg-[#0f0f0f] border border-white/[0.1] focus:border-white/[0.28] px-3 text-sm text-[#f0f0f0] placeholder:text-[#666666] focus:outline-none"
                />
              </div>

              <div className="space-y-1.5">
                <label className="block text-[11.5px] font-medium text-[#9a9a9a]">
                  {t('mobileKeys.macroCommand', 'Command')}
                </label>
                <input
                  type="text"
                  value={macroCommand}
                  onChange={(e) => setMacroCommand(e.target.value)}
                  placeholder="git status"
                  autoComplete="off"
                  autoCorrect="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  className="w-full h-10 rounded-xl bg-[#0f0f0f] border border-white/[0.1] focus:border-white/[0.28] px-3 font-mono text-sm text-[#f0f0f0] placeholder:text-[#666666] focus:outline-none"
                />
              </div>

              <div className="flex items-center justify-between px-3.5 py-2.5 rounded-xl bg-[#1e1e1e] border border-white/[0.07]">
                <div>
                  <div className="text-[13px] font-medium text-[#f0f0f0]">
                    {t('mobileKeys.pressEnter', 'Press Enter')}
                  </div>
                  <div className="text-[11.5px] text-[#8a8a8a]">
                    {t('mobileKeys.pressEnterDesc', 'Automatically submit after inserting text')}
                  </div>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={pressEnter}
                  onClick={() => setPressEnter((v) => !v)}
                  className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border transition-colors cursor-pointer ${
                    pressEnter
                      ? 'bg-[#f0f0f0] border-[#f0f0f0]'
                      : 'bg-[#2a2a2a] border-white/[0.12]'
                  }`}
                >
                  <span
                    className={`inline-block h-4 w-4 rounded-full transition-transform ${
                      pressEnter ? 'translate-x-5.5 bg-[#0a0a0a]' : 'translate-x-1 bg-[#a3a3a3]'
                    }`}
                  />
                </button>
              </div>

              <button
                type="button"
                disabled={!canSubmitMacro}
                onClick={handleAddMacro}
                className="w-full h-10 rounded-xl bg-[#f0f0f0] hover:bg-white disabled:opacity-35 disabled:hover:bg-[#f0f0f0] text-[#0a0a0a] text-[13.5px] font-semibold transition-colors cursor-pointer"
              >
                {t('mobileKeys.addShortcut', 'Add Shortcut')}
              </button>
            </div>
          )}
        </div>
      </div>
    </div>,
    document.body,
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

  useEffect(() => {
    if (!target) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCancel();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [target, onCancel]);

  if (!target) return null;

  return createPortal(
    <div
      className="fixed inset-0 z-[125] flex items-end sm:items-center justify-center bg-black/60 backdrop-blur-[2px]"
      onClick={onCancel}
    >
      <div
        role="dialog"
        aria-modal="true"
        onClick={(e) => e.stopPropagation()}
        className="w-full sm:max-w-[360px] rounded-t-2xl sm:rounded-2xl bg-[#171717] border border-white/[0.1] shadow-2xl p-4 pb-[max(1.25rem,env(safe-area-inset-bottom))] space-y-3 text-[#f0f0f0]"
      >
        <div className="sm:hidden flex justify-center -mt-1 pb-1">
          <div className="w-9 h-1 rounded-full bg-white/[0.18]" />
        </div>
        <div className="space-y-1">
          <div className="text-[15px] font-semibold">
            {t('mobileKeys.removeTitle', 'Remove shortcut?')}
          </div>
          <div className="text-xs text-[#9a9a9a]">
            {t('mobileKeys.removeDesc', 'Remove "{{label}}" from your mobile terminal bar.', {
              label: target.label,
            })}
          </div>
        </div>
        <div className="flex flex-col sm:flex-row-reverse gap-2 pt-1">
          <button
            type="button"
            onClick={() => onConfirm(target.id)}
            className="w-full sm:w-auto flex-1 h-10 rounded-xl bg-red-500/20 hover:bg-red-500/30 border border-red-500/40 text-red-300 text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer"
          >
            <Trash2 className="w-3.5 h-3.5" />
            <span>{t('common.remove', 'Remove')}</span>
          </button>
          <button
            type="button"
            onClick={onCancel}
            className="w-full sm:w-auto flex-1 h-10 rounded-xl bg-[#262626] hover:bg-[#303030] border border-white/[0.08] text-[#e5e5e5] text-xs font-medium cursor-pointer"
          >
            {t('common.cancel', 'Cancel')}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
};
