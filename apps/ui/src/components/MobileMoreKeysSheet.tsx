import {RetainedOverlay} from './overlays/RadixOverlays';
import React, { useRef } from 'react';
import { ClipboardPaste, Image, Monitor, Paperclip, Plus } from 'lucide-react';
import { useTranslation } from '../i18n';
import {
  type BuiltinTerminalKey,
  COMBO_PICKER_GROUPS,
  type CustomTerminalKey,
  encodeKeyCombo,
} from '../utils/mobileTerminalKeys';
import { AnimatedBottomSheet, MobileSwitch } from './MobileCustomKeyModal';

/** Built-in keys already pinned on the phone's main key row, omitted from the More keys sheet. */
export const MAIN_ROW_BUILTIN_IDS: ReadonlySet<string> = new Set([
  'esc',
  'tab',
  'up',
  'down',
  'left',
  'right',
  'backspace',
]);

const EXTRA_SPECIAL_KEY_IDS: ReadonlySet<string> = new Set([
  'Home',
  'End',
  'PageUp',
  'PageDown',
  'Insert',
  'F1',
  'F2',
  'F3',
  'F4',
  'F5',
  'F6',
  'F7',
  'F8',
  'F9',
  'F10',
  'F11',
  'F12',
]);

const EXTRA_SPECIAL_KEYS = COMBO_PICKER_GROUPS.flatMap((g) => g.keys).filter((k) =>
  EXTRA_SPECIAL_KEY_IDS.has(k.id),
);

function getShortcutName(
  t: (key: string, defaultEnglish: string) => string,
  id: string,
): string | null {
  switch (id) {
    case 'ctrl-c':
      return t('mobileMoreKeys.interrupt', 'Interrupt');
    case 'ctrl-d':
      return t('mobileMoreKeys.endOfInput', 'End of input');
    case 'ctrl-l':
      return t('mobileMoreKeys.clearScreen', 'Clear screen');
    case 'ctrl-z':
      return t('mobileMoreKeys.suspend', 'Suspend');
    case 'ctrl-r':
      return t('mobileMoreKeys.searchHistory', 'Search history');
    case 'ctrl-a':
      return t('mobileMoreKeys.lineStart', 'Start of line');
    case 'ctrl-e':
      return t('mobileMoreKeys.lineEnd', 'End of line');
    case 'ctrl-w':
      return t('mobileMoreKeys.deleteWord', 'Delete word');
    case 'ctrl-u':
      return t('mobileMoreKeys.deleteLine', 'Delete to line start');
    default:
      return null;
  }
}

interface MobileMoreKeysSheetProps {
  open: boolean;
  onClose: () => void;
  canSend: boolean;
  canPaste: boolean;
  isAttaching: boolean;
  phoneDisplay: boolean;
  builtInKeys: readonly BuiltinTerminalKey[];
  customKeys: readonly CustomTerminalKey[];
  onPaste: () => void;
  onAttachImage: () => void;
  onAttachFile: () => void;
  onToggleDisplay: () => void;
  onBuiltInKey: (key: BuiltinTerminalKey) => void;
  onSpecialKey: (id: string) => void;
  onCustomKey: (key: CustomTerminalKey) => void;
  onDeleteCustomKey: (key: CustomTerminalKey) => void;
  onAddCustomKey: () => void;
}

