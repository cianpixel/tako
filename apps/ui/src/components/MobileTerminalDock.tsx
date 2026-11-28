import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronDown,
  ImagePlus,
  Keyboard,
  Loader2,
  Mic,
  MicOff,
  Monitor,
  Plus,
  Smartphone,
} from 'lucide-react';
import { useTranslation } from '../i18n';
import {
  type ActiveModifiers,
  BUILTIN_KEY_MAP,
  type BuiltinTerminalKey,
  type CustomTerminalKey,
  encodeKeyCombo,
  type ModifierName,
  useMobileTerminalKeyConfig,
} from '../utils/mobileTerminalKeys';
import { MobileCustomKeyModal, MobileRemoveKeySheet } from './MobileCustomKeyModal';

interface SpeechRecognitionAlternativeLike {
  transcript: string;
}
interface SpeechRecognitionResultLike {
  isFinal: boolean;
  0: SpeechRecognitionAlternativeLike;
}
interface SpeechRecognitionEventLike {
  resultIndex: number;
  results: ArrayLike<SpeechRecognitionResultLike>;
}
interface SpeechRecognitionLike {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: (() => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}
type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

interface MobileTerminalDockProps {
  kbOpen: boolean;
  displayMode: 'phone' | 'desktop';
  onToggleDisplayMode: () => void;
  modifiers: ActiveModifiers;
  onToggleModifier: (name: ModifierName) => void;
  onClearOnceModifiers: () => void;
  onSendSequence: (seq: string, resetInput?: boolean) => void;
  onPaste: () => Promise<void>;
  liveValue: string;
  liveInputRef: React.RefObject<HTMLTextAreaElement | null>;
  onLiveChange: (e: React.ChangeEvent<HTMLTextAreaElement>) => void;
  onLiveKeyDown: (e: React.KeyboardEvent<HTMLTextAreaElement>) => void;
  uploadingFiles: boolean;
  onUploadFiles: (files: FileList | null) => Promise<void>;
  onNotify: (kind: 'ok' | 'err', text: string) => void;
}

const REPEAT_DELAY_MS = 400;
const REPEAT_INTERVAL_MS = 45;
const LONG_PRESS_CUSTOM_MS = 400;
const LONG_PRESS_ATTACH_MS = 350;
const MOVE_CANCEL_PX = 8;

export const MobileTerminalDock: React.FC<MobileTerminalDockProps> = ({
  kbOpen,
  displayMode,
  onToggleDisplayMode,
  modifiers,
  onToggleModifier,
  onClearOnceModifiers,
  onSendSequence,
  onPaste,
  liveValue,
  liveInputRef,
  onLiveChange,
  onLiveKeyDown,
  uploadingFiles,
  onUploadFiles,
  onNotify,
}) => {
  const { t } = useTranslation();
  const { config, addCustomKey, removeCustomKey } = useMobileTerminalKeyConfig();

  const imageInputRef = useRef<HTMLInputElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [addModalOpen, setAddModalOpen] = useState(false);
  const [removeTarget, setRemoveTarget] = useState<CustomTerminalKey | null>(null);
  const [showPaste, setShowPaste] = useState(true);
  const [voiceActive, setVoiceActive] = useState(false);
  const speechRef = useRef<SpeechRecognitionLike | null>(null);

  // Check clipboard content when possible; default to visible if browser requires a direct user gesture.
  useEffect(() => {
    let cancelled = false;
    const probeClipboard = async () => {
      if (!navigator.clipboard) {
        if (!cancelled) setShowPaste(true);
        return;
      }
      try {
        if ('permissions' in navigator && navigator.permissions?.query) {
          const status = await navigator.permissions.query({
            name: 'clipboard-read' as PermissionName,
          });
          if (status.state !== 'granted') {
            if (!cancelled) setShowPaste(true);
            return;
          }
        } else {
          if (!cancelled) setShowPaste(true);
          return;
        }
        let hasContent = false;
        if ('read' in navigator.clipboard) {
          try {
            const items = await navigator.clipboard.read();
            hasContent = items.some((it) =>
              it.types.some((tp) => tp.startsWith('image/') || tp === 'text/plain'),
            );
          } catch {
            // fallback to readText below
          }
        }
        if (!hasContent && 'readText' in navigator.clipboard) {
          const txt = await navigator.clipboard.readText();
          hasContent = txt.length > 0;
        }
        if (!cancelled) setShowPaste(hasContent);
      } catch {
        if (!cancelled) setShowPaste(true);
      }
    };
    void probeClipboard();
    const onFocus = () => void probeClipboard();
    const onVis = () => {
      if (document.visibilityState === 'visible') void probeClipboard();
    };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVis);
    return () => {
      cancelled = true;
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, []);

  // Cleanup speech recognition on unmount
  useEffect(() => {
    return () => {
      try {
        speechRef.current?.stop();
      } catch {
        // ignore
      }
      speechRef.current = null;
    };
  }, []);

  const hasActiveMod =
    modifiers.shift !== 'off' || modifiers.ctrl !== 'off' || modifiers.alt !== 'off';

  const sendBuiltinKey = useCallback(
    (def: BuiltinTerminalKey) => {
      if (hasActiveMod && def.baseKey) {
        const encoded = encodeKeyCombo(def.baseKey, {
          ctrl: modifiers.ctrl !== 'off',
          alt: modifiers.alt !== 'off',
          shift: modifiers.shift !== 'off',
        });
        onSendSequence(encoded || def.bytes, def.resetInput);
        onClearOnceModifiers();
        return;
      }
      onSendSequence(def.bytes, def.resetInput);
      if (hasActiveMod) {
        onClearOnceModifiers();
      }
    },
    [hasActiveMod, modifiers, onClearOnceModifiers, onSendSequence],
  );

  // Repeatable key hold management (400ms delay, 45ms interval)
  const repeatTimeoutRef = useRef<number | null>(null);
  const repeatIntervalRef = useRef<number | null>(null);
  const repeatMovedRef = useRef(false);
  const repeatDidFireRef = useRef(false);
  const repeatStartRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });

