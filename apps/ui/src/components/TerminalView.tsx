import React, { useEffect, useRef, useState } from 'react';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { WebglAddon } from '@xterm/addon-webgl';
import { api, CLIENT_ID } from '../api/client';
import {
  attachTerminalTouchGestures,
  clampTerminalFontSize,
  computeTerminalDiff,
  createRafWriter,
  createTerminalFrameFreezer,
  type RafWriter,
} from '../utils/terminalGestures';
import { loadSettings, saveSettings, TakoSettings } from '../utils/settings';
import { MobileDriverOverlay } from './MobileDriverOverlay';
import { useTranslation } from '../i18n';
import { ArrowDown, Check, ClipboardPaste, Copy, CornerDownLeft, Ellipsis, Eye, FileUp, Hand, ImagePlus, Keyboard, Loader2, Maximize2, Paperclip, RefreshCw, Trash2, X } from 'lucide-react';

interface TerminalViewProps {
  terminalId: string;
  cwd?: string;
  accountName?: string;
  pid?: number;
  active: boolean;
  onStatusChange?: (status: 'running' | 'exited', role: 'controller' | 'viewer') => void;
}

const TEXT_ENCODER = new TextEncoder();

const MOBILE_KEYS: { label: string; seq: string; resetInput?: boolean }[] = [
  { label: 'Esc', seq: '\x1b', resetInput: true },
  { label: 'Shift+Tab', seq: '\x1b[Z' },
  { label: 'Tab', seq: '\t' },
  { label: 'Ctrl+C', seq: '\x03', resetInput: true },
  { label: '↑', seq: '\x1b[A' },
  { label: '↓', seq: '\x1b[B' },
  { label: '←', seq: '\x1b[D' },
  { label: '→', seq: '\x1b[C' },
  { label: '/', seq: '/' },
  { label: '@', seq: '@' },
  { label: '|', seq: '|' },
  { label: '~', seq: '~' },
  { label: '-', seq: '-' },
];

const MORE_KEY_GROUPS: {
  title: string;
  items: { label: string; seq: string; resetInput?: boolean }[];
}[] = [
  {
    title: 'Control',
    items: [
      { label: 'Ctrl+C', seq: '\x03', resetInput: true },
      { label: 'Ctrl+D', seq: '\x04', resetInput: true },
      { label: 'Ctrl+L', seq: '\x0c' },
      { label: 'Ctrl+Z', seq: '\x1a', resetInput: true },
      { label: 'Ctrl+R', seq: '\x12', resetInput: true },
      { label: 'Ctrl+A', seq: '\x01' },
      { label: 'Ctrl+E', seq: '\x05' },
      { label: 'Ctrl+W', seq: '\x17' },
      { label: 'Ctrl+U', seq: '\x15', resetInput: true },
    ],
  },
  {
    title: 'Navigation & Edit',
    items: [
      { label: 'Shift+Tab', seq: '\x1b[Z' },
      { label: 'Home', seq: '\x1b[H' },
      { label: 'End', seq: '\x1b[F' },
      { label: 'PgUp', seq: '\x1b[5~' },
      { label: 'PgDn', seq: '\x1b[6~' },
      { label: 'Del', seq: '\x1b[3~' },
      { label: 'Ins', seq: '\x1b[2~' },
      { label: '⌫', seq: '\x7f' },
      { label: 'Space', seq: ' ' },
    ],
  },
  {
    title: 'Symbols',
    items: [
      { label: '/', seq: '/' },
      { label: '@', seq: '@' },
      { label: '!', seq: '!' },
      { label: '|', seq: '|' },
      { label: '~', seq: '~' },
      { label: '-', seq: '-' },
      { label: ':', seq: ':' },
      { label: '\\', seq: '\\' },
      { label: '"', seq: '"' },
      { label: '`', seq: '`' },
    ],
  },
  {
    title: 'Function Keys',
    items: [
      { label: 'F1', seq: '\x1bOP' },
      { label: 'F2', seq: '\x1bOQ' },
      { label: 'F3', seq: '\x1bOR' },
      { label: 'F4', seq: '\x1bOS' },
      { label: 'F5', seq: '\x1b[15~' },
      { label: 'F6', seq: '\x1b[17~' },
      { label: 'F7', seq: '\x1b[18~' },
      { label: 'F8', seq: '\x1b[19~' },
      { label: 'F9', seq: '\x1b[20~' },
      { label: 'F10', seq: '\x1b[21~' },
      { label: 'F11', seq: '\x1b[23~' },
      { label: 'F12', seq: '\x1b[24~' },
    ],
  },
];

function loadSavedFontSize(): number {
  return clampTerminalFontSize(loadSettings().fontSize);
}