export const MobileMoreKeysSheet: React.FC<MobileMoreKeysSheetProps> = ({
  open,
  onClose,
  canSend,
  canPaste,
  isAttaching,
  phoneDisplay,
  builtInKeys,
  customKeys,
  onPaste,
  onAttachImage,
  onAttachFile,
  onToggleDisplay,
  onBuiltInKey,
  onSpecialKey,
  onCustomKey,
  onDeleteCustomKey,
  onAddCustomKey,
}) => {
  const { t } = useTranslation();
  const afterCloseRef = useRef<(() => void) | null>(null);
  const longPressTimerRef = useRef<number | null>(null);
  const longPressedRef = useRef(false);

  const closeThen = (action: () => void) => {
    afterCloseRef.current = action;
    onClose();
  };

  const clearLongPress = () => {
    if (longPressTimerRef.current !== null) {
      window.clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
  };

  const sheetKeys = builtInKeys.filter((k) => !MAIN_ROW_BUILTIN_IDS.has(k.id));
  const namedShortcuts = sheetKeys.flatMap((k) => {
    const name = getShortcutName(t, k.id);
    return name === null ? [] : [{ key: k, name }];
  });
  const gridBuiltInKeys = sheetKeys.filter((k) => getShortcutName(t, k.id) === null);

  return (
    <RetainedOverlay>{(open) && <AnimatedBottomSheet
      open={open}
      onClose={onClose}
      onAfterClose={() => {
        const run = afterCloseRef.current;
        afterCloseRef.current = null;
        run?.();
      }}
      zIndexClass="z-[120]"
    >
      {/* SheetHeader: 52px height, centered 16px semibold "More keys" */}
      <div className="h-[52px] flex items-center justify-center px-1 shrink-0">
        <h3 className="text-[16px] font-semibold text-[#fafafa] text-center">
          {t('mobileMoreKeys.title', 'More keys')}
        </h3>
      </div>

      <div className="flex-1 overflow-y-auto px-4 pb-[calc(env(safe-area-inset-bottom)+16px)]">
        {/* Group 1: Paste, Photo, File, Desktop width (24px leading icon slot, 52px separator inset) */}
        <div className="rounded-[16px] bg-[#262626] overflow-hidden">
          {canPaste && (
            <button
              type="button"
              disabled={!canSend}
              onClick={() => closeThen(onPaste)}
              className="relative w-full min-h-[48px] px-4 py-2 flex items-center gap-3 text-left active:bg-[rgba(120,120,128,0.36)] disabled:opacity-40 transition-colors cursor-pointer"
            >
              <span className="w-6 flex items-center justify-center shrink-0">
                <ClipboardPaste size={16} className="text-[#acacac]" />
              </span>
              <span className="flex-1 text-[15px] text-[#fafafa]">
                {t('mobileMoreKeys.paste', 'Paste')}
              </span>
              <span className="pointer-events-none absolute bottom-0 left-[52px] right-0 h-px bg-white/[0.07]" />
            </button>
          )}

          <button
            type="button"
            disabled={!canSend || isAttaching}
            onClick={() => closeThen(onAttachImage)}
            className="relative w-full min-h-[48px] px-4 py-2 flex items-center gap-3 text-left active:bg-[rgba(120,120,128,0.36)] disabled:opacity-40 transition-colors cursor-pointer"
          >
            <span className="w-6 flex items-center justify-center shrink-0">
              <Image size={16} className="text-[#acacac]" />
            </span>
            <span className="flex-1 text-[15px] text-[#fafafa]">
              {isAttaching
                ? t('mobileMoreKeys.uploading', 'Uploading…')
                : t('mobileMoreKeys.photo', 'Photo')}
            </span>
            <span className="pointer-events-none absolute bottom-0 left-[52px] right-0 h-px bg-white/[0.07]" />
          </button>

          <button
            type="button"
            disabled={!canSend || isAttaching}
            onClick={() => closeThen(onAttachFile)}
            className="relative w-full min-h-[48px] px-4 py-2 flex items-center gap-3 text-left active:bg-[rgba(120,120,128,0.36)] disabled:opacity-40 transition-colors cursor-pointer"
          >
            <span className="w-6 flex items-center justify-center shrink-0">
              <Paperclip size={16} className="text-[#acacac]" />
            </span>
            <span className="flex-1 text-[15px] text-[#fafafa]">
              {t('mobileMoreKeys.file', 'File')}
            </span>
            <span className="pointer-events-none absolute bottom-0 left-[52px] right-0 h-px bg-white/[0.07]" />
          </button>

          <div
            onClick={() => {
              if (canSend) onToggleDisplay();
            }}
            className={`w-full min-h-[48px] px-4 py-2 flex items-center gap-3 cursor-pointer ${
              !canSend ? 'opacity-40 pointer-events-none' : 'active:bg-[rgba(120,120,128,0.36)]'
            }`}
          >
            <span className="w-6 flex items-center justify-center shrink-0">
              <Monitor size={16} className="text-[#acacac]" />
            </span>
            <span className="flex-1 text-[15px] text-[#fafafa]">
              {t('mobileMoreKeys.desktopWidth', 'Desktop width')}
            </span>
            <MobileSwitch
              checked={!phoneDisplay}
              disabled={!canSend}
              onChange={() => onToggleDisplay()}
              ariaLabel={t('mobileMoreKeys.desktopWidth', 'Desktop width')}
            />
          </div>
        </div>

        {/* Group 2: Named Ctrl Shortcuts (13px sentence-case SectionHeader, 16px inset separators) */}
        {namedShortcuts.length > 0 && (
          <div>
            <div className="px-4 pt-4 pb-[6px] text-[13px] font-medium text-[#acacac]">
              {t('mobileMoreKeys.shortcuts', 'Shortcuts')}
            </div>
            <div className="rounded-[16px] bg-[#262626] overflow-hidden">
              {namedShortcuts.map(({ key: shortcut, name }, idx) => (
                <button
                  key={shortcut.id}
                  type="button"
                  disabled={!canSend}
                  onClick={() => {
                    onBuiltInKey(shortcut);
                    onClose();
                  }}
                  className="relative w-full min-h-[48px] px-4 py-2 flex items-center justify-between gap-3 text-left active:bg-[rgba(120,120,128,0.36)] disabled:opacity-40 transition-colors cursor-pointer"
                >
                  <span className="text-[15px] text-[#fafafa]">{name}</span>
                  <span className="text-[15px] text-[#acacac]">
                    {shortcut.label.replace('Ctrl+', '⌃')}
                  </span>
                  {idx < namedShortcuts.length - 1 && (
                    <span className="pointer-events-none absolute bottom-0 left-4 right-0 h-px bg-white/[0.07]" />
                  )}
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Group 3: Keys grid */}
        <div>
          <div className="px-4 pt-4 pb-[6px] text-[13px] font-medium text-[#acacac]">
            {t('mobileMoreKeys.keys', 'Keys')}
          </div>
          <div className="flex flex-wrap gap-2">
            {gridBuiltInKeys.map((k) => (
              <button
                key={k.id}
                type="button"
                disabled={!canSend}
                onClick={() => {
                  onBuiltInKey(k);
                  onClose();
                }}
                className="h-8 min-w-[34px] px-[9px] rounded-[12px] bg-[#262626] active:opacity-70 disabled:opacity-40 font-mono text-[13px] font-medium text-[#fafafa] inline-flex items-center justify-center select-none cursor-pointer"
              >
                {k.id === 'shift-tab' ? '⇧Tab' : k.label}
              </button>
            ))}
            {EXTRA_SPECIAL_KEYS.map((k) => (
              <button
                key={k.id}
                type="button"
                disabled={!canSend}
                onClick={() => {
                  onSpecialKey(k.id);
                  onClose();
                }}
                className="h-8 min-w-[34px] px-[9px] rounded-[12px] bg-[#262626] active:opacity-70 disabled:opacity-40 font-mono text-[13px] font-medium text-[#fafafa] inline-flex items-center justify-center select-none cursor-pointer"
              >
                {k.label}
              </button>
            ))}
          </div>
        </div>

        {/* Group 4: Your keys + ghost "+ Add" */}
        <div>
          <div className="px-4 pt-4 pb-[6px] text-[13px] font-medium text-[#acacac]">
            {t('mobileMoreKeys.yourKeys', 'Your keys')}
          </div>
          <div className="flex flex-wrap gap-2">
            {customKeys.map((custom) => (
              <button
                key={custom.id}
                type="button"
                disabled={!canSend}
                onPointerDown={() => {
                  clearLongPress();
                  longPressedRef.current = false;
                  longPressTimerRef.current = window.setTimeout(() => {
                    longPressedRef.current = true;
                    closeThen(() => onDeleteCustomKey(custom));
                  }, 400);
                }}
                onPointerUp={clearLongPress}
                onPointerCancel={clearLongPress}
                onPointerLeave={clearLongPress}
                onContextMenu={(e) => {
                  e.preventDefault();
                  closeThen(() => onDeleteCustomKey(custom));
                }}
                onClick={() => {
                  if (longPressedRef.current) {
                    longPressedRef.current = false;
                    return;
                  }
                  onCustomKey(custom);
                  onClose();
                }}
                className="h-8 min-w-[34px] px-[9px] rounded-[12px] bg-[#262626] border border-[#fafafa]/[0.09] active:opacity-70 disabled:opacity-40 font-mono text-[13px] font-medium text-[#fafafa] inline-flex items-center justify-center select-none cursor-pointer"
              >
                {custom.label}
              </button>
            ))}
            <button
              type="button"
              onClick={() => closeThen(onAddCustomKey)}
              className="h-8 min-w-[34px] px-[9px] rounded-[12px] bg-transparent active:opacity-70 font-mono text-[13px] font-medium text-[#acacac] inline-flex items-center justify-center gap-1 select-none cursor-pointer"
            >
              <Plus size={14} strokeWidth={2.2} className="text-[#acacac]" />
              <span>{t('mobileMoreKeys.add', 'Add')}</span>
            </button>
          </div>
        </div>
      </div>
    </AnimatedBottomSheet>}</RetainedOverlay>
  );
};

export function encodeSpecialMoreKey(id: string): string {
  return encodeKeyCombo(id, { ctrl: false, alt: false, shift: false });
}
