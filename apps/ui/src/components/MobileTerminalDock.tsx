import {RetainedOverlay} from './overlays/RadixOverlays';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronDown,
  ClipboardPaste,
  Ellipsis,
  Image,
  Keyboard,
  Loader2,
  Paperclip,
  Plus,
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
  sameSmartKeySet,
  type SmartRailKeyName,
  useMobileTerminalKeyConfig,
} from '../utils/mobileTerminalKeys';
import {
  AnimatedBottomSheet,
  MobileCustomKeyModal,
  MobileRemoveKeySheet,
} from './MobileCustomKeyModal';
import { encodeSpecialMoreKey, MobileMoreKeysSheet } from './MobileMoreKeysSheet';

interface MobileTerminalDockProps {
  terminalId: string;
  canSend: boolean;
  kbOpen: boolean;
  onDismissKeyboard: () => void;
  displayMode: 'phone' | 'desktop';
  onToggleDisplayMode: () => void;
  onZoom?: (step: number) => void;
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
const MOVE_CANCEL_PX = 8;
const RELEASE_SETTLE_MS = 300;

const LEADING_KEY_IDS = ['esc', 'tab'] as const;
const ARROW_KEY_IDS = ['up', 'down', 'left', 'right'] as const;
const LATCH_MODIFIERS: readonly { id: 'ctrl' | 'alt'; label: string }[] = [
  { id: 'ctrl', label: 'Ctrl' },
  { id: 'alt', label: 'Alt' },
];

export const MobileTerminalDock: React.FC<MobileTerminalDockProps> = ({
  terminalId,
  canSend,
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
}) => {
  const { t } = useTranslation();
  const { config, addCustomKey, removeCustomKey } = useMobileTerminalKeyConfig();

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const terminalIdRef = useRef(terminalId);
  terminalIdRef.current = terminalId;
  const canSendRef = useRef(canSend);
  canSendRef.current = canSend;
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const latestSmartKeys = useMemo(
    () =>
      config.smartRailEnabled
        ? resolveAgentSmartKeys(agentCommand, agentTitle, activityState)
        : null,
    [config.smartRailEnabled, agentCommand, agentTitle, activityState],
  );

  // Hold Smart Rail steady from touch-down through release settle (300ms) so live agent transitions
  // never shift keys sideways under a resting finger; scroll back to x=0 when shown smart keys change.
  const [shownSmartKeys, setShownSmartKeys] = useState(latestSmartKeys);
  const latestSmartKeysRef = useRef(latestSmartKeys);
  const rowTouchRef = useRef({ down: false, moved: false, x: 0, y: 0 });
  const settleTimerRef = useRef<number | null>(null);
  const pressRevisionRef = useRef(0);
  const armedRef = useRef(new Map<string, number>());
  const lastScrollLeftRef = useRef(0);

  const isRowHolding = () => rowTouchRef.current.down || settleTimerRef.current !== null;

  const commitShownSmartKeys = useCallback(() => {
    setShownSmartKeys((cur) =>
      sameSmartKeySet(cur, latestSmartKeysRef.current) ? cur : latestSmartKeysRef.current,
    );
  }, []);

  useEffect(() => {
    latestSmartKeysRef.current = latestSmartKeys;
    if (!isRowHolding()) {
      commitShownSmartKeys();
    }
  }, [latestSmartKeys, commitShownSmartKeys]);

  const prevShownSmartKeysRef = useRef(shownSmartKeys);
  useEffect(() => {
    if (!sameSmartKeySet(prevShownSmartKeysRef.current, shownSmartKeys)) {
      prevShownSmartKeysRef.current = shownSmartKeys;
      if (scrollRef.current) {
        scrollRef.current.scrollLeft = 0;
        lastScrollLeftRef.current = 0;
      }
    }
  }, [shownSmartKeys]);

  const clearSettleTimer = useCallback(() => {
    if (settleTimerRef.current !== null) {
      window.clearTimeout(settleTimerRef.current);
      settleTimerRef.current = null;
    }
  }, []);
  useEffect(() => clearSettleTimer, [clearSettleTimer]);

  const settleRow = useCallback(() => {
    clearSettleTimer();
    if (!rowTouchRef.current.down) {
      commitShownSmartKeys();
    }
  }, [clearSettleTimer, commitShownSmartKeys]);

  const armRowKey = useCallback((id: string) => {
    armedRef.current.set(id, pressRevisionRef.current);
  }, []);

  const fireRowKey = useCallback(
    (id: string, e: React.MouseEvent<HTMLButtonElement>, action: () => void) => {
      const armedAt = armedRef.current.get(id);
      armedRef.current.delete(id);
      const isA11yClick = e.detail === 0;
      if (armedAt === undefined ? isA11yClick : armedAt === pressRevisionRef.current) {
        action();
      }
      settleRow();
    },
    [settleRow],
  );

  const sendSmartKey = useCallback(
    (key: AgentSmartKey) => {
      const targetTerminalId = terminalIdRef.current;
      void (async () => {
        for (let i = 0; i < key.writes.length; i++) {
          if (i > 0) {
            await new Promise((resolve) => window.setTimeout(resolve, AGENT_SMART_KEY_STEP_MS));
          }
          if (!mountedRef.current || terminalIdRef.current !== targetTerminalId || !canSendRef.current) {
            return;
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

  const [moreKeysOpen, setMoreKeysOpen] = useState(false);
  const [attachSheetOpen, setAttachSheetOpen] = useState(false);
  const attachAfterCloseRef = useRef<(() => void) | null>(null);
  const [addModalOpen, setAddModalOpen] = useState(false);
  const [removeTarget, setRemoveTarget] = useState<CustomTerminalKey | null>(null);
  const [showPaste, setShowPaste] = useState(true);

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
        }
        const text = await navigator.clipboard.readText();
        if (!cancelled) setShowPaste(text.length > 0);
      } catch {
        if (!cancelled) setShowPaste(true);
      }
    };
    void probeClipboard();
    const onFocus = () => void probeClipboard();
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onFocus);
    return () => {
      cancelled = true;
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onFocus);
    };
  }, []);