export const TerminalView: React.FC<TerminalViewProps> = React.memo(({
  terminalId,
  active,
  onStatusChange,
}) => {
  const { t } = useTranslation();
  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const termRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const seqRef = useRef<number>(0);
  const fontSizeRef = useRef<number>(loadSavedFontSize());
  const renderedFontSizeRef = useRef<number>(fontSizeRef.current);
  const lastSentSizeRef = useRef<{ cols: number; rows: number }>({ cols: 0, rows: 0 });
  const mobileHeightRef = useRef<number>(0);
  const mobileVisibleHeightRef = useRef<number>(0);
  const mobileUserPanPxRef = useRef<number>(0);
  const rafWriterRef = useRef<RafWriter | null>(null);
  const scrollLockRef = useRef<{
    until: number;
    toBottom: boolean;
    distanceFromBottom: number;
    anchorText: string;
    anchorOffset: number;
  }>({ until: 0, toBottom: true, distanceFromBottom: 0, anchorText: '', anchorOffset: 0 });

  const [role, setRole] = useState<'controller' | 'viewer'>('controller');
  const [controllerClientId, setControllerClientId] = useState<string>('');
  const [controllerDevice, setControllerDevice] = useState<'desktop' | 'mobile' | ''>('');
  const [heldAtPhoneFit, setHeldAtPhoneFit] = useState<boolean>(false);
  const [connState, setConnState] = useState<'connecting' | 'connected' | 'reconnecting' | 'exited'>('connecting');
  const [dims, setDims] = useState<{ cols: number; rows: number }>({ cols: 120, rows: 36 });
  const [flashTakeControl, setFlashTakeControl] = useState(false);
  const [showScrollBottom, setShowScrollBottom] = useState(false);
  const [mobileKbOpen, setMobileKbOpen] = useState(false);
  const [zoomHudSize, setZoomHudSize] = useState<number | null>(null);
  const zoomHudTimerRef = useRef<number | undefined>(undefined);
  const [liveValue, setLiveValue] = useState('');
  const livePrevRef = useRef('');
  const liveInputRef = useRef<HTMLTextAreaElement | null>(null);

  const clientDeviceRef = useRef<'desktop' | 'mobile'>(
    window.innerWidth < 768 || /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent)
      ? 'mobile'
      : 'desktop',
  );
  const roleRef = useRef(role);
  roleRef.current = role;
  const controllerDeviceRef = useRef(controllerDevice);
  controllerDeviceRef.current = controllerDevice;
  const heldAtPhoneFitRef = useRef(heldAtPhoneFit);
  heldAtPhoneFitRef.current = heldAtPhoneFit;

  const sendPtyResize = (cols: number, rows: number): boolean => {
    if (roleRef.current !== 'controller') return false;
    if (cols === lastSentSizeRef.current.cols && rows === lastSentSizeRef.current.rows) return false;
    lastSentSizeRef.current = { cols, rows };
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: 'resize', cols, rows }));
      return true;
    }
    return false;
  };

  const syncMobileKeyboardShift = () => {
    const el = containerRef.current;
    const term = termRef.current;
    if (!el) return;
    const fullH = mobileHeightRef.current;
    const visH = mobileVisibleHeightRef.current;
    if (window.innerWidth >= 768 || fullH <= 0 || visH <= 0 || fullH - visH <= 4) {
      mobileUserPanPxRef.current = 0;
      if (el.style.top !== '0px') el.style.top = '0px';
      return;
    }

    const maxShift = Math.max(0, fullH - visH);
    if (!term || term.rows <= 0) {
      el.style.top = '0px';
      return;
    }

    const buf = term.buffer.active;
    let activeScreenRow = buf.cursorY;
    // Scan from bottom of visible grid upward for any non-empty line BELOW the cursor
    // (e.g. Codex CLI bottom status/help bar or TUI footer) when scrolled to bottom,
    // except on alternate screen where full-screen TUI handles its own footer.
    if (buf.type === 'normal' && buf.baseY - buf.viewportY <= 1) {
      for (let r = term.rows - 1; r > activeScreenRow; r--) {
        const line = buf.getLine(buf.viewportY + r);
        if (line && line.translateToString(true).trim().length > 0) {
          activeScreenRow = r;
          break;
        }
      }
    }

    const padTop = 6;
    const padBottom = 10;
    const rowHeight = Math.max(12, (fullH - padTop - padBottom) / Math.max(1, term.rows));
    const activeBottomPx = Math.min(fullH, padTop + (activeScreenRow + 1) * rowHeight + padBottom);
    // Only push the canvas up by the exact amount needed to keep the active line visible above the keyboard!
    // If content only occupies the top half (activeBottomPx <= visH), autoShift is 0 -> top lines NEVER get pushed off-screen!
    const autoShift = Math.max(0, Math.min(maxShift, Math.round(activeBottomPx - visH)));

    const minPan = -autoShift;
    const maxPan = maxShift - autoShift;
    if (mobileUserPanPxRef.current < minPan) mobileUserPanPxRef.current = minPan;
    if (mobileUserPanPxRef.current > maxPan) mobileUserPanPxRef.current = maxPan;

    const totalShift = Math.round(autoShift + mobileUserPanPxRef.current);
    const nextTop = `${-totalShift}px`;
    if (el.style.top !== nextTop) {
      el.style.top = nextTop;
    }
  };

  const syncResizeIfController = () => {
    if (!fitRef.current || !termRef.current) return;
    // Never un-park Desktop's xterm grid while a phone is driving or the PTY is held at phone fit.
    const isParkedAtPhoneGrid =
      clientDeviceRef.current === 'desktop' &&
      (controllerDeviceRef.current === 'mobile' || heldAtPhoneFitRef.current);
    if (window.innerWidth < 768 && mobileHeightRef.current === 0 && wrapperRef.current && containerRef.current) {
      const wh = wrapperRef.current.clientHeight;
      if (wh >= 10) {
        mobileHeightRef.current = Math.round(wh);
        mobileVisibleHeightRef.current = mobileHeightRef.current;
        containerRef.current.style.height = `${mobileHeightRef.current}px`;
      }
    }
    // If the terminal was mounted while hidden (display: none), xterm's _charSizeService measured 0x0 cells.
    // Re-measure character size whenever visible so fitAddon.fit() and WebGL canvas never stay 0x0 (black)!
    const core = (termRef.current as unknown as {
      _core?: {
        _charSizeService?: { measure?: () => void };
        _renderService?: { dimensions?: unknown; handleCharSizeChanged?: () => void };
        viewport?: { syncScrollArea?: (immediate?: boolean) => void };
      };
    })._core;
    if (!core?._renderService?.dimensions) return;
    try {
      core._charSizeService?.measure?.();
      core._renderService?.handleCharSizeChanged?.();
      if (!isParkedAtPhoneGrid) {
        fitRef.current.fit();
      }
      core.viewport?.syncScrollArea?.(true);
      if (termRef.current.rows > 0) {
        termRef.current.refresh(0, termRef.current.rows - 1);
      }
      if (roleRef.current === 'controller' && !isParkedAtPhoneGrid) {
        sendPtyResize(termRef.current.cols, termRef.current.rows);
      }
    } catch {
      // Guard against FitAddon reading _renderService.dimensions after teardown
    }
  };

  const flashZoomHud = (size: number) => {
    if (zoomHudTimerRef.current) clearTimeout(zoomHudTimerRef.current);
    setZoomHudSize(size);
    zoomHudTimerRef.current = window.setTimeout(() => setZoomHudSize(null), 700);
  };

  const findAnchorLine = (term: Terminal, anchorText: string, expectedLine: number): number => {
    if (!anchorText) return -1;
    const buf = term.buffer.active;
    const total = buf.length;
    const center = Math.max(0, Math.min(total - 1, expectedLine));
    for (let delta = 0; delta < total; delta++) {
      const up = center - delta;
      if (up >= 0 && up < total) {
        const line = buf.getLine(up)?.translateToString(true);
        if (line && line.includes(anchorText)) return up;
      }
      if (delta > 0) {
        const down = center + delta;
        if (down >= 0 && down < total) {
          const line = buf.getLine(down)?.translateToString(true);
          if (line && line.includes(anchorText)) return down;
        }
      }
    }
    return -1;
  };

  const enforceLockedScroll = (term: Terminal) => {
    const lock = scrollLockRef.current;
    if (performance.now() >= lock.until) return;
    const buf = term.buffer.active;
    const bufSvc = (term as unknown as { _core?: { _bufferService?: { isUserScrolling: boolean } } })._core
      ?._bufferService;
    if (lock.toBottom) {
      if (bufSvc) bufSvc.isUserScrolling = false;
      if (buf.viewportY !== buf.baseY) term.scrollToBottom();
      return;
    }
    if (buf.type !== 'normal') return;
    const fallbackLine = Math.max(0, buf.baseY - lock.distanceFromBottom);
    const found = lock.anchorText ? findAnchorLine(term, lock.anchorText, fallbackLine) : -1;
    const target = found >= 0 ? Math.max(0, found - lock.anchorOffset) : fallbackLine;
    if (Math.abs(buf.viewportY - target) > 1) {
      term.scrollToLine(target);
    }
    if (buf.baseY - buf.viewportY <= 1 && bufSvc) {
      bufSvc.isUserScrolling = false;
    }
  };

  const clearPreviewTransform = () => {
    const el = containerRef.current;
    if (!el) return;
    el.style.transform = '';
    el.style.transformOrigin = '';
    el.style.willChange = '';
  };

  const setPreviewTransform = (targetFontSize: number) => {
    const el = containerRef.current;
    if (!el) return;
    const baseFont = renderedFontSizeRef.current;
    if (Math.abs(targetFontSize - baseFont) < 0.05) {
      clearPreviewTransform();
      return;
    }
    const scale = targetFontSize / baseFont;
    el.style.transformOrigin = '0% 100%';
    el.style.willChange = 'transform';
    el.style.transform = `scale(${scale.toFixed(4)})`;
  };

  // Single-stage zoom commit:
  // 1) Synchronously probe exact proposed {cols, rows} via FitAddon without painting a stretched intermediate frame.
  // 2) Keep the smooth CSS scale preview on screen while ConPTY/Codex streams its ESC[3J repaint into rafWriter's hold buffer.
  // 3) Once the repaint has arrived, swap fontSize + fit() + write(payload) + restore scroll in ONE single render!
  const applyFontSize = (nextSize: number, showHud = true, persist = true) => {
    const clamped = clampTerminalFontSize(nextSize);
    if (showHud) flashZoomHud(clamped);
    if (clamped === fontSizeRef.current) {
      setPreviewTransform(clamped);
      return;
    }
    fontSizeRef.current = clamped;
    if (persist) {
      saveSettings({ fontSize: clamped });
    }
    const term = termRef.current;
    const fitAddon = fitRef.current;
    if (!term || !fitAddon) return;

    const now = performance.now();
    // Latch scroll state ONLY if not already mid-zoom (prevents rapid 2nd zoom from sampling a half-wiped buffer at line 0!)
    if (now >= scrollLockRef.current.until) {
      const buf = term.buffer.active;
      const isNormal = buf.type === 'normal';
      const wasAtBottom = !isNormal || buf.viewportY >= buf.baseY - 2;
      const distanceFromBottom = isNormal ? Math.max(0, buf.baseY - buf.viewportY) : 0;

      let anchorText = '';
      let anchorOffset = 0;
      if (!wasAtBottom && isNormal) {
        let bestScore = 0;
        for (let row = 0; row < term.rows; row++) {
          const txt = buf.getLine(buf.viewportY + row)?.translateToString(true).trim() ?? '';
          const alnum = txt.replace(/[^a-zA-Z0-9\u00C0-\u024F\u1E00-\u1EFF]/g, '').length;
          if (alnum >= 10 && alnum > bestScore) {
            bestScore = alnum;
            anchorText = txt.slice(0, 14);
            anchorOffset = row;
          }
        }
      }
      scrollLockRef.current = {
        until: now + 2200,
        toBottom: wasAtBottom,
        distanceFromBottom,
        anchorText,
        anchorOffset,
      };
    } else {
      scrollLockRef.current.until = now + 2200;
    }

    // If Desktop is parked at phone grid, update fontSize visually without un-parking cols/rows.
    const isParkedAtPhoneGrid =
      clientDeviceRef.current === 'desktop' &&
      (controllerDeviceRef.current === 'mobile' || heldAtPhoneFitRef.current);
    if (isParkedAtPhoneGrid) {
      renderedFontSizeRef.current = clamped;
      term.options.fontSize = clamped;
      return;
    }

    // Probe exact target dimensions synchronously and restore rendered fontSize in the same tick
    // so WebGL never paints an intermediate "stretched" local reflow before PTY repaint arrives.
    const renderedFont = renderedFontSizeRef.current;
    term.options.fontSize = clamped;
    const proposed = fitAddon.proposeDimensions();
    term.options.fontSize = renderedFont;

    setPreviewTransform(clamped);

    const targetCols = proposed?.cols ?? term.cols;
    const targetRows = proposed?.rows ?? term.rows;
    const willResizePty = sendPtyResize(targetCols, targetRows);

    // Phase 1 (before parsing buffered payload, while RenderService & Viewport are frozen):
    // resize the internal buffer grid to (targetCols, targetRows) so incoming cursor positions
    // and line wraps in payload match the new dimensions without clearing the WebGL canvas yet.
    const prepareBufferForParse = () => {
      if (!termRef.current) return;
      if (termRef.current.cols !== targetCols || termRef.current.rows !== targetRows) {
        termRef.current.resize(targetCols, targetRows);
      }
    };

    // Phase 2 (after 100% of payload is parsed, right before RenderService & Viewport unfreeze):
    // remove CSS scale preview, apply the new fontSize + fitAddon.fit(), and lock final ydisp
    // so Viewport.syncScrollArea(true) and WebGL paint ONCE at the final position!
    const commitFontAndScrollAfterParse = () => {
      if (!termRef.current || !fitRef.current) return;
      const targetFont = fontSizeRef.current;
      renderedFontSizeRef.current = targetFont;
      clearPreviewTransform();
      termRef.current.options.fontSize = targetFont;
      fitRef.current.fit();
      enforceLockedScroll(termRef.current);
    };

    if (rafWriterRef.current) {
      rafWriterRef.current.beginResizeHold(willResizePty, prepareBufferForParse, commitFontAndScrollAfterParse);
    } else {
      prepareBufferForParse();
      commitFontAndScrollAfterParse();
    }
  };

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const isMobile = window.innerWidth < 768;
    const initSettings = loadSettings();
    fontSizeRef.current = clampTerminalFontSize(initSettings.fontSize);
    renderedFontSizeRef.current = fontSizeRef.current;
    const term = new Terminal({
      cursorBlink: initSettings.cursorBlink,
      cursorStyle: initSettings.cursorStyle,
      cursorInactiveStyle: initSettings.cursorStyle === 'block' ? 'outline' : initSettings.cursorStyle,
      fontSize: fontSizeRef.current,
      fontFamily: initSettings.fontFamily,
      fontWeight: '400',
      fontWeightBold: '700',
      drawBoldTextInBrightColors: true,
      scrollSensitivity: 1.15,
      fastScrollSensitivity: 5,
      scrollOnUserInput: true,
      allowTransparency: false,
      minimumContrastRatio: 3,
      theme: {
        background: '#282c34',
        foreground: '#e6e8ec',
        cursor: '#e6e8ec',
        cursorAccent: '#282c34',
        selectionBackground: '#5a7898',
        selectionForeground: '#ffffff',
        black: '#1d1f21',
        red: '#cc6666',
        green: '#b5bd68',
        yellow: '#f0c674',
        blue: '#81a2be',
        magenta: '#b294bb',
        cyan: '#8abeb7',
        white: '#c5c8c6',
        brightBlack: '#666666',
        brightRed: '#d54e53',
        brightGreen: '#b9ca4a',
        brightYellow: '#e7c547',
        brightBlue: '#7aa6da',
        brightMagenta: '#c397d8',
        brightCyan: '#70c0b1',
        brightWhite: '#eaeaea',
      },
      scrollback: isMobile ? initSettings.scrollbackMobile : initSettings.scrollbackDesktop,
    });
    const fitAddon = new FitAddon();
    term.loadAddon(fitAddon);
    term.open(el);

    let webglAddon: WebglAddon | null = null;
    try {
      const webgl = new WebglAddon();
      webgl.onContextLoss(() => {
        try {
          webgl.dispose();
        } catch {
          // ignore webgl dispose error
        }
      });
      term.loadAddon(webgl);
      webglAddon = webgl;
    } catch {
      // Graceful fallback to default DOM renderer
    }
    fitAddon.fit();

    termRef.current = term;
    fitRef.current = fitAddon;

    const viewportEl = el.querySelector('.xterm-viewport') as HTMLElement | null;
    const cancelScrollLock = () => {
      scrollLockRef.current.until = 0;
    };
    const onTrustedWheel = (ev: WheelEvent) => {
      if ((ev.ctrlKey || ev.metaKey) && !ev.altKey && ev.deltaY !== 0) {
        ev.preventDefault();
        ev.stopPropagation();
        const step = ev.deltaY < 0 ? 1 : -1;
        const next = clampTerminalFontSize(Math.round((fontSizeRef.current + step) * 2) / 2);
        if (next !== fontSizeRef.current) {
          applyFontSize(next, true, loadSettings().syncTerminalZoomToGlobal);
        }
        return;
      }
      if (ev.isTrusted) cancelScrollLock();
    };
    el.addEventListener('wheel', onTrustedWheel, { capture: true, passive: false });
    const frameFreezer = createTerminalFrameFreezer(term, () => enforceLockedScroll(term));
    const syncScrollBadge = () => {
      // Never fight xterm during a frozen multi-line parse (term.onScroll fires on every \n!)
      if (frameFreezer.isFrozen()) return;
      const buf = term.buffer.active;
      if (buf.type !== 'normal') {
        setShowScrollBottom((prev) => (prev ? false : prev));
        return;
      }
      const awayByBuf = buf.baseY - buf.viewportY > 2;
      const awayByDom = viewportEl
        ? viewportEl.scrollHeight - viewportEl.scrollTop - viewportEl.clientHeight > 28
        : awayByBuf;
      const away = awayByBuf && awayByDom;
      setShowScrollBottom((prev) => (prev === away ? prev : away));
    };
    const scrollDisp = term.onScroll(syncScrollBadge);
    viewportEl?.addEventListener('scroll', syncScrollBadge, { passive: true });
    const rafWriter = createRafWriter(
      term,
      () => {
        enforceLockedScroll(term);
        syncScrollBadge();
        syncMobileKeyboardShift();
      },
      (frozen, onUnfreeze) => frameFreezer.setHoldFreeze(frozen, onUnfreeze),
    );
    rafWriterRef.current = rafWriter;

    const cursorDisp = term.onCursorMove(() => {
      if (!frameFreezer.isFrozen()) {
        syncMobileKeyboardShift();
      }
    });

    const dataDisp = term.onData((data) => sendRawSequence(data));

    // Smart copy/paste keybindings (Windows/Linux/macOS):
    // - Ctrl+C / Cmd+C: copies when text is selected, otherwise sends normal SIGINT (^C)
    // - Ctrl+Shift+C / Ctrl+Insert: always copies selection (never sends ^C)
    // - Ctrl+V / Cmd+V: lets browser fire native `paste` event (intercepted below for text + images)
    // - Ctrl+Shift+V / Shift+Insert: triggers clipboard paste directly (text + images)
    term.attachCustomKeyEventHandler((ev: KeyboardEvent) => {
      if (ev.type !== 'keydown') return true;
      const key = ev.key.toLowerCase();
      const ctrlOrMeta = (ev.ctrlKey || ev.metaKey) && !ev.altKey;

      // Copy: Ctrl+Shift+C or Ctrl+Insert
      if ((ctrlOrMeta && ev.shiftKey && key === 'c') || (ev.ctrlKey && !ev.shiftKey && !ev.altKey && ev.key === 'Insert')) {
        if (term.hasSelection()) {
          ev.preventDefault();
          void clipboardActionsRef.current.copySelection();
        }
        return false;
      }

      // Smart Ctrl+C / Cmd+C: copy if selection exists, else pass ^C through to PTY
      if (ctrlOrMeta && !ev.shiftKey && key === 'c') {
        if (term.hasSelection()) {
          ev.preventDefault();
          void clipboardActionsRef.current.copySelection();
          return false;
        }
        return true;
      }

      // Paste: Ctrl+V / Cmd+V — return false so xterm doesn't emit raw ^V;
      // do NOT preventDefault so browser fires native `paste` event handled below (supports both text & images).
      if (ctrlOrMeta && !ev.shiftKey && key === 'v') {
        return false;
      }

      // Paste: Ctrl+Shift+V or Shift+Insert — trigger async clipboard read directly
      if ((ctrlOrMeta && ev.shiftKey && key === 'v') || (!ev.ctrlKey && !ev.metaKey && ev.shiftKey && !ev.altKey && ev.key === 'Insert')) {
        ev.preventDefault();
        void clipboardActionsRef.current.pasteFromClipboard();
        return false;
      }

      // Let global Ctrl+Shift+F (Explorer Contents search) bubble to window without sending ^F to PTY
      if (ctrlOrMeta && ev.shiftKey && key === 'f') {
        return false;
      }

      // Font size zoom: Ctrl/Cmd + (+/=), (-), (0 to reset to global setting or 14px)
      if (ctrlOrMeta && (key === '+' || key === '=' || key === '-' || key === '_' || key === '0')) {
        ev.preventDefault();
        const curSettings = loadSettings();
        const next =
          key === '0'
            ? clampTerminalFontSize(curSettings.syncTerminalZoomToGlobal ? 14 : curSettings.fontSize)
            : clampTerminalFontSize(
                Math.round((fontSizeRef.current + (key === '-' || key === '_' ? -1 : 1)) * 2) / 2,
              );
        applyFontSize(next, true, curSettings.syncTerminalZoomToGlobal);
        return false;
      }

      return true;
    });

    // Capture-phase native `paste` handler on terminal container:
    // - Local desktop + clipboard image: forward Ctrl+V (\x16) to PTY so native TUI agents
    //   (agy, codex, etc.) read the Windows clipboard directly and attach [Image #1].
    // - Remote/LAN or non-image files: upload to host temp dir and inject via bracketed paste.
    // - Text: forward via term.paste for bracketed paste.
    const isLocalClient = (() => {
      const h = window.location.hostname;
      return h === 'localhost' || h === '127.0.0.1' || h === '::1' || h === 'wails.localhost' || h === '';
    })();

    const onNativePaste = (ev: ClipboardEvent) => {
      const cd = ev.clipboardData;
      if (!cd) return;
      const files: File[] = [];
      if (cd.items) {
        for (let i = 0; i < cd.items.length; i++) {
          const item = cd.items[i];
          if (item.kind === 'file') {
            const f = item.getAsFile();
            if (f) files.push(f);
          }
        }
      }
      if (files.length > 0) {
        ev.preventDefault();
        ev.stopPropagation();
        const allImages = files.every((f) => f.type.startsWith('image/'));
        if (isLocalClient && allImages) {
          clipboardActionsRef.current.sendCtrlV();
        } else {
          void clipboardActionsRef.current.uploadFiles(files);
        }
        return;
      }
      const text = cd.getData('text/plain');
      if (text) {
        ev.preventDefault();
        ev.stopPropagation();
        term.paste(text);
      }
    };
    el.addEventListener('paste', onNativePaste, true);

    const onContextMenu = (ev: MouseEvent) => {
      ev.preventDefault();
      if (ev.shiftKey) {
        setTermContextMenu({
          x: Math.min(ev.clientX, window.innerWidth - 188),
          y: Math.min(ev.clientY, window.innerHeight - 168),
          hasSelection: term.hasSelection(),
        });
        return;
      }
      if (term.hasSelection()) {
        void clipboardActionsRef.current.copySelection();
      } else {
        void clipboardActionsRef.current.pasteFromClipboard();
      }
    };
    el.addEventListener('contextmenu', onContextMenu);

    let cancelled = false;
    let exited = false;
    let reconnectTimer: number | undefined;

    const connect = async (isReconnect: boolean) => {
      if (cancelled) return;
      setConnState(isReconnect ? 'reconnecting' : 'connecting');
      try {
        const { ticket } = await api.wsTicket();
        if (cancelled) return;
        const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
        const dev = clientDeviceRef.current;
        const url = `${proto}//${location.host}/api/v1/terminals/${terminalId}/stream?client_id=${encodeURIComponent(CLIENT_ID)}&device=${dev}&after_seq=${seqRef.current}&redraw=${isReconnect ? 'true' : 'false'}&ticket=${encodeURIComponent(ticket)}`;
        const ws = new WebSocket(url);
        ws.binaryType = 'arraybuffer';
        wsRef.current = ws;

        const parkGridAtPhoneDims = (cols?: number, rows?: number, devKind?: string, held?: boolean) => {
          if (clientDeviceRef.current !== 'desktop') return;
          if ((devKind === 'mobile' || held) && cols && rows && cols > 0 && rows > 0) {
            try {
              if (term.cols !== cols || term.rows !== rows) {
                term.resize(cols, rows);
              }
            } catch {
              // ignore resize on disposed terminal
            }
          }
        };

        ws.onopen = () => setConnState('connected');
        ws.onmessage = (ev) => {
          if (ev.data instanceof ArrayBuffer) {
            const bytes = new Uint8Array(ev.data);
            seqRef.current += bytes.byteLength;
            rafWriter.write(bytes);
            return;
          }
          if (typeof ev.data !== 'string') return;
          try {
            const msg = JSON.parse(ev.data);
            switch (msg.type) {
              case 'hello':
                roleRef.current = msg.role;
                controllerDeviceRef.current = msg.controller_device || '';
                heldAtPhoneFitRef.current = Boolean(msg.held_at_phone_fit);
                setRole(msg.role);
                setControllerClientId(msg.controller_client_id || '');
                setControllerDevice(msg.controller_device || '');
                setHeldAtPhoneFit(Boolean(msg.held_at_phone_fit));
                setDims({ cols: msg.cols, rows: msg.rows });
                if (typeof msg.seq === 'number') seqRef.current = msg.seq;
                if (msg.status === 'exited') {
                  exited = true;
                  setConnState('exited');
                }
                onStatusChangeRef.current?.(msg.status, msg.role);
                if (msg.role === 'controller') {
                  try {
                    fitAddon.fit();
                  } catch {
                    // ignore fit on disposed or hidden terminal
                  }
                  lastSentSizeRef.current = { cols: term.cols, rows: term.rows };
                  ws.send(JSON.stringify({ type: 'resize', cols: term.cols, rows: term.rows }));
                } else {
                  parkGridAtPhoneDims(msg.cols, msg.rows, msg.controller_device, Boolean(msg.held_at_phone_fit));
                }
                break;
              case 'control_changed':
                roleRef.current = msg.role;
                controllerDeviceRef.current = msg.controller_device || '';
                heldAtPhoneFitRef.current = Boolean(msg.held_at_phone_fit);
                setRole(msg.role);
                setControllerClientId(msg.controller_client_id || '');
                setControllerDevice(msg.controller_device || '');
                setHeldAtPhoneFit(Boolean(msg.held_at_phone_fit));
                if (msg.cols && msg.rows) setDims({ cols: msg.cols, rows: msg.rows });
                onStatusChangeRef.current?.('running', msg.role);
                if (msg.role === 'controller') {
                  lastSentSizeRef.current = { cols: 0, rows: 0 };
                  requestAnimationFrame(() => {
                    if (!cancelled) syncResizeIfController();
                  });
                } else {
                  parkGridAtPhoneDims(msg.cols, msg.rows, msg.controller_device, Boolean(msg.held_at_phone_fit));
                }
                break;
              case 'replay_end':
                requestAnimationFrame(() => {
                  if (cancelled) return;
                  try {
                    term.scrollToBottom();
                    syncScrollBadge();
                    syncMobileKeyboardShift();
                  } catch {
                    // ignore if terminal already disposed
                  }
                });
                break;
              case 'resized':
                setDims({ cols: msg.cols, rows: msg.rows });
                if (roleRef.current !== 'controller') {
                  parkGridAtPhoneDims(
                    msg.cols,
                    msg.rows,
                    controllerDeviceRef.current,
                    heldAtPhoneFitRef.current,
                  );
                }
                break;
              case 'exited':
                exited = true;
                setConnState('exited');
                term.writeln(`\r\n\x1b[90m[Process exited with code ${msg.exit_code ?? 0}]\x1b[0m`);
                onStatusChangeRef.current?.('exited', roleRef.current);
                break;
            }
          } catch {
            // ignore malformed control frame
          }
        };
        ws.onclose = () => {
          if (!cancelled && !exited) {
            setConnState('reconnecting');
            reconnectTimer = window.setTimeout(() => connect(true), 1500);
          }
        };
      } catch {
        if (!cancelled) {
          setConnState('reconnecting');
          reconnectTimer = window.setTimeout(() => connect(true), 2000);
        }
      }
    };

    connect(false);

    let lastW = 0;
    let lastH = 0;
    let resizeTimer: number | undefined;
    const ro = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect;
      if (!rect || rect.width < 10 || rect.height < 10) return;
      const widthChanged = Math.abs(rect.width - lastW) >= 2;
      const heightChanged = Math.abs(rect.height - lastH) >= 2;
      if (!widthChanged && !heightChanged) return;

      const isMobileViewport = window.innerWidth < 768;
      if (isMobileViewport) {
        // Lock terminal height once per viewport width (only reset on initial mount or orientation change).
        // Because containerRef is anchored to top:0 and shifted only by the exact active content height
        // inside overflow-hidden wrapperRef, keyboard open/close NEVER resizes WebGL or ConPTY -> 0% flicker,
        // and sparse content at the top is NEVER pushed off-screen by empty bottom rows!
        const needsInit = mobileHeightRef.current === 0 || widthChanged;
        if (needsInit) {
          mobileHeightRef.current = Math.round(rect.height);
          el.style.height = `${mobileHeightRef.current}px`;
        } else if (rect.height > mobileHeightRef.current) {
          mobileHeightRef.current = Math.round(rect.height);
          el.style.height = `${mobileHeightRef.current}px`;
        }
        mobileVisibleHeightRef.current = Math.round(rect.height);
        const kbOpen = mobileHeightRef.current - rect.height > 120;
        if (!kbOpen) {
          mobileUserPanPxRef.current = 0;
        }
        setMobileKbOpen((prev) => (prev === kbOpen ? prev : kbOpen));
        syncMobileKeyboardShift();
        if (!needsInit) {
          lastH = rect.height;
          return;
        }
      } else {
        el.style.height = '100%';
        el.style.top = '0px';
        mobileUserPanPxRef.current = 0;
        setMobileKbOpen(false);
      }

      lastW = rect.width;
      lastH = rect.height;
      if (roleRef.current !== 'controller') return;

      if (resizeTimer) clearTimeout(resizeTimer);
      resizeTimer = window.setTimeout(() => {
        if (cancelled || !termRef.current) return;
        const vp = el.querySelector('.xterm-viewport') as HTMLElement | null;
        const buf = termRef.current.buffer.active;
        const wasAtBottom = vp
          ? vp.scrollHeight - vp.scrollTop - vp.clientHeight <= 32
          : buf.viewportY >= buf.baseY - 2;
        const distanceFromBottom = buf.type === 'normal' ? buf.baseY - buf.viewportY : 0;
        syncResizeIfController();
        if (wasAtBottom) {
          termRef.current.scrollToBottom();
          requestAnimationFrame(() => termRef.current?.scrollToBottom());
        } else if (termRef.current.buffer.active.type === 'normal') {
          const next = termRef.current.buffer.active;
          termRef.current.scrollLines(next.baseY - distanceFromBottom - next.viewportY);
        }
      }, 100);
    });
    if (wrapperRef.current) ro.observe(wrapperRef.current);

    const detachTouch = attachTerminalTouchGestures(el, {
      getTerminal: () => termRef.current,
      getFontSize: () => fontSizeRef.current,
      onPinchPreview: (previewSize) => {
        setPreviewTransform(previewSize);
        if (zoomHudTimerRef.current) clearTimeout(zoomHudTimerRef.current);
        setZoomHudSize(clampTerminalFontSize(previewSize));
      },
      onPinchEnd: (committedSize) => {
        if (committedSize !== null) {
          applyFontSize(committedSize, true, loadSettings().syncTerminalZoomToGlobal);
        } else {
          setPreviewTransform(fontSizeRef.current);
          if (zoomHudTimerRef.current) clearTimeout(zoomHudTimerRef.current);
          zoomHudTimerRef.current = window.setTimeout(() => setZoomHudSize(null), 500);
        }
      },
      onUserScroll: cancelScrollLock,
      onVerticalPan: (dy: number) => {
        // When mobile keyboard is open and the fixed-height canvas is taller than the visible window,
        // let 1-finger vertical drag pan the visible window over the canvas before scrolling xterm buffer!
        const fullH = mobileHeightRef.current;
        const visH = mobileVisibleHeightRef.current;
        if (window.innerWidth >= 768 || fullH - visH <= 4) return 0;
        const elNow = containerRef.current;
        const currentShift = elNow ? -parseFloat(elNow.style.top || '0') || 0 : 0;
        const maxShift = Math.max(0, fullH - visH);
        // dy > 0 means finger moves down -> reveal upper part of canvas (reduce shift)
        // dy < 0 means finger moves up -> reveal lower part of canvas (increase shift)
        const targetShift = Math.max(0, Math.min(maxShift, currentShift - dy));
        const consumedShift = currentShift - targetShift;
        if (Math.abs(consumedShift) > 0.1) {
          mobileUserPanPxRef.current -= consumedShift;
          syncMobileKeyboardShift();
          return consumedShift;
        }
        return 0;
      },
      onTap: () => {
        if (window.innerWidth < 768 && liveInputRef.current) {
          liveInputRef.current.focus();
        } else {
          termRef.current?.focus();
        }
      },
    });

    return () => {
      cancelled = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (resizeTimer) clearTimeout(resizeTimer);
      if (zoomHudTimerRef.current) clearTimeout(zoomHudTimerRef.current);
      detachTouch();
      clearPreviewTransform();
      el.removeEventListener('wheel', onTrustedWheel, { capture: true });
      el.removeEventListener('paste', onNativePaste, true);
      el.removeEventListener('contextmenu', onContextMenu);
      rafWriter.dispose();
      rafWriterRef.current = null;
      frameFreezer.dispose();
      cursorDisp.dispose();
      scrollDisp.dispose();
      viewportEl?.removeEventListener('scroll', syncScrollBadge);
      ro.disconnect();
      dataDisp.dispose();
      wsRef.current?.close();
      termRef.current = null;
      fitRef.current = null;
      // Neutralize xterm's pending post-open setTimeout(() => viewport.syncScrollArea()) before dispose()
      // so React StrictMode dev double-invoke never crashes inside Viewport.syncScrollArea reading _renderService.dimensions
      const core = (term as unknown as {
        _core?: { viewport?: { syncScrollArea?: (immediate?: boolean) => void } };
      })._core;
      if (core?.viewport) {
        core.viewport.syncScrollArea = () => {};
      }
      try {
        webglAddon?.dispose();
      } catch {
        // @xterm/addon-webgl can throw reading _isDisposed on teardown
      }
      try {
        term.dispose();
      } catch {
        // Guard React unmount from xterm addon teardown errors
      }
    };
  }, [terminalId]);

  useEffect(() => {
    const onSettingsUpdated = (ev: Event) => {
      const next = (ev as CustomEvent<TakoSettings>).detail;
      const term = termRef.current;
      if (!next || !term) return;
      term.options.fontFamily = next.fontFamily;
      term.options.cursorStyle = next.cursorStyle;
      term.options.cursorInactiveStyle = next.cursorStyle === 'block' ? 'outline' : next.cursorStyle;
      term.options.cursorBlink = next.cursorBlink;
      term.options.scrollback = window.innerWidth < 768 ? next.scrollbackMobile : next.scrollbackDesktop;
      if (Math.abs(next.fontSize - fontSizeRef.current) >= 0.1) {
        applyFontSize(next.fontSize, false, false);
      } else {
        syncResizeIfController();
      }
    };
    window.addEventListener('tako:settings-updated', onSettingsUpdated);
    return () => window.removeEventListener('tako:settings-updated', onSettingsUpdated);
  }, []);

  useEffect(() => {
    if (active && termRef.current) {
      if (window.innerWidth >= 768) {
        termRef.current.focus();
      }
      syncResizeIfController();
      const raf = requestAnimationFrame(() => {
        syncResizeIfController();
      });
      return () => cancelAnimationFrame(raf);
    }
  }, [active]);

  const onStatusChangeRef = useRef(onStatusChange);
  onStatusChangeRef.current = onStatusChange;
  const flashControlTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (flashControlTimerRef.current !== null) {
        window.clearTimeout(flashControlTimerRef.current);
      }
    };
  }, []);

  const resetLiveInput = () => {
    livePrevRef.current = '';
    setLiveValue('');
  };

  const sendRawSequence = (seq: string) => {
    if (roleRef.current !== 'controller') {
      // On mobile, deliberate typing automatically reclaims control from Desktop (matching reference UX).
      if (clientDeviceRef.current === 'mobile') {
        void handleTakeControl(true).then(() => {
          if (wsRef.current?.readyState === WebSocket.OPEN) {
            wsRef.current.send(TEXT_ENCODER.encode(seq));
          }
        });
        return;
      }
      setFlashTakeControl(true);
      if (flashControlTimerRef.current !== null) {
        window.clearTimeout(flashControlTimerRef.current);
      }
      flashControlTimerRef.current = window.setTimeout(() => {
        flashControlTimerRef.current = null;
        setFlashTakeControl(false);
      }, 600);
      return;
    }
    if (mobileUserPanPxRef.current !== 0) {
      mobileUserPanPxRef.current = 0;
      syncMobileKeyboardShift();
    }
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(TEXT_ENCODER.encode(seq));
    }
  };

  const [ctrlArmed, setCtrlArmed] = useState(false);
  const [moreKeysOpen, setMoreKeysOpen] = useState(false);

  const handleLiveChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    const raw = e.target.value;
    if (ctrlArmed && raw.length > livePrevRef.current.length) {
      const added = raw.slice(livePrevRef.current.length);
      const ch = added[added.length - 1];
      if (ch && /^[a-zA-Z]$/.test(ch)) {
        const ctrlChar = String.fromCharCode(ch.toUpperCase().charCodeAt(0) - 64);
        setCtrlArmed(false);
        resetLiveInput();
        sendRawSequence(ctrlChar);
        return;
      }
      setCtrlArmed(false);
    }
    // If mobile virtual keyboard inserts a newline instead of firing Enter keydown
    if (raw.includes('\n')) {
      const cleaned = raw.replace(/\r?\n/g, '');
      const diff = computeTerminalDiff(livePrevRef.current, cleaned);
      if (diff) sendRawSequence(diff);
      resetLiveInput();
      sendRawSequence('\r');
      return;
    }
    const diff = computeTerminalDiff(livePrevRef.current, raw);
    livePrevRef.current = raw;
    setLiveValue(raw);
    if (diff) {
      sendRawSequence(diff);
    }
  };

  const handleLiveKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      resetLiveInput();
      sendRawSequence('\r');
    } else if (e.key === 'Backspace' && livePrevRef.current === '') {
      e.preventDefault();
      sendRawSequence('\x7f');
    } else if (e.key === 'Tab') {
      e.preventDefault();
      sendRawSequence('\t');
    } else if (e.key === 'Escape') {
      e.preventDefault();
      resetLiveInput();
      sendRawSequence('\x1b');
    }
  };

  const imageInputRef = useRef<HTMLInputElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [attachMenuOpen, setAttachMenuOpen] = useState(false);
  const [uploadingFiles, setUploadingFiles] = useState(false);
  const [attachStatus, setAttachStatus] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const attachStatusTimerRef = useRef<number | null>(null);
  const [termContextMenu, setTermContextMenu] = useState<{
    x: number;
    y: number;
    hasSelection: boolean;
  } | null>(null);

  const showAttachNotice = (kind: 'ok' | 'err', text: string) => {
    setAttachStatus({ kind, text });
    if (attachStatusTimerRef.current) window.clearTimeout(attachStatusTimerRef.current);
    attachStatusTimerRef.current = window.setTimeout(() => setAttachStatus(null), 2600);
  };

  const uploadFilesArray = async (files: File[]) => {
    if (files.length === 0) return;
    setAttachMenuOpen(false);
    setUploadingFiles(true);
    try {
      const res = await api.uploadTerminalFiles(terminalId, files);
      const paths = (res.items ?? []).map((item) =>
        /\s/.test(item.path) ? `"${item.path}"` : item.path,
      );
      if (paths.length > 0) {
        resetLiveInput();
        const joined = paths.join(' ');
        if (termRef.current) {
          termRef.current.paste(joined);
        } else {
          sendRawSequence(joined + ' ');
        }
        const label =
          res.items.length === 1
            ? t('terminal.attachedSingle', 'Attached {{name}}', { name: res.items[0].name })
            : t('terminal.attachedMultiple', 'Attached {{count}} files', { count: res.items.length });
        showAttachNotice('ok', label);
      }
    } catch (err: any) {
      showAttachNotice('err', err?.message || t('terminal.uploadFailed', 'Upload failed'));
    } finally {
      setUploadingFiles(false);
      if (imageInputRef.current) imageInputRef.current.value = '';
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleUploadFiles = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    await uploadFilesArray(Array.from(fileList));
  };

  const copySelectionToClipboard = async () => {
    const term = termRef.current;
    if (!term || !term.hasSelection()) return;
    const text = term.getSelection();
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      term.clearSelection();
    } catch {
      // Fallback for non-HTTPS contexts
      try {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
        term.clearSelection();
      } catch {
        // ignore fallback error
      }
    }
  };

  const pasteFromClipboard = async () => {
    // Try rich clipboard first so pasted screenshots/images upload cleanly
    if (navigator.clipboard && 'read' in navigator.clipboard) {
      try {
        const items = await navigator.clipboard.read();
        const imageFiles: File[] = [];
        for (const item of items) {
          const imgType = item.types.find((tp) => tp.startsWith('image/'));
          if (imgType) {
            const blob = await item.getType(imgType);
            const ext = imgType.split('/')[1]?.replace(/[^a-z0-9]/gi, '') || 'png';
            imageFiles.push(new File([blob], `pasted-image.${ext}`, { type: imgType }));
          }
        }
        if (imageFiles.length > 0) {
          const h = window.location.hostname;
          const isLocal = h === 'localhost' || h === '127.0.0.1' || h === '::1' || h === 'wails.localhost' || h === '';
          if (isLocal) {
            resetLiveInput();
            sendRawSequence('\x16');
          } else {
            await uploadFilesArray(imageFiles);
          }
          return;
        }
      } catch {
        // Fall back to plain text readText()
      }
    }
    try {
      const txt = await navigator.clipboard.readText();
      if (txt) {
        resetLiveInput();
        if (termRef.current) {
          termRef.current.paste(txt);
        } else {
          sendRawSequence(txt);
        }
      }
    } catch {
      // Clipboard API requires secure context (HTTPS / localhost)
    }
  };

  const clipboardActionsRef = useRef({
    copySelection: copySelectionToClipboard,
    pasteFromClipboard,
    uploadFiles: uploadFilesArray,
    sendCtrlV: () => {
      resetLiveInput();
      sendRawSequence('\x16');
    },
  });
  clipboardActionsRef.current = {
    copySelection: copySelectionToClipboard,
    pasteFromClipboard,
    uploadFiles: uploadFilesArray,
    sendCtrlV: () => {
      resetLiveInput();
      sendRawSequence('\x16');
    },
  };

  useEffect(() => {
    if (!termContextMenu) return;
    const close = () => setTermContextMenu(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setTermContextMenu(null);
    };
    window.addEventListener('mousedown', close);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', close);
      window.removeEventListener('keydown', onKey);
    };
  }, [termContextMenu]);

  const handleMobilePaste = async () => {
    await pasteFromClipboard();
  };

  const handleTakeControl = async (withFit: boolean) => {
    let fitPayload: { cols: number; rows: number } | undefined;
    if (withFit && active && fitRef.current && termRef.current) {
      try {
        const proposed = fitRef.current.proposeDimensions();
        if (proposed && proposed.cols > 0 && proposed.rows > 0) {
          fitRef.current.fit();
          fitPayload = { cols: termRef.current.cols, rows: termRef.current.rows };
          lastSentSizeRef.current = { cols: fitPayload.cols, rows: fitPayload.rows };
        }
      } catch {
        // ignore fit on hidden or disposed terminal
      }
    } else if (withFit) {
      // Tab is currently hidden: force a fresh desktop resize when it becomes active next.
      lastSentSizeRef.current = { cols: 0, rows: 0 };
    }
    await api.takeControl(terminalId, fitPayload, clientDeviceRef.current);
    setHeldAtPhoneFit(false);
    if (active) {
      requestAnimationFrame(() => {
        syncResizeIfController();
        termRef.current?.focus();
      });
    }
  };

  // Support "Restore all" (held-fit only, never cutting an active phone) and "Take back all"
  // Backend handles all terminals (including unmounted tabs); mounted desktop panes refit cleanly.
  useEffect(() => {
    if (clientDeviceRef.current !== 'desktop') return;
    const onPhoneFitAction = (ev: Event) => {
      const mode = (ev as CustomEvent<{ mode?: 'restore-all' | 'take-back-all' }>).detail?.mode;
      if (mode === 'restore-all') {
        if (heldAtPhoneFitRef.current && controllerDeviceRef.current !== 'mobile') {
          void handleTakeControl(true);
        }
      } else if (mode === 'take-back-all') {
        if (controllerDeviceRef.current === 'mobile' || heldAtPhoneFitRef.current) {
          void handleTakeControl(true);
        }
      }
    };
    window.addEventListener('tako:phone-fit-action', onPhoneFitAction);
    return () => window.removeEventListener('tako:phone-fit-action', onPhoneFitAction);
  }, [terminalId, active]);

  const showMobileDriverOverlay =
    clientDeviceRef.current === 'desktop' &&
    connState !== 'exited' &&
    (controllerDevice === 'mobile' || heldAtPhoneFit);

  return (
    <div className="flex flex-col h-full w-full bg-[#282c34]" style={{ display: active ? 'flex' : 'none' }}>
      {role === 'viewer' && !showMobileDriverOverlay && connState !== 'exited' && (
        <div
          className={`flex items-center justify-between px-3 py-1.5 text-xs border-b transition-colors ${
            flashTakeControl ? 'bg-amber-500/25 border-amber-400 text-amber-200' : 'bg-zinc-900/90 border-zinc-800 text-zinc-300'
          }`}
        >
          <span className="flex items-center gap-2">
            <Eye className="w-3.5 h-3.5 text-amber-400" />
            {t('terminal.viewOnly', 'View only ({{cols}}×{{rows}})', { cols: dims.cols, rows: dims.rows })}
          </span>
          <div className="flex items-center gap-2">
            <button
              onClick={() => handleTakeControl(false)}
              className="px-2 py-0.5 rounded bg-emerald-600 hover:bg-emerald-500 text-white font-medium flex items-center gap-1 cursor-pointer"
            >
              <Hand className="w-3 h-3" /> {t('terminal.takeControl', 'Take Control')}
            </button>
            <button
              onClick={() => handleTakeControl(true)}
              className="px-2 py-0.5 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-200 border border-zinc-700 flex items-center gap-1 cursor-pointer"
            >
              <Maximize2 className="w-3 h-3" /> {t('terminal.fit', 'Fit')}
            </button>
          </div>
        </div>
      )}

      {connState === 'reconnecting' && (
        <div className="flex items-center gap-2 px-3 py-1 text-xs bg-amber-950/60 border-b border-amber-800/60 text-amber-300">
          <RefreshCw className="w-3 h-3 animate-spin" /> {t('terminal.reconnecting', 'Reconnecting to terminal...')}
        </div>
      )}

      <div ref={wrapperRef} className="flex-1 min-h-0 w-full relative overflow-hidden">
        <div ref={containerRef} className="absolute top-0 left-0 right-0 h-full overflow-hidden" />
        {showMobileDriverOverlay && (
          <MobileDriverOverlay
            mode={controllerDevice === 'mobile' ? 'driving' : 'held'}
            driverClientId={controllerDevice === 'mobile' ? (controllerClientId || null) : null}
            onAction={() => handleTakeControl(true)}
            onAllAction={async () => {
              const isDriving = controllerDevice === 'mobile';
              await api.phoneControlAll(isDriving ? 'take_back_all' : 'restore_all');
              window.dispatchEvent(
                new CustomEvent('tako:phone-fit-action', {
                  detail: {
                    mode: isDriving ? 'take-back-all' : 'restore-all',
                  },
                }),
              );
            }}
          />
        )}
        {zoomHudSize !== null && (
          <div className="pointer-events-none absolute top-3 left-1/2 -translate-x-1/2 z-30 px-3 py-1 rounded-full bg-zinc-900/90 border border-zinc-700/80 text-zinc-100 text-xs font-mono shadow-lg backdrop-blur-xs">
            {zoomHudSize}px
          </div>
        )}
        {attachStatus && (
          <div
            className={`pointer-events-none absolute bottom-3 left-1/2 -translate-x-1/2 z-30 flex items-center gap-2 px-3 py-1.5 rounded-xl border text-xs font-medium shadow-lg backdrop-blur-md max-w-[90%] ${
              attachStatus.kind === 'ok'
                ? 'bg-[#1f1f1f]/95 border-white/[0.12] text-[#f0f0f0]'
                : 'bg-red-950/95 border-red-800/70 text-red-200'
            }`}
          >
            {attachStatus.kind === 'ok' && <Check className="w-3.5 h-3.5 text-emerald-400 shrink-0" />}
            <span className="truncate">{attachStatus.text}</span>
          </div>
        )}
        {termContextMenu && (
          <div
            style={{ top: termContextMenu.y, left: termContextMenu.x }}
            onMouseDown={(e) => e.stopPropagation()}
            className="fixed z-50 w-44 rounded-[10px] p-1 tako-menu text-xs text-[#e5e5e5] space-y-0.5"
          >
            <button
              type="button"
              disabled={!termContextMenu.hasSelection}
              onClick={() => {
                setTermContextMenu(null);
                void copySelectionToClipboard();
                termRef.current?.focus();
              }}
              className="w-full flex items-center justify-between px-2.5 py-1.5 rounded-md hover:bg-white/14 disabled:opacity-40 disabled:hover:bg-transparent text-left cursor-pointer"
            >
              <span className="flex items-center gap-2">
                <Copy className="size-3.5 text-[#acacac]" />
                <span>{t('terminal.copy', 'Copy')}</span>
              </span>
              <span className="text-[10px] text-[#737373] font-mono">Ctrl+C</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setTermContextMenu(null);
                void pasteFromClipboard();
                termRef.current?.focus();
              }}
              className="w-full flex items-center justify-between px-2.5 py-1.5 rounded-md hover:bg-white/14 text-left cursor-pointer"
            >
              <span className="flex items-center gap-2">
                <ClipboardPaste className="size-3.5 text-[#acacac]" />
                <span>{t('terminal.paste', 'Paste')}</span>
              </span>
              <span className="text-[10px] text-[#737373] font-mono">Ctrl+V</span>
            </button>
            <div className="-mx-1 my-1 h-px bg-white/10" />
            <button
              type="button"
              onClick={() => {
                setTermContextMenu(null);
                termRef.current?.selectAll();
                termRef.current?.focus();
              }}
              className="w-full flex items-center justify-between px-2.5 py-1.5 rounded-md hover:bg-white/14 text-left cursor-pointer"
            >
              <span>{t('terminal.selectAll', 'Select All')}</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setTermContextMenu(null);
                termRef.current?.clear();
                termRef.current?.focus();
              }}
              className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-md hover:bg-white/14 text-[#acacac] hover:text-[#f0f0f0] text-left cursor-pointer"
            >
              <Trash2 className="size-3.5" />
              <span>{t('terminal.clear', 'Clear')}</span>
            </button>
          </div>
        )}
        {showScrollBottom && (
          <button
            type="button"
            onClick={() => {
              termRef.current?.scrollToBottom();
              setShowScrollBottom(false);
            }}
            title={t('terminal.scrollToBottomTooltip', 'Scroll to bottom')}
            className="absolute right-3 bottom-3 z-20 p-2 rounded-full bg-zinc-900/90 hover:bg-emerald-600 text-zinc-200 hover:text-white border border-zinc-700 shadow-lg backdrop-blur-xs cursor-pointer"
          >
            <ArrowDown className="w-4 h-4" />
          </button>
        )}
      </div>

      {/* Tako-style Mobile Bottom Dock: Quick Keys on top + Attach + Always-visible Live Input at bottom */}
      <div
        className={`md:hidden relative shrink-0 flex flex-col gap-2.5 px-3 pt-2.5 border-t border-white/[0.07] bg-[#171717] ${
          mobileKbOpen ? 'pb-2' : 'pb-[max(1.5rem,env(safe-area-inset-bottom))]'
        }`}
      >
        {/* Hidden Native Photo & File Pickers */}
        <input
          ref={imageInputRef}
          type="file"
          accept="image/*"
          multiple
          className="hidden"
          onChange={(e) => void handleUploadFiles(e.target.files)}
        />
        <input
          ref={fileInputRef}
          type="file"
          multiple
          className="hidden"
          onChange={(e) => void handleUploadFiles(e.target.files)}
        />

        {/* Attach Popover (Photo / Image vs Any File) */}
        {attachMenuOpen && (
          <>
            <div
              className="fixed inset-0 z-30"
              onClick={() => setAttachMenuOpen(false)}
            />
            <div className="absolute left-3 bottom-[calc(100%+6px)] z-40 w-52 rounded-[12px] p-1.5 tako-menu text-xs text-[#f0f0f0] space-y-1">
              <button
                type="button"
                onClick={() => {
                  setAttachMenuOpen(false);
                  imageInputRef.current?.click();
                }}
                className="w-full flex items-center gap-2.5 px-3 py-2.5 rounded-lg hover:bg-white/[0.08] active:bg-white/[0.12] text-left cursor-pointer"
              >
                <ImagePlus className="w-4 h-4 text-[#acacac] shrink-0" />
                <span>{t('terminal.attachImage', 'Photo / Image')}</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setAttachMenuOpen(false);
                  fileInputRef.current?.click();
                }}
                className="w-full flex items-center gap-2.5 px-3 py-2.5 rounded-lg hover:bg-white/[0.08] active:bg-white/[0.12] text-left cursor-pointer"
              >
                <FileUp className="w-4 h-4 text-[#acacac] shrink-0" />
                <span>{t('terminal.attachFile', 'Send File')}</span>
              </button>
            </div>
          </>
        )}

        {/* More Keys Drawer Popover (Control, Navigation, Symbols, F1-F12, Font Size) */}
        {moreKeysOpen && (
          <>
            <div
              className="fixed inset-0 z-30"
              onClick={() => setMoreKeysOpen(false)}
            />
            <div className="absolute left-3 right-3 bottom-[calc(100%+6px)] z-40 max-h-[58dvh] overflow-y-auto rounded-[12px] p-3 tako-menu text-xs text-[#f0f0f0] space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-[#acacac]">
                  {t('terminal.moreKeysTitle', 'Terminal Keys')}
                </span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => applyFontSize(fontSizeRef.current - 1)}
                    className="px-2.5 py-1 rounded-lg bg-[#262626] active:bg-[#353535] border border-white/[0.08] text-[11px] font-medium text-[#f0f0f0]"
                  >
                    A-
                  </button>
                  <button
                    type="button"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => applyFontSize(fontSizeRef.current + 1)}
                    className="px-2.5 py-1 rounded-lg bg-[#262626] active:bg-[#353535] border border-white/[0.08] text-[11px] font-medium text-[#f0f0f0]"
                  >
                    A+
                  </button>
                  <button
                    type="button"
                    onClick={() => setMoreKeysOpen(false)}
                    aria-label={t('common.close', 'Close')}
                    className="p-1 rounded-lg text-[#acacac] hover:text-[#f0f0f0] active:bg-white/[0.08]"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
              </div>
              {MORE_KEY_GROUPS.map((group) => (
                <div key={group.title} className="space-y-1.5">
                  <div className="text-[10.5px] font-medium text-[#737373]">{group.title}</div>
                  <div className="flex flex-wrap gap-1.5">
                    {group.items.map((k) => (
                      <button
                        key={`${group.title}-${k.label}`}
                        type="button"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => {
                          if (k.resetInput) resetLiveInput();
                          sendRawSequence(k.seq);
                        }}
                        className="px-2.5 py-1.5 rounded-lg bg-[#262626] active:bg-[#353535] border border-white/[0.07] text-[#f0f0f0] text-xs font-medium min-w-[38px]"
                      >
                        {k.label}
                      </button>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </>
        )}

        {/* Row 1: Horizontally scrollable Quick Keys + Sticky Ctrl + More Keys */}
        <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar">
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={handleMobilePaste}
            className="px-3 py-2 rounded-xl bg-[#262626] active:bg-[#353535] border border-white/[0.06] text-[#f0f0f0] text-xs font-medium shrink-0"
          >
            {t('terminal.paste', 'Paste')}
          </button>
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              setCtrlArmed((v) => !v);
              liveInputRef.current?.focus();
            }}
            aria-pressed={ctrlArmed}
            className={`px-3 py-2 rounded-xl border text-xs font-medium shrink-0 transition-colors ${
              ctrlArmed
                ? 'bg-[#f0f0f0] border-[#f0f0f0] text-[#0a0a0a]'
                : 'bg-[#262626] active:bg-[#353535] border-white/[0.06] text-[#f0f0f0]'
            }`}
          >
            Ctrl
          </button>
          {MOBILE_KEYS.map((k) => (
            <button
              key={k.label}
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                if (k.resetInput) {
                  resetLiveInput();
                }
                sendRawSequence(k.seq);
              }}
              className="px-3 py-2 rounded-xl bg-[#262626] active:bg-[#353535] border border-white/[0.06] text-[#f0f0f0] text-xs font-medium shrink-0"
            >
              {k.label}
            </button>
          ))}
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              setAttachMenuOpen(false);
              setMoreKeysOpen((v) => !v);
            }}
            aria-label={t('terminal.moreKeysTitle', 'More terminal keys')}
            className={`px-3 py-2 rounded-xl border text-xs font-medium shrink-0 flex items-center gap-1 ${
              moreKeysOpen
                ? 'bg-[#353535] border-white/[0.2] text-[#f0f0f0]'
                : 'bg-[#262626] active:bg-[#353535] border-white/[0.06] text-[#f0f0f0]'
            }`}
          >
            <Ellipsis className="w-4 h-4" />
          </button>
        </div>

        {/* Row 2: Attach Button + Always-visible Live Input Box + Enter Action Button */}
        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={uploadingFiles}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setAttachMenuOpen((v) => !v)}
            aria-label={t('terminal.attachTooltip', 'Attach photo or file')}
            className={`w-11 h-11 rounded-full border flex items-center justify-center shrink-0 transition-colors cursor-pointer ${
              attachMenuOpen
                ? 'bg-[#353535] border-white/[0.2] text-[#f0f0f0]'
                : 'bg-[#262626] active:bg-[#353535] border-white/[0.08] text-[#d4d4d4]'
            }`}
          >
            {uploadingFiles ? (
              <Loader2 className="w-5 h-5 animate-spin text-[#f0f0f0]" />
            ) : (
              <Paperclip className="w-5 h-5" />
            )}
          </button>
          <div
            onClick={() => liveInputRef.current?.focus()}
            className="flex-1 min-w-0 flex items-center gap-2.5 px-3.5 py-2 rounded-2xl bg-[#0a0a0a] border border-white/[0.1] focus-within:border-white/[0.25] cursor-text"
          >
            <Keyboard className="w-5 h-5 text-[#737373] shrink-0" />
            <div className="flex-1 min-w-0 flex flex-col">
              <span className="text-[11px] font-semibold text-[#e5e5e5] leading-tight select-none">
                {t('terminal.liveInput', 'Live input')}
              </span>
              <textarea
                ref={liveInputRef}
                rows={1}
                value={liveValue}
                onChange={handleLiveChange}
                onKeyDown={handleLiveKeyDown}
                enterKeyHint="send"
                autoComplete="off"
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                placeholder={t('terminal.tapToType', 'Tap to show keyboard')}
                className="w-full bg-transparent text-sm text-[#f0f0f0] placeholder:text-[#737373] focus:outline-none leading-snug resize-none overflow-hidden whitespace-nowrap"
              />
            </div>
          </div>
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              resetLiveInput();
              sendRawSequence('\r');
              liveInputRef.current?.focus();
            }}
            aria-label="Send Enter"
            className="w-11 h-11 rounded-full bg-[#262626] active:bg-[#353535] border border-white/[0.08] flex items-center justify-center text-[#f0f0f0] shrink-0"
          >
            <CornerDownLeft className="w-5 h-5" />
          </button>
        </div>
      </div>
    </div>
  );
});