  const stopRepeat = useCallback(() => {
    if (repeatTimeoutRef.current !== null) {
      window.clearTimeout(repeatTimeoutRef.current);
      repeatTimeoutRef.current = null;
    }
    if (repeatIntervalRef.current !== null) {
      window.clearInterval(repeatIntervalRef.current);
      repeatIntervalRef.current = null;
    }
  }, []);

  useEffect(() => stopRepeat, [stopRepeat]);

  const handleRepeatablePointerDown = (
    def: BuiltinTerminalKey,
    e: React.PointerEvent<HTMLButtonElement>,
  ) => {
    stopRepeat();
    repeatMovedRef.current = false;
    repeatDidFireRef.current = false;
    repeatStartRef.current = { x: e.clientX, y: e.clientY };

    repeatTimeoutRef.current = window.setTimeout(() => {
      if (repeatMovedRef.current) return;
      repeatDidFireRef.current = true;
      sendBuiltinKey(def);
      repeatIntervalRef.current = window.setInterval(() => {
        if (repeatMovedRef.current) {
          stopRepeat();
          return;
        }
        sendBuiltinKey(def);
      }, REPEAT_INTERVAL_MS);
    }, REPEAT_DELAY_MS);
  };

  const handleRepeatablePointerMove = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (
      Math.abs(e.clientX - repeatStartRef.current.x) > MOVE_CANCEL_PX ||
      Math.abs(e.clientY - repeatStartRef.current.y) > MOVE_CANCEL_PX
    ) {
      repeatMovedRef.current = true;
      stopRepeat();
    }
  };

  // Custom key long-press (400ms -> remove sheet)
  const customPressTimerRef = useRef<number | null>(null);
  const customLongPressedRef = useRef(false);
  const customStartRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });

  const cancelCustomPress = useCallback(() => {
    if (customPressTimerRef.current !== null) {
      window.clearTimeout(customPressTimerRef.current);
      customPressTimerRef.current = null;
    }
  }, []);

  useEffect(() => cancelCustomPress, [cancelCustomPress]);

  // Attach button tap = photo picker, long-press (350ms) = any file picker
  const attachTimerRef = useRef<number | null>(null);
  const attachLongPressedRef = useRef(false);

  const cancelAttachTimer = useCallback(() => {
    if (attachTimerRef.current !== null) {
      window.clearTimeout(attachTimerRef.current);
      attachTimerRef.current = null;
    }
  }, []);

  useEffect(() => cancelAttachTimer, [cancelAttachTimer]);

  const handleAttachPointerDown = () => {
    cancelAttachTimer();
    attachLongPressedRef.current = false;
    attachTimerRef.current = window.setTimeout(() => {
      attachLongPressedRef.current = true;
      fileInputRef.current?.click();
    }, LONG_PRESS_ATTACH_MS);
  };

  const handleAttachPointerUp = () => {
    cancelAttachTimer();
    if (!attachLongPressedRef.current) {
      imageInputRef.current?.click();
    }
    attachLongPressedRef.current = false;
  };

  const handleToggleVoice = () => {
    if (voiceActive) {
      try {
        speechRef.current?.stop();
      } catch {
        // ignore
      }
      setVoiceActive(false);
      return;
    }
    const win = window as unknown as {
      SpeechRecognition?: SpeechRecognitionCtor;
      webkitSpeechRecognition?: SpeechRecognitionCtor;
    };
    const Ctor = win.SpeechRecognition || win.webkitSpeechRecognition;
    if (!Ctor) {
      onNotify('err', t('mobileKeys.voiceUnsupported', 'Voice input is not supported in this browser'));
      return;
    }
    try {
      const recognition = new Ctor();
      recognition.continuous = false;
      recognition.interimResults = false;
      recognition.lang = navigator.language || 'en-US';
      recognition.onresult = (event) => {
        let text = '';
        for (let i = event.resultIndex; i < event.results.length; i++) {
          const res = event.results[i];
          if (res?.isFinal && res[0]?.transcript) {
            text += res[0].transcript;
          }
        }
        if (text.trim()) {
          onSendSequence(text, false);
        }
      };
      recognition.onerror = () => {
        setVoiceActive(false);
      };
      recognition.onend = () => {
        setVoiceActive(false);
        speechRef.current = null;
      };
      speechRef.current = recognition;
      setVoiceActive(true);
      recognition.start();
    } catch {
      setVoiceActive(false);
      onNotify('err', t('mobileKeys.voiceFailed', 'Could not start voice input'));
    }
  };

  // Build ordered built-in list with sticky modifiers spliced immediately after Tab
  const visibleBuiltins = useMemo(() => {
    const hidden = new Set(config.hiddenBuiltins);
    return config.builtinOrder
      .filter((id) => !hidden.has(id))
      .map((id) => BUILTIN_KEY_MAP.get(id))
      .filter((k): k is BuiltinTerminalKey => Boolean(k));
  }, [config.builtinOrder, config.hiddenBuiltins]);

  const tabIndex = visibleBuiltins.findIndex((k) => k.id === 'tab');
  const beforeModifiers = tabIndex >= 0 ? visibleBuiltins.slice(0, tabIndex + 1) : [];
  const afterModifiers = tabIndex >= 0 ? visibleBuiltins.slice(tabIndex + 1) : visibleBuiltins;

  const visibleCustomKeys = useMemo(
    () => config.customKeys.filter((k) => !k.hidden),
    [config.customKeys],
  );

  const renderBuiltinKey = (def: BuiltinTerminalKey) => {
    if (def.repeatable) {
      return (
        <button
          key={def.id}
          type="button"
          onMouseDown={(e) => e.preventDefault()}
          onPointerDown={(e) => handleRepeatablePointerDown(def, e)}
          onPointerMove={handleRepeatablePointerMove}
          onPointerUp={stopRepeat}
          onPointerCancel={stopRepeat}
          onPointerLeave={stopRepeat}
          onClick={() => {
            if (repeatDidFireRef.current) {
              repeatDidFireRef.current = false;
              return;
            }
            sendBuiltinKey(def);
          }}
          className="h-8 min-w-[34px] px-[9px] rounded-[12px] bg-[#262626] active:bg-[#353535] border border-white/[0.06] text-[#f0f0f0] font-mono text-[13px] font-medium shrink-0 select-none inline-flex items-center justify-center"
        >
          {def.label}
        </button>
      );
    }

    return (
      <button
        key={def.id}
        type="button"
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => sendBuiltinKey(def)}
        className="h-8 min-w-[34px] px-[9px] rounded-[12px] bg-[#262626] active:bg-[#353535] border border-white/[0.06] text-[#f0f0f0] font-mono text-[13px] font-medium shrink-0 select-none inline-flex items-center justify-center"
      >
        {def.label}
      </button>
    );
  };

  const renderModifierKey = (name: ModifierName, label: string) => {
    const state = modifiers[name];
    const cls =
      state === 'locked'
        ? 'bg-[#f0f0f0] border-[#f0f0f0] text-[#0a0a0a]'
        : state === 'once'
          ? 'bg-[#2a2a2a] border-white/75 text-[#f0f0f0]'
          : 'bg-[#262626] active:bg-[#353535] border-white/[0.06] text-[#f0f0f0]';

    return (
      <button
        key={`mod-${name}`}
        type="button"
        aria-pressed={state !== 'off'}
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => {
          onToggleModifier(name);
          liveInputRef.current?.focus();
        }}
        className={`h-8 min-w-[34px] px-[9px] rounded-[12px] border font-mono text-[13px] font-medium shrink-0 select-none inline-flex items-center justify-center transition-colors ${cls}`}
      >
        {label}
      </button>
    );
  };

  return (
    <div
      className={`md:hidden relative shrink-0 flex flex-col border-t border-white/[0.07] bg-[#171717] ${
        kbOpen ? 'pb-1.5' : 'pb-[max(1.25rem,env(safe-area-inset-bottom))]'
      }`}
    >
      {/* Hidden Native Photo & File Pickers */}
      <input
        ref={imageInputRef}
        type="file"
        accept="image/*"
        multiple
        className="hidden"
        onChange={(e) => {
          void onUploadFiles(e.target.files);
          e.target.value = '';
        }}
      />
      <input
        ref={fileInputRef}
        type="file"
        multiple
        className="hidden"
        onChange={(e) => {
          void onUploadFiles(e.target.files);
          e.target.value = '';
        }}
      />

      {/* Row 1: Accessory Key Bar (46px) */}
      <div className="h-[46px] flex items-center gap-2 px-2 border-b border-white/[0.05]">
        {/* Fixed leading Dismiss Keyboard button (visible only when soft keyboard is open) */}
        {kbOpen && (
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => liveInputRef.current?.blur()}
            aria-label={t('mobileKeys.dismissKeyboard', 'Dismiss keyboard')}
            className="h-8 min-w-[36px] px-2 rounded-[12px] bg-[#262626] active:bg-[#353535] border border-white/[0.08] text-[#d4d4d4] shrink-0 inline-flex items-center justify-center gap-0.5"
          >
            <Keyboard className="w-3.5 h-3.5" />
            <ChevronDown className="w-3 h-3 -ml-0.5" />
          </button>
        )}

        {/* Horizontally scrollable strip */}
        <div className="flex-1 min-w-0 flex items-center gap-2 overflow-x-auto no-scrollbar">
          {/* 1. Phone / Desktop Display Mode Toggle */}
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={onToggleDisplayMode}
            title={
              displayMode === 'phone'
                ? t('mobileKeys.switchToDesktopFit', 'Switch to desktop view')
                : t('mobileKeys.switchToPhoneFit', 'Fit terminal to phone')
            }
            aria-label={
              displayMode === 'phone'
                ? t('mobileKeys.switchToDesktopFit', 'Switch to desktop view')
                : t('mobileKeys.switchToPhoneFit', 'Fit terminal to phone')
            }
            className={`h-8 min-w-[34px] px-[9px] rounded-[12px] border shrink-0 inline-flex items-center justify-center transition-colors ${
              displayMode === 'desktop'
                ? 'bg-[#353535] border-white/[0.2] text-[#f0f0f0]'
                : 'bg-[#262626] active:bg-[#353535] border-white/[0.06] text-[#d4d4d4]'
            }`}
          >
            {displayMode === 'phone' ? (
              <Monitor className="w-3.5 h-3.5" />
            ) : (
              <Smartphone className="w-3.5 h-3.5" />
            )}
          </button>

          {/* 2. Conditional Paste pill */}
          {showPaste && (
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => void onPaste()}
              className="h-8 min-w-[34px] px-[9px] rounded-[12px] bg-[#262626] active:bg-[#353535] border border-white/[0.06] text-[#f0f0f0] font-mono text-[13px] font-medium shrink-0 select-none inline-flex items-center justify-center"
            >
              {t('terminal.paste', 'Paste')}
            </button>
          )}

          {/* 3. Built-in keys (up to Tab) + Sticky Modifiers (Shift, Ctrl, Alt) + remaining built-ins */}
          {beforeModifiers.map(renderBuiltinKey)}
          {renderModifierKey('shift', 'Shift')}
          {renderModifierKey('ctrl', 'Ctrl')}
          {renderModifierKey('alt', 'Alt')}
          {afterModifiers.map(renderBuiltinKey)}

          {/* 4. Custom Keys (subtle border; long-press 400ms opens remove sheet) */}
          {visibleCustomKeys.map((item) => (
            <button
              key={item.id}
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onPointerDown={(e) => {
                cancelCustomPress();
                customLongPressedRef.current = false;
                customStartRef.current = { x: e.clientX, y: e.clientY };
                customPressTimerRef.current = window.setTimeout(() => {
                  customLongPressedRef.current = true;
                  setRemoveTarget(item);
                }, LONG_PRESS_CUSTOM_MS);
              }}
              onPointerMove={(e) => {
                if (
                  Math.abs(e.clientX - customStartRef.current.x) > MOVE_CANCEL_PX ||
                  Math.abs(e.clientY - customStartRef.current.y) > MOVE_CANCEL_PX
                ) {
                  cancelCustomPress();
                }
              }}
              onPointerUp={cancelCustomPress}
              onPointerCancel={cancelCustomPress}
              onPointerLeave={cancelCustomPress}
              onContextMenu={(e) => {
                e.preventDefault();
                setRemoveTarget(item);
              }}
              onClick={() => {
                if (customLongPressedRef.current) {
                  customLongPressedRef.current = false;
                  return;
                }
                onSendSequence(item.bytes, item.pressEnter);
              }}
              className="h-8 min-w-[34px] px-[9px] rounded-[12px] bg-[#242424] active:bg-[#353535] border border-white/[0.16] text-[#f0f0f0] font-mono text-[13px] font-medium shrink-0 select-none inline-flex items-center justify-center"
            >
              {item.label}
            </button>
          ))}

          {/* 5. Always-last "+" Add Custom Shortcut button */}
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setAddModalOpen(true)}
            aria-label={t('mobileKeys.addShortcut', 'Add Shortcut')}
            className="h-8 min-w-[34px] px-[9px] rounded-[12px] bg-[#262626] active:bg-[#353535] border border-white/[0.08] text-[#d4d4d4] shrink-0 inline-flex items-center justify-center"
          >
            <Plus className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Row 2: Live Input Bar + Circular Attach (38x38) + Circular Voice/Mic (38x38) */}
      <div className="flex items-center gap-2 px-2.5 pt-2">
        <div
          onClick={() => liveInputRef.current?.focus()}
          className="flex-1 min-w-0 min-h-[44px] flex items-center gap-2.5 px-3 py-1.5 rounded-[12px] bg-[#0a0a0a] border border-white/[0.1] focus-within:border-white/[0.25] cursor-text"
        >
          <Keyboard className="w-[18px] h-[18px] text-[#737373] shrink-0" />
          <div className="flex-1 min-w-0 flex flex-col justify-center">
            <span className="text-[12px] font-semibold text-[#e5e5e5] leading-tight select-none">
              {t('terminal.liveInput', 'Live input')}
            </span>
            <textarea
              ref={liveInputRef}
              rows={1}
              value={liveValue}
              onChange={onLiveChange}
              onKeyDown={onLiveKeyDown}
              enterKeyHint="send"
              autoComplete="off"
              autoCorrect="off"
              autoCapitalize="none"
              spellCheck={false}
              placeholder={t('terminal.tapToType', 'Tap to show keyboard')}
              className="w-full bg-transparent font-mono text-[13px] text-[#f0f0f0] placeholder:text-[#737373] focus:outline-none leading-snug resize-none overflow-hidden whitespace-nowrap"
            />
          </div>
        </div>

        {/* Circular 38x38 Attach button: tap = photo, long-press 350ms = file */}
        <button
          type="button"
          disabled={uploadingFiles}
          onMouseDown={(e) => e.preventDefault()}
          onPointerDown={handleAttachPointerDown}
          onPointerUp={handleAttachPointerUp}
          onPointerCancel={cancelAttachTimer}
          onPointerLeave={cancelAttachTimer}
          onContextMenu={(e) => {
            e.preventDefault();
            fileInputRef.current?.click();
          }}
          title={t('mobileKeys.attachHint', 'Tap for photo, hold for file')}
          aria-label={t('mobileKeys.attachHint', 'Tap for photo, hold for file')}
          className="w-[38px] h-[38px] rounded-full bg-[#262626] active:bg-[#353535] border border-white/[0.08] flex items-center justify-center text-[#d4d4d4] shrink-0 select-none"
        >
          {uploadingFiles ? (
            <Loader2 className="w-[18px] h-[18px] animate-spin text-[#f0f0f0]" />
          ) : (
            <ImagePlus className="w-[18px] h-[18px]" />
          )}
        </button>

        {/* Circular 38x38 Voice / Mic button */}
        <button
          type="button"
          onMouseDown={(e) => e.preventDefault()}
          onClick={handleToggleVoice}
          aria-pressed={voiceActive}
          aria-label={t('mobileKeys.voiceInput', 'Voice input')}
          className={`w-[38px] h-[38px] rounded-full border flex items-center justify-center shrink-0 transition-colors ${
            voiceActive
              ? 'bg-red-500/20 border-red-400/60 text-red-300 animate-pulse'
              : 'bg-[#262626] active:bg-[#353535] border-white/[0.08] text-[#d4d4d4]'
          }`}
        >
          {voiceActive ? (
            <MicOff className="w-[18px] h-[18px]" />
          ) : (
            <Mic className="w-[18px] h-[18px]" />
          )}
        </button>
      </div>

      {/* Add Shortcut Modal (Shortcut Combo / Text Macro / Manage Shortcuts) */}
      <MobileCustomKeyModal
        open={addModalOpen}
        onClose={() => setAddModalOpen(false)}
        onAdd={addCustomKey}
        onManageShortcuts={() => {
          window.dispatchEvent(
            new CustomEvent('tako:open-settings', { detail: { tab: 'terminal' } }),
          );
        }}
      />

      {/* Long-press Remove Custom Shortcut Sheet */}
      <MobileRemoveKeySheet
        target={removeTarget}
        onCancel={() => setRemoveTarget(null)}
        onConfirm={(id) => {
          removeCustomKey(id);
          setRemoveTarget(null);
        }}
      />
    </div>
  );
};
