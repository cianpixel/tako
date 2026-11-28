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
  Sparkles,
} from 'lucide-react';
import { useTranslation } from '../i18n';
import { AntigravityIcon, OpenAIIcon } from './ProviderIcons';
import {
  type ActiveModifiers,
  AGENT_SMART_KEY_STEP_MS,
  type AgentSmartKey,
  BUILTIN_KEY_MAP,
  type BuiltinTerminalKey,
  type CustomTerminalKey,
  encodeKeyCombo,
  type ModifierName,
  resolveAgentSmartKeys,
  type SmartRailKeyName,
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
  onDismissKeyboard: () => void;
  displayMode: 'phone' | 'desktop';
  onToggleDisplayMode: () => void;
  agentCommand?: string;
  agentTitle?: string;
  activityState?: string;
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
  onDismissKeyboard,
  displayMode,
  onToggleDisplayMode,
  agentCommand,
  agentTitle,
  activityState,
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
  const { config, addCustomKey, removeCustomKey, setSmartRailEnabled } = useMobileTerminalKeyConfig();

  const smartKeySet = useMemo(
    () =>
      config.smartRailEnabled
        ? resolveAgentSmartKeys(agentCommand, agentTitle, activityState)
        : null,
    [config.smartRailEnabled, agentCommand, agentTitle, activityState],
  );

  const sendSmartKey = useCallback(
    (key: AgentSmartKey) => {
      void (async () => {
        for (let i = 0; i < key.writes.length; i++) {
          if (i > 0) {
            await new Promise((resolve) => window.setTimeout(resolve, AGENT_SMART_KEY_STEP_MS));
          }
          onSendSequence(key.writes[i], key.writes[i] === '\x1b' || key.writes[i] === '\r');
        }
      })();
    },
    [onSendSequence],
  );

  const smartKeyWord = (name: SmartRailKeyName): string => {
    switch (name) {
      case 'stop':
        return t('smartKeys.stop', 'Stop');
      case 'sendNow':
        return t('smartKeys.sendNow', 'Send now');
      case 'background':
        return t('smartKeys.background', 'Background');
      case 'mode':
        return t('smartKeys.mode', 'Mode');
      case 'yes':
        return t('smartKeys.yes', 'Yes');
      case 'always':
        return t('smartKeys.always', 'Always');
      case 'no':
        return t('smartKeys.no', 'No');
      case 'history':
        return t('smartKeys.history', 'History');
      case 'rewind':
        return t('smartKeys.rewind', 'Rewind');
      case 'queue':
        return t('smartKeys.queue', 'Queue');
      case 'edit':
        return t('smartKeys.edit', 'Edit');
      case 'confirm':
        return t('smartKeys.confirm', 'Confirm');
      case 'reject':
        return t('smartKeys.reject', 'Reject');
    }
  };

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
          className="h-8 min-w-[34px] px-[9px] rounded-[12px] bg-[#262626] active:opacity-70 text-[#fafafa] font-mono text-[13px] font-medium shrink-0 select-none inline-flex items-center justify-center transition-opacity"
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
        className="h-8 min-w-[34px] px-[9px] rounded-[12px] bg-[#262626] active:opacity-70 text-[#fafafa] font-mono text-[13px] font-medium shrink-0 select-none inline-flex items-center justify-center transition-opacity"
      >
        {def.label}
      </button>
    );
  };

  const renderModifierKey = (name: ModifierName, label: string) => {
    const state = modifiers[name];
    const cls =
      state === 'locked'
        ? 'bg-[#fafafa] border-[#fafafa] text-[#0a0a0a]'
        : state === 'once'
          ? 'bg-[#262626] border-[#fafafa] text-[#fafafa]'
          : 'bg-[#262626] active:opacity-70 border-transparent text-[#fafafa]';

    return (
      <button
        key={`mod-${name}`}
        type="button"
        aria-pressed={state !== 'off'}
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => {
          onToggleModifier(name);
        }}
        className={`h-8 min-w-[34px] px-[9px] rounded-[12px] border font-mono text-[13px] font-medium shrink-0 select-none inline-flex items-center justify-center transition-colors ${cls}`}
      >
        {label}
      </button>
    );
  };

  return (
    <div
      className={`md:hidden relative shrink-0 flex flex-col bg-[#171717] ${
        kbOpen ? '' : 'pb-[env(safe-area-inset-bottom)]'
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

      {/* Row 1: Accessory Key Bar (46px, exact tokens: bgPanel #171717, key bgRaised #262626, height 32, radius 12) */}
      <div className="h-[46px] flex items-center gap-2 px-2 border-t border-white/[0.07] bg-[#171717]">
        {/* Fixed leading Dismiss Keyboard button (visible only when soft keyboard is open) */}
        {kbOpen && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onDismissKeyboard();
            }}
            aria-label={t('mobileKeys.dismissKeyboard', 'Dismiss keyboard')}
            className="h-8 min-w-[34px] px-[9px] rounded-[12px] bg-[#262626] active:opacity-70 text-[#fafafa] shrink-0 inline-flex items-center justify-center transition-opacity"
          >
            <span className="inline-flex flex-col items-center justify-center leading-none">
              <Keyboard size={15} strokeWidth={2} className="text-[#fafafa]" />
              <ChevronDown size={10} strokeWidth={2.5} className="text-[#fafafa] -mt-0.5" />
            </span>
          </button>
        )}

        {/* Horizontally scrollable strip */}
        <div className="flex-1 min-w-0 flex items-center gap-2 overflow-x-auto no-scrollbar py-[7px]">
          {/* 0. Smart Rail Capsule (when enabled and an AI agent is running in this tab) */}
          {smartKeySet && (
            <>
              <div className="h-10 flex items-center gap-1 pl-2 pr-1 rounded-[16px] border border-[#fafafa]/[0.09] bg-[#1f1f1f] shrink-0">
                <span className="inline-flex items-center justify-center text-[#acacac] mr-0.5 shrink-0">
                  {smartKeySet.agent === 'codex' ? (
                    <OpenAIIcon className="w-[13px] h-[13px]" />
                  ) : smartKeySet.agent === 'antigravity' ? (
                    <AntigravityIcon className="w-[13px] h-[13px]" />
                  ) : (
                    <Sparkles size={13} strokeWidth={2} />
                  )}
                </span>
                {smartKeySet.keys.map((sk) => {
                  const word = sk.name ? smartKeyWord(sk.name) : null;
                  return (
                    <button
                      key={sk.id}
                      type="button"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => sendSmartKey(sk)}
                      className={`h-8 min-w-[34px] px-[9px] rounded-[12px] shrink-0 select-none inline-flex items-center justify-center transition-opacity active:opacity-70 ${
                        sk.primary
                          ? 'bg-[#e5e5e5] text-[#0a0a0a]'
                          : 'bg-[#262626] text-[#fafafa]'
                      }`}
                    >
                      {word ? (
                        <span className="flex flex-col items-center justify-center leading-none">
                          <span
                            className={`text-[12px] font-semibold leading-[13px] ${
                              sk.primary ? 'text-[#0a0a0a]' : 'text-[#fafafa]'
                            }`}
                          >
                            {word}
                          </span>
                          <span
                            className={`font-mono text-[10px] leading-[11px] mt-[1px] ${
                              sk.primary ? 'text-[#0a0a0a]' : 'text-[#acacac]'
                            }`}
                          >
                            {sk.combo}
                          </span>
                        </span>
                      ) : (
                        <span className="font-mono text-[13px] font-medium">{sk.combo}</span>
                      )}
                    </button>
                  );
                })}
              </div>
              <div className="w-px h-6 bg-[rgba(120,120,128,0.36)] shrink-0" />
            </>
          )}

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
            className="h-8 min-w-[34px] px-[9px] rounded-[12px] bg-[#262626] active:opacity-70 text-[#fafafa] shrink-0 inline-flex items-center justify-center transition-opacity"
          >
            {displayMode === 'phone' ? (
              <Monitor size={15} strokeWidth={2} className="text-[#fafafa]" />
            ) : (
              <Smartphone size={15} strokeWidth={2} className="text-[#fafafa]" />
            )}
          </button>

          {/* 2. Conditional Paste pill */}
          {showPaste && (
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => void onPaste()}
              className="h-8 min-w-[34px] px-[9px] rounded-[12px] bg-[#262626] active:opacity-70 text-[#fafafa] font-mono text-[13px] font-medium shrink-0 select-none inline-flex items-center justify-center transition-opacity"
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

          {/* 4. Custom Keys (subtle border to tell apart from built-in; long-press 400ms opens remove sheet) */}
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
              className="h-8 min-w-[34px] px-[9px] rounded-[12px] bg-[#262626] active:opacity-70 border border-[#fafafa]/[0.09] text-[#fafafa] font-mono text-[13px] font-medium shrink-0 select-none inline-flex items-center justify-center transition-opacity"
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
            className="h-8 min-w-[34px] px-[9px] rounded-[12px] bg-[#262626] active:opacity-70 text-[#fafafa] shrink-0 inline-flex items-center justify-center transition-opacity"
          >
            <Plus size={15} strokeWidth={2.2} className="text-[#fafafa]" />
          </button>
        </div>
      </div>

      {/* Row 2: Live Input Bar (composerSurface #1f1f1f, inputBorder #737373, 16px mono) + Circular 38x38 Attach & Mic */}
      <div className="flex items-center gap-2 px-3 py-2 bg-[#171717]">
        <div
          onClick={() => liveInputRef.current?.focus()}
          className="flex-1 min-w-0 min-h-[44px] flex items-center gap-2 px-3 rounded-[12px] bg-[#1f1f1f] border border-[#737373] focus-within:border-[#3276f2] focus-within:ring-1 focus-within:ring-[#3276f2] cursor-text"
        >
          <Keyboard size={17} strokeWidth={2} className="text-[#acacac] shrink-0" />
          <div className="flex-1 min-w-0 flex flex-col justify-center py-1">
            <span className="text-[12px] font-semibold text-[#fafafa] leading-tight select-none truncate">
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
              className="w-full bg-transparent font-mono text-[16px] leading-[20px] text-[#fafafa] placeholder:text-[#898989] focus:outline-none resize-none overflow-hidden whitespace-nowrap"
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
          className="w-[38px] h-[38px] rounded-full bg-[#262626] active:opacity-70 flex items-center justify-center text-[#acacac] shrink-0 select-none transition-opacity"
        >
          {uploadingFiles ? (
            <Loader2 size={17} strokeWidth={2.4} className="animate-spin text-[#acacac]" />
          ) : (
            <ImagePlus size={17} strokeWidth={2.4} className="text-[#acacac]" />
          )}
        </button>

        {/* Circular 38x38 Voice / Mic button */}
        <button
          type="button"
          onMouseDown={(e) => e.preventDefault()}
          onClick={handleToggleVoice}
          aria-pressed={voiceActive}
          aria-label={t('mobileKeys.voiceInput', 'Voice input')}
          className={`w-[38px] h-[38px] rounded-full flex items-center justify-center shrink-0 transition-opacity active:opacity-70 ${
            voiceActive
              ? 'bg-red-500/20 text-[#ff6568] animate-pulse'
              : 'bg-[#262626] text-[#acacac]'
          }`}
        >
          {voiceActive ? (
            <MicOff size={17} strokeWidth={2.4} />
          ) : (
            <Mic size={17} strokeWidth={2.4} />
          )}
        </button>
      </div>

      {/* Add Shortcut Modal (Shortcut Combo / Text Macro / Manage Shortcuts / Smart Rail) */}
      <MobileCustomKeyModal
        open={addModalOpen}
        onClose={() => setAddModalOpen(false)}
        onAdd={addCustomKey}
        onManageShortcuts={() => {
          window.dispatchEvent(
            new CustomEvent('tako:open-settings', { detail: { tab: 'terminal' } }),
          );
        }}
        smartRail={{
          enabled: config.smartRailEnabled,
          onChange: setSmartRailEnabled,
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