  // Repeatable key hold state (Backspace & Arrows)
  const repeatTimeoutRef = useRef<number | null>(null);
  const repeatIntervalRef = useRef<number | null>(null);
  const didRepeatRef = useRef(false);
  const repeatStartRef = useRef({ x: 0, y: 0 });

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

  useEffect(() => () => stopRepeat(), [stopRepeat]);

  const cancelRowPendingPresses = useCallback(() => {
    pressRevisionRef.current += 1;
    armedRef.current.clear();
    stopRepeat();
  }, [stopRepeat]);

  // Long-press state for custom key deletion
  const customPressTimerRef = useRef<number | null>(null);
  const customLongPressedRef = useRef(false);
  const customStartRef = useRef({ x: 0, y: 0 });

  const cancelCustomPress = useCallback(() => {
    if (customPressTimerRef.current !== null) {
      window.clearTimeout(customPressTimerRef.current);
      customPressTimerRef.current = null;
    }
  }, []);

  useEffect(() => () => cancelCustomPress(), [cancelCustomPress]);

  const anyModifierActive =
    modifiers.shift !== 'off' || modifiers.ctrl !== 'off' || modifiers.alt !== 'off';

  const sendBuiltinKey = useCallback(
    (key: BuiltinTerminalKey) => {
      if (!canSend) return;
      if (anyModifierActive && key.baseKey) {
        const seq = encodeKeyCombo(key.baseKey, {
          ctrl: modifiers.ctrl !== 'off',
          alt: modifiers.alt !== 'off',
          shift: modifiers.shift !== 'off',
        });
        onClearOnceModifiers();
        if (seq) onSendSequence(seq, key.resetInput);
        return;
      }
      onSendSequence(key.bytes, key.resetInput);
    },
    [canSend, anyModifierActive, modifiers, onClearOnceModifiers, onSendSequence],
  );

  const startRepeatForKey = (key: BuiltinTerminalKey, e: React.PointerEvent) => {
    if (!canSend) return;
    stopRepeat();
    didRepeatRef.current = false;
    repeatStartRef.current = { x: e.clientX, y: e.clientY };
    if (!key.repeatable) return;
    repeatTimeoutRef.current = window.setTimeout(() => {
      didRepeatRef.current = true;
      sendBuiltinKey(key);
      repeatIntervalRef.current = window.setInterval(() => {
        sendBuiltinKey(key);
      }, REPEAT_INTERVAL_MS);
    }, REPEAT_DELAY_MS);
  };

  const handleRepeatMove = (e: React.PointerEvent) => {
    if (
      Math.abs(e.clientX - repeatStartRef.current.x) > MOVE_CANCEL_PX ||
      Math.abs(e.clientY - repeatStartRef.current.y) > MOVE_CANCEL_PX
    ) {
      stopRepeat();
    }
  };

  const visibleBuiltins = useMemo(() => {
    const hidden = new Set(config.hiddenBuiltins);
    return config.builtinOrder
      .filter((id) => !hidden.has(id))
      .map((id) => BUILTIN_KEY_MAP.get(id))
      .filter((k): k is BuiltinTerminalKey => Boolean(k));
  }, [config.builtinOrder, config.hiddenBuiltins]);

  const leadingKeys = useMemo(
    () =>
      LEADING_KEY_IDS.map((id) => BUILTIN_KEY_MAP.get(id)).filter((k): k is BuiltinTerminalKey =>
        Boolean(k),
      ),
    [],
  );
  const arrowKeys = useMemo(
    () =>
      ARROW_KEY_IDS.map((id) => BUILTIN_KEY_MAP.get(id)).filter((k): k is BuiltinTerminalKey =>
        Boolean(k),
      ),
    [],
  );
  const backspaceKey = BUILTIN_KEY_MAP.get('backspace');

  const visibleCustomKeys = useMemo(
    () => config.customKeys.filter((k) => !k.hidden),
    [config.customKeys],
  );

  const renderBuiltInButton = (key: BuiltinTerminalKey) => (
    <button
      key={key.id}
      type="button"
      disabled={!canSend}
      onMouseDown={(e) => e.preventDefault()}
      onPointerDown={(e) => {
        armRowKey(`builtin:${key.id}`);
        startRepeatForKey(key, e);
      }}
      onPointerMove={handleRepeatMove}
      onPointerUp={stopRepeat}
      onPointerCancel={stopRepeat}
      onPointerLeave={stopRepeat}
      onClick={(e) => {
        if (didRepeatRef.current) {
          didRepeatRef.current = false;
          settleRow();
          return;
        }
        fireRowKey(`builtin:${key.id}`, e, () => sendBuiltinKey(key));
      }}
      className={`h-8 min-w-[34px] px-[9px] rounded-[12px] bg-[#262626] active:opacity-70 text-[#fafafa] font-mono text-[13px] font-medium shrink-0 select-none inline-flex items-center justify-center transition-opacity ${
        !canSend ? 'opacity-40 pointer-events-none' : ''
      }`}
    >
      {key.label}
    </button>
  );

  const renderLatchKey = (mod: 'ctrl' | 'alt', label: string) => {
    const state = modifiers[mod];
    const visual =
      state === 'locked'
        ? 'bg-[#fafafa] text-[#0a0a0a] border border-transparent'
        : state === 'once'
          ? 'bg-[#262626] text-[#fafafa] border border-[#fafafa]'
          : 'bg-[#262626] text-[#fafafa] border border-transparent';
    return (
      <button
        key={mod}
        type="button"
        disabled={!canSend}
        onMouseDown={(e) => e.preventDefault()}
        onPointerDown={() => armRowKey(`mod:${mod}`)}
        onClick={(e) => fireRowKey(`mod:${mod}`, e, () => onToggleModifier(mod))}
        aria-pressed={state !== 'off'}
        className={`h-8 min-w-[34px] px-[9px] rounded-[12px] active:opacity-70 font-mono text-[13px] font-medium shrink-0 select-none inline-flex items-center justify-center transition-all ${visual} ${
          !canSend ? 'opacity-40 pointer-events-none' : ''
        }`}
      >
        {label}
      </button>
    );
  };

  return (
    <div className="md:hidden flex flex-col bg-[#171717] pb-[env(safe-area-inset-bottom)] shrink-0 z-20">
      {/* Hidden File Inputs */}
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

      {/* Row 1: Virtual Key Rail (46px) + Pinned right-side ⋯ More Keys button */}
      <div
        className="h-[46px] flex items-center gap-2 px-2 border-t border-white/[0.07] bg-[#171717]"
        onTouchStart={(e) => {
          clearSettleTimer();
          const t0 = e.touches[0];
          rowTouchRef.current = {
            down: true,
            moved: false,
            x: t0 ? t0.clientX : 0,
            y: t0 ? t0.clientY : 0,
          };
        }}
        onTouchMove={(e) => {
          const t0 = e.touches[0];
          if (!t0 || rowTouchRef.current.moved) return;
          if (
            Math.hypot(t0.clientX - rowTouchRef.current.x, t0.clientY - rowTouchRef.current.y) >
            MOVE_CANCEL_PX
          ) {
            rowTouchRef.current.moved = true;
            cancelRowPendingPresses();
          }
        }}
        onTouchEnd={() => {
          rowTouchRef.current.down = false;
          rowTouchRef.current.moved = false;
          clearSettleTimer();
          settleTimerRef.current = window.setTimeout(() => {
            settleTimerRef.current = null;
            commitShownSmartKeys();
          }, RELEASE_SETTLE_MS);
        }}
        onTouchCancel={() => {
          rowTouchRef.current.down = false;
          rowTouchRef.current.moved = false;
          cancelRowPendingPresses();
          settleRow();
        }}
      >
        {/* Scrollable key rail */}
        <div
          ref={scrollRef}
          onScroll={(e) => {
            const x = e.currentTarget.scrollLeft;
            if (Math.abs(x - lastScrollLeftRef.current) > 0.5) {
              lastScrollLeftRef.current = x;
              cancelRowPendingPresses();
            }
          }}
          className="flex-1 min-w-0 h-full flex items-center gap-2 overflow-x-auto no-scrollbar"
        >
          {/* Optional Smart Rail: Agent-contextual capsule at front of row */}
          {shownSmartKeys && (
            <>
              <div className="h-[40px] flex items-center gap-1 pl-2 pr-1 rounded-[16px] border border-[#fafafa]/[0.09] bg-[#1f1f1f] shrink-0">
                <span className="inline-flex items-center justify-center shrink-0 text-[#acacac]">
                  {shownSmartKeys.agent === 'codex' ? (
                    <OpenAIIcon className="w-[13px] h-[13px] text-[#fafafa]" />
                  ) : shownSmartKeys.agent === 'antigravity' ? (
                    <AntigravityIcon className="w-[13px] h-[13px]" />
                  ) : (
                    <Sparkles size={13} className="text-[#fafafa]" />
                  )}
                </span>
                {shownSmartKeys.keys.map((sk) => {
                  const word = sk.name ? smartKeyWord(sk.name) : null;
                  return (
                    <button
                      key={sk.id}
                      type="button"
                      disabled={!canSend}
                      onMouseDown={(e) => e.preventDefault()}
                      onPointerDown={() => armRowKey(`smart:${sk.id}`)}
                      onClick={(e) => fireRowKey(`smart:${sk.id}`, e, () => sendSmartKey(sk))}
                      className={`h-8 min-w-[34px] px-[9px] rounded-[12px] shrink-0 select-none inline-flex items-center justify-center transition-opacity active:opacity-70 ${
                        sk.primary
                          ? 'bg-[#e5e5e5] text-[#0a0a0a]'
                          : 'bg-[#262626] text-[#fafafa]'
                      } ${!canSend ? 'opacity-40 pointer-events-none' : ''}`}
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

          {/* 1. Leading keys: Esc, Tab */}
          {leadingKeys.map(renderBuiltInButton)}

          {/* 2. Latch modifiers: Ctrl, Alt */}
          {LATCH_MODIFIERS.map(({ id, label }) => renderLatchKey(id, label))}

          {/* 3. Grouped 4-arrow cluster (↑ | ↓ | ← | →) */}
          <div
            className={`h-8 inline-flex items-center rounded-[12px] bg-[#262626] overflow-hidden shrink-0 ${
              !canSend ? 'opacity-40 pointer-events-none' : ''
            }`}
          >
            {arrowKeys.map((key, idx) => (
              <button
                key={key.id}
                type="button"
                disabled={!canSend}
                onMouseDown={(e) => e.preventDefault()}
                onPointerDown={(e) => {
                  armRowKey(`arrow:${key.id}`);
                  startRepeatForKey(key, e);
                }}
                onPointerMove={handleRepeatMove}
                onPointerUp={stopRepeat}
                onPointerCancel={stopRepeat}
                onPointerLeave={stopRepeat}
                onClick={(e) => {
                  if (didRepeatRef.current) {
                    didRepeatRef.current = false;
                    settleRow();
                    return;
                  }
                  fireRowKey(`arrow:${key.id}`, e, () => sendBuiltinKey(key));
                }}
                aria-label={key.label}
                className={`w-[28px] h-8 inline-flex items-center justify-center font-mono text-[13px] font-medium text-[#fafafa] active:bg-[rgba(120,120,128,0.36)] select-none transition-colors ${
                  idx > 0 ? 'border-l border-[rgba(120,120,128,0.36)]' : ''
                }`}
              >
                {key.label}
              </button>
            ))}
          </div>

          {/* 4. Backspace (⌫) */}
          {backspaceKey && renderBuiltInButton(backspaceKey)}

          {/* 5. Paste icon key */}
          {showPaste && (
            <button
              type="button"
              disabled={!canSend}
              onMouseDown={(e) => e.preventDefault()}
              onPointerDown={() => armRowKey('paste')}
              onClick={(e) => fireRowKey('paste', e, () => void onPaste())}
              aria-label={t('terminal.paste', 'Paste')}
              className={`h-8 min-w-[34px] px-[9px] rounded-[12px] bg-[#262626] active:opacity-70 text-[#fafafa] shrink-0 select-none inline-flex items-center justify-center transition-opacity ${
                !canSend ? 'opacity-40 pointer-events-none' : ''
              }`}
            >
              <ClipboardPaste size={15} strokeWidth={2} className="text-[#fafafa]" />
            </button>
          )}

          {/* 6. Custom Keys (subtle border; long-press 400ms opens remove sheet) */}
          {visibleCustomKeys.map((item) => (
            <button
              key={item.id}
              type="button"
              disabled={!canSend}
              onMouseDown={(e) => e.preventDefault()}
              onPointerDown={(e) => {
                armRowKey(`custom:${item.id}`);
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
              onClick={(e) => {
                if (customLongPressedRef.current) {
                  customLongPressedRef.current = false;
                  settleRow();
                  return;
                }
                fireRowKey(`custom:${item.id}`, e, () => onSendSequence(item.bytes, item.pressEnter));
              }}
              className={`h-8 min-w-[34px] px-[9px] rounded-[12px] bg-[#262626] active:opacity-70 border border-[#fafafa]/[0.09] text-[#fafafa] font-mono text-[13px] font-medium shrink-0 select-none inline-flex items-center justify-center transition-opacity ${
                !canSend ? 'opacity-40 pointer-events-none' : ''
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>

        {/* Pinned outside scroll: ⋯ More keys button */}
        <button
          type="button"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            onDismissKeyboard();
            setMoreKeysOpen(true);
          }}
          aria-label={t('mobileMoreKeys.title', 'More keys')}
          className="h-8 min-w-[34px] px-[9px] rounded-[12px] bg-[#262626] active:opacity-70 text-[#fafafa] shrink-0 inline-flex items-center justify-center transition-opacity"
        >
          <Ellipsis size={16} strokeWidth={2.2} className="text-[#fafafa]" />
        </button>
      </div>

      {/* Row 2: Leading (+ / Hide keyboard) | Filled "Type into terminal" field | Trailing File button */}
      <div className="flex items-center gap-2 px-3 py-2 bg-[#171717]">
        {/* Leading 38x38 round button: hide keyboard when keyboard is up, otherwise + for Photo/File */}
        {kbOpen ? (
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={onDismissKeyboard}
            aria-label={t('mobileKeys.dismissKeyboard', 'Dismiss keyboard')}
            className="w-[38px] h-[38px] rounded-full bg-[#262626] active:opacity-70 flex items-center justify-center text-[#fafafa] shrink-0 select-none transition-opacity"
          >
            <span className="relative inline-flex items-start justify-center w-[18px] h-[18px]">
              <Keyboard size={15} strokeWidth={2} className="text-[#fafafa]" />
              <ChevronDown
                size={10}
                strokeWidth={2.5}
                className="text-[#fafafa] absolute -bottom-[2px]"
              />
            </span>
          </button>
        ) : (
          <button
            type="button"
            disabled={!canSend || uploadingFiles}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setAttachSheetOpen(true)}
            aria-label={
              uploadingFiles
                ? t('mobileMoreKeys.uploading', 'Uploading…')
                : t('terminal.attachPhotoOrFile', 'Attach a photo or file')
            }
            className={`w-[38px] h-[38px] rounded-full bg-[#262626] active:opacity-70 flex items-center justify-center text-[#fafafa] shrink-0 select-none transition-opacity ${
              !canSend || uploadingFiles ? 'opacity-40 pointer-events-none' : ''
            }`}
          >
            {uploadingFiles ? (
              <Loader2 size={17} strokeWidth={2.2} className="animate-spin text-[#acacac]" />
            ) : (
              <Plus size={19} strokeWidth={2} className="text-[#fafafa]" />
            )}
          </button>
        )}

        {/* Filled single-line live input field (44px, translucentFill, 16px mono, no border/label) */}
        <div
          onClick={() => {
            if (canSend) liveInputRef.current?.focus();
          }}
          className={`relative flex-1 min-w-0 min-h-[44px] flex items-center px-3 rounded-[12px] bg-[rgba(120,120,128,0.36)] cursor-text ${
            !canSend ? 'opacity-40 pointer-events-none' : ''
          }`}
        >
          <textarea
            ref={liveInputRef}
            rows={1}
            disabled={!canSend}
            value={liveValue}
            onChange={onLiveChange}
            onKeyDown={onLiveKeyDown}
            enterKeyHint="send"
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="none"
            spellCheck={false}
            placeholder={t('terminal.typeIntoTerminal', 'Type into terminal')}
            aria-label={t('terminal.liveInput', 'Live terminal input')}
            className="w-full bg-transparent font-mono text-[16px] leading-[22px] text-[#fafafa] placeholder:text-[#898989] focus:outline-none resize-none overflow-hidden whitespace-nowrap py-0 m-0"
          />
          {uploadingFiles && (
            <div className="pointer-events-none absolute inset-0 rounded-[12px] bg-[#262626] px-3 flex items-center">
              <span className="text-[14px] text-[#acacac] truncate">
                {t('mobileMoreKeys.uploading', 'Uploading…')}
              </span>
            </div>
          )}
        </div>

        {/* Trailing 38x38 round button: quick 1-tap File attach */}
        <button
          type="button"
          disabled={!canSend || uploadingFiles}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => fileInputRef.current?.click()}
          title={t('terminal.attachFile', 'Send File')}
          aria-label={t('terminal.attachFile', 'Send File')}
          className={`w-[38px] h-[38px] rounded-full bg-[#262626] active:opacity-70 flex items-center justify-center text-[#fafafa] shrink-0 select-none transition-opacity ${
            !canSend || uploadingFiles ? 'opacity-40 pointer-events-none' : ''
          }`}
        >
          <Paperclip size={17} strokeWidth={2.2} className="text-[#fafafa]" />
        </button>
      </div>

      {/* Attach Action Sheet (Photo / File), opened by leading + button */}
      <RetainedOverlay>{(attachSheetOpen) && <AnimatedBottomSheet
        open={attachSheetOpen}
        onClose={() => setAttachSheetOpen(false)}
        onAfterClose={() => {
          const run = attachAfterCloseRef.current;
          attachAfterCloseRef.current = null;
          run?.();
        }}
        zIndexClass="z-[120]"
        maxWidthClass="sm:max-w-[380px]"
      >
        <div className="px-4 pb-[calc(env(safe-area-inset-bottom)+16px)] space-y-2.5">
          <div className="rounded-[16px] bg-[#262626] overflow-hidden">
            <button
              type="button"
              onClick={() => {
                attachAfterCloseRef.current = () => imageInputRef.current?.click();
                setAttachSheetOpen(false);
              }}
              className="relative w-full min-h-[48px] px-4 py-2 flex items-center gap-3 text-left text-[15px] text-[#fafafa] active:bg-[rgba(120,120,128,0.36)] transition-colors cursor-pointer"
            >
              <span className="w-6 flex items-center justify-center shrink-0">
                <Image size={16} className="text-[#acacac]" />
              </span>
              <span>{t('mobileMoreKeys.photo', 'Photo')}</span>
              <span className="pointer-events-none absolute bottom-0 left-[52px] right-0 h-px bg-white/[0.07]" />
            </button>
            <button
              type="button"
              onClick={() => {
                attachAfterCloseRef.current = () => fileInputRef.current?.click();
                setAttachSheetOpen(false);
              }}
              className="w-full min-h-[48px] px-4 py-2 flex items-center gap-3 text-left text-[15px] text-[#fafafa] active:bg-[rgba(120,120,128,0.36)] transition-colors cursor-pointer"
            >
              <span className="w-6 flex items-center justify-center shrink-0">
                <Paperclip size={16} className="text-[#acacac]" />
              </span>
              <span>{t('mobileMoreKeys.file', 'File')}</span>
            </button>
          </div>
          <div className="rounded-[16px] bg-[#262626] overflow-hidden">
            <button
              type="button"
              onClick={() => setAttachSheetOpen(false)}
              className="w-full min-h-[48px] px-4 flex items-center justify-center text-[15px] font-medium text-[#fafafa] active:bg-[rgba(120,120,128,0.36)] transition-colors cursor-pointer"
            >
              {t('common.cancel', 'Cancel')}
            </button>
          </div>
        </div>
      </AnimatedBottomSheet>}</RetainedOverlay>

      {/* More keys sheet (opened by pinned ⋯ button) */}
      <MobileMoreKeysSheet
        open={moreKeysOpen}
        onClose={() => setMoreKeysOpen(false)}
        canSend={canSend}
        canPaste={showPaste}
        isAttaching={uploadingFiles}
        phoneDisplay={displayMode === 'phone'}
        builtInKeys={visibleBuiltins}
        customKeys={config.customKeys}
        onPaste={() => void onPaste()}
        onAttachImage={() => imageInputRef.current?.click()}
        onAttachFile={() => fileInputRef.current?.click()}
        onToggleDisplay={onToggleDisplayMode}
        onBuiltInKey={sendBuiltinKey}
        onSpecialKey={(id) => {
          const seq = encodeSpecialMoreKey(id);
          if (seq) onSendSequence(seq, false);
        }}
        onCustomKey={(item) => onSendSequence(item.bytes, item.pressEnter)}
        onDeleteCustomKey={(item) => setRemoveTarget(item)}
        onAddCustomKey={() => setAddModalOpen(true)}
      />

      {/* Add a key modal (Key combo | Text segmented control) */}
      <RetainedOverlay>{(addModalOpen) && <MobileCustomKeyModal
        open={addModalOpen}
        onClose={() => setAddModalOpen(false)}
        onAdd={addCustomKey}
      />}</RetainedOverlay>

      {/* Long-press Remove Custom Key Sheet */}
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
