import type { Terminal } from '@xterm/xterm';

/**
 * Computes the minimal terminal backspace + text sequence to transform `prev` into `next`.
 * Uses NFC normalization and Unicode codepoint splitting so Vietnamese Telex/VNI IME edits
 * (e.g. "tieng" -> "tiếng") sync live to PTY with exact backspace counts and zero garbled accents.
 */
export function computeTerminalDiff(prev: string, next: string): string {
  if (prev === next) return '';
  const a = Array.from(prev.normalize('NFC'));
  const b = Array.from(next.normalize('NFC'));
  let i = 0;
  const minLen = Math.min(a.length, b.length);
  while (i < minLen && a[i] === b[i]) {
    i++;
  }
  const deleteCount = a.length - i;
  const added = b.slice(i).join('');
  return '\x7f'.repeat(deleteCount) + added;
}

const SYNC_START = [0x1b, 0x5b, 0x3f, 0x32, 0x30, 0x32, 0x36, 0x68]; // \x1b[?2026h
const SYNC_END = [0x1b, 0x5b, 0x3f, 0x32, 0x30, 0x32, 0x36, 0x6c];   // \x1b[?2026l
const ERASE_SCROLLBACK = [0x1b, 0x5b, 0x33, 0x4a];                   // \x1b[3J

function matchSeqAt(buf: Uint8Array, idx: number, seq: readonly number[]): boolean {
  if (idx + seq.length > buf.length) return false;
  for (let j = 0; j < seq.length; j++) {
    if (buf[idx + j] !== seq[j]) return false;
  }
  return true;
}

// Resize-hold timing. Codex CLI answers a resize with a quick viewport redraw, then ~160-400ms later
// wipes scrollback (ESC[3J) and reprints the transcript; plain shells send one short repaint.
const HOLD_IDLE_AFTER_ERASE_MS = 80;
const HOLD_IDLE_TUI_MS = 160;
const HOLD_IDLE_SHELL_MS = 60;
const HOLD_MAX_MS = 900;

export interface RafWriter {
  write(chunk: Uint8Array): void;
  /**
   * Holds all PTY output from now until the resize repaint has fully arrived, then:
   * 1) freezes RenderService + Viewport and runs `onBeforeParse` (e.g. term.resize(cols, rows)),
   * 2) parses the entire buffered repaint across xterm's time-slices while keeping canvas & scrollbar frozen,
   * 3) runs `onParsed` (to commit fontSize/fit/scroll) right before unfreezing RenderService + Viewport.
   */
  beginResizeHold(expectRepaint: boolean, onBeforeParse: () => void, onParsed: () => void): void;
  dispose(): void;
}

/**
 * Installs DEC Private Mode 2026 (?2026h / ?2026l) Synchronized Output & Resize Frame Freeze
 * directly on xterm.js v5's internal RenderService and Viewport (matching Tako's patched xterm v6).
 * While frozen, WebGL never paints half-wiped ESC[3J slices and the DOM scrollbar never clamps to 0.
 */
export function createTerminalFrameFreezer(term: Terminal, onBeforeUnfreeze?: () => void) {
  const core = (term as unknown as {
    _core?: {
      _renderService?: {
        _isPaused: boolean;
        _needsFullRefresh: boolean;
        _pausedResizeTask?: { flush: () => void };
        refreshRows: (start: number, end: number, isRedrawOnly?: boolean) => void;
      };
      viewport?: {
        _refreshAnimationFrame: number | null;
        _ignoreNextScrollEvent: boolean;
        syncScrollArea: (immediate?: boolean) => void;
      };
    };
  })._core;

  const rs = core?._renderService;
  const vp = core?.viewport;
  const origSyncScrollArea = vp ? vp.syncScrollArea.bind(vp) : null;

  let holdFrozen = false;
  let csiFrozen = false;
  let appliedFreeze = false;
  let csiSafetyTimer: number | null = null;
  let pendingUnfreezeAction: (() => void) | null = null;

  const clearCsiTimer = () => {
    if (csiSafetyTimer !== null) {
      clearTimeout(csiSafetyTimer);
      csiSafetyTimer = null;
    }
  };

  const syncFreezeState = () => {
    const shouldFreeze = holdFrozen || csiFrozen;
    if (shouldFreeze === appliedFreeze) {
      if (!shouldFreeze && pendingUnfreezeAction) {
        const act = pendingUnfreezeAction;
        pendingUnfreezeAction = null;
        act();
      }
      return;
    }
    appliedFreeze = shouldFreeze;

    if (shouldFreeze) {
      if (rs) rs._isPaused = true;
      if (vp) {
        if (vp._refreshAnimationFrame !== null) {
          cancelAnimationFrame(vp._refreshAnimationFrame);
          vp._refreshAnimationFrame = null;
        }
        vp.syncScrollArea = () => {};
      }
    } else {
      // 1) Unpause RenderService & flush any queued _pausedResizeTask FIRST so fontSize / fit()
      //    inside pendingUnfreezeAction resizes the WebGL renderer synchronously (never black!).
      if (rs) {
        rs._isPaused = false;
        rs._pausedResizeTask?.flush();
      }
      if (vp && origSyncScrollArea) {
        vp.syncScrollArea = origSyncScrollArea;
      }
      // 2) Commit new fontSize + fitAddon.fit() + locked scroll position
      const act = pendingUnfreezeAction;
      pendingUnfreezeAction = null;
      act?.();
      onBeforeUnfreeze?.();
      // 3) Sync DOM scrollbar and repaint WebGL ONCE with the new cell metrics
      if (vp && origSyncScrollArea) {
        vp._ignoreNextScrollEvent = true;
        origSyncScrollArea(true);
      }
      if (rs) {
        rs._pausedResizeTask?.flush();
        rs._needsFullRefresh = false;
        rs.refreshRows(0, Math.max(0, term.rows - 1));
      }
    }
  };

  // Hook CSI ? 2026 h (begin synchronized output) and CSI ? 2026 l (end synchronized output)
  // directly inside xterm's parser so multi-slice writes stay frozen until ?2026l is parsed.
  const hDisp = term.parser.registerCsiHandler({ prefix: '?', final: 'h' }, (params) => {
    for (let i = 0; i < params.length; i++) {
      if (params[i] === 2026) {
        clearCsiTimer();
        csiFrozen = true;
        syncFreezeState();
        csiSafetyTimer = window.setTimeout(() => {
          csiSafetyTimer = null;
          csiFrozen = false;
          syncFreezeState();
        }, 250);
        return false;
      }
    }
    return false;
  });

  const lDisp = term.parser.registerCsiHandler({ prefix: '?', final: 'l' }, (params) => {
    for (let i = 0; i < params.length; i++) {
      if (params[i] === 2026) {
        clearCsiTimer();
        csiFrozen = false;
        syncFreezeState();
        return false;
      }
    }
    return false;
  });

  return {
    isFrozen() {
      return appliedFreeze;
    },
    setHoldFreeze(frozen: boolean, onUnfreeze?: () => void) {
      if (onUnfreeze) pendingUnfreezeAction = onUnfreeze;
      holdFrozen = frozen;
      syncFreezeState();
    },
    dispose() {
      clearCsiTimer();
      pendingUnfreezeAction = null;
      holdFrozen = false;
      csiFrozen = false;
      if (appliedFreeze) {
        appliedFreeze = false;
        if (vp && origSyncScrollArea) vp.syncScrollArea = origSyncScrollArea;
        if (rs) rs._isPaused = false;
      }
      hDisp.dispose();
      lDisp.dispose();
    },
  };
}

/**
 * Coalesces incoming binary WebSocket chunks into a single term.write() per animation frame,
 * honors DEC Mode 2026 Synchronized Output (CSI ?2026h / ?2026l) with a 100ms safety cap,
 * and can hold a whole resize repaint so it is revealed in one piece.
 */
export function createRafWriter(
  term: Terminal,
  onAfterWrite?: () => void,
  onHoldFreezeChange?: (frozen: boolean, onUnfreeze?: () => void) => void,
): RafWriter {
  let queue: Uint8Array[] = [];
  let queuedBytes = 0;
  let rafId: number | null = null;
  let syncSafetyTimer: number | null = null;
  let inSyncUpdate = false;
  let everSawSync = false;
  let scanTail = new Uint8Array(0);

  let holding = false;
  let holdSawErase = false;
  let holdIdleTimer: number | null = null;
  let holdMaxTimer: number | null = null;
  let onHoldBeforeParse: (() => void) | null = null;
  let onHoldParsed: (() => void) | null = null;

  const clearTimer = (id: number | null) => {
    if (id !== null) clearTimeout(id);
    return null;
  };

  const takePayload = (): Uint8Array | null => {
    if (queue.length === 0) return null;
    let payload = queue[0];
    if (queue.length > 1) {
      payload = new Uint8Array(queuedBytes);
      let offset = 0;
      for (const c of queue) {
        payload.set(c, offset);
        offset += c.byteLength;
      }
    }
    queue = [];
    queuedBytes = 0;
    return payload;
  };

  const flush = () => {
    rafId = null;
    const payload = takePayload();
    if (payload) term.write(payload, onAfterWrite);
  };

  const scheduleFlush = () => {
    if (rafId === null) rafId = requestAnimationFrame(flush);
  };

  const scanControlSequences = (chunk: Uint8Array) => {
    let buf = chunk;
    if (scanTail.length > 0) {
      buf = new Uint8Array(scanTail.length + chunk.length);
      buf.set(scanTail, 0);
      buf.set(chunk, scanTail.length);
    }
    for (let i = 0; i < buf.length; i++) {
      if (buf[i] !== 0x1b) continue;
      if (matchSeqAt(buf, i, SYNC_START)) {
        inSyncUpdate = true;
        everSawSync = true;
        i += SYNC_START.length - 1;
      } else if (matchSeqAt(buf, i, SYNC_END)) {
        inSyncUpdate = false;
        i += SYNC_END.length - 1;
      } else if (matchSeqAt(buf, i, ERASE_SCROLLBACK)) {
        holdSawErase = true;
        // If ESC[3J (Erase Scrollback) arrives at ANY time (even if a resize hold already expired
        // on a slow Wi-Fi/CPU spike), automatically engage hold mode so the wipe is never rendered
        // until the following transcript burst completes!
        if (!holding) {
          holding = true;
          if (rafId !== null) {
            cancelAnimationFrame(rafId);
            rafId = null;
          }
          holdMaxTimer = clearTimer(holdMaxTimer);
          holdMaxTimer = window.setTimeout(releaseHold, HOLD_MAX_MS);
        }
        i += ERASE_SCROLLBACK.length - 1;
      }
    }
    const tailLen = Math.min(7, buf.length);
    scanTail = buf.slice(buf.length - tailLen);
  };

  const releaseHold = () => {
    holdIdleTimer = clearTimer(holdIdleTimer);
    holdMaxTimer = clearTimer(holdMaxTimer);
    holding = false;
    inSyncUpdate = false;
    const beforeParse = onHoldBeforeParse;
    const afterParse = onHoldParsed;
    onHoldBeforeParse = null;
    onHoldParsed = null;
    if (rafId !== null) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
    const payload = takePayload();
    if (payload) {
      // Freeze RenderService & Viewport across all 12ms parse slices of term.write(payload)
      // so ESC[3J wipe and intermediate lines never paint or clamp scrollTop to 0!
      onHoldFreezeChange?.(true);
      beforeParse?.();
      term.write(payload, () => {
        if (onHoldFreezeChange) {
          onHoldFreezeChange(false, afterParse ?? undefined);
        } else {
          afterParse?.();
        }
        onAfterWrite?.();
      });
    } else {
      beforeParse?.();
      afterParse?.();
      onAfterWrite?.();
    }
  };

  const armHoldIdle = (initialDelay?: number) => {
    holdIdleTimer = clearTimer(holdIdleTimer);
    // Never cut an open synchronized block; the max timer still bounds the wait.
    if (inSyncUpdate) return;
    const delay =
      initialDelay ?? (holdSawErase ? HOLD_IDLE_AFTER_ERASE_MS : everSawSync ? HOLD_IDLE_TUI_MS : HOLD_IDLE_SHELL_MS);
    holdIdleTimer = window.setTimeout(releaseHold, delay);
  };

  return {
    write(chunk: Uint8Array) {
      queue.push(chunk);
      queuedBytes += chunk.byteLength;
      scanControlSequences(chunk);

      if (holding) {
        armHoldIdle();
        return;
      }

      if (inSyncUpdate) {
        if (syncSafetyTimer === null) {
          syncSafetyTimer = window.setTimeout(() => {
            syncSafetyTimer = null;
            inSyncUpdate = false;
            if (queue.length > 0) scheduleFlush();
          }, 100);
        }
        return;
      }

      syncSafetyTimer = clearTimer(syncSafetyTimer);
      scheduleFlush();
    },
    beginResizeHold(expectRepaint: boolean, onBeforeParse: () => void, onParsed: () => void) {
      syncSafetyTimer = clearTimer(syncSafetyTimer);
      if (rafId !== null) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
      onHoldBeforeParse = onBeforeParse;
      onHoldParsed = onParsed;
      if (!holding) {
        holding = true;
        holdSawErase = false;
        holdMaxTimer = window.setTimeout(releaseHold, HOLD_MAX_MS);
      }
      if (!expectRepaint && queue.length === 0) {
        armHoldIdle(0);
        return;
      }
      armHoldIdle(everSawSync ? HOLD_IDLE_TUI_MS + 40 : HOLD_IDLE_SHELL_MS);
    },
    dispose() {
      syncSafetyTimer = clearTimer(syncSafetyTimer);
      holdIdleTimer = clearTimer(holdIdleTimer);
      holdMaxTimer = clearTimer(holdMaxTimer);
      holding = false;
      onHoldBeforeParse = null;
      onHoldParsed = null;
      if (rafId !== null) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
      queue = [];
      queuedBytes = 0;
      scanTail = new Uint8Array(0);
    },
  };
}

export const MIN_TERMINAL_FONT = 8;
export const MAX_TERMINAL_FONT = 32;

export function clampTerminalFontSize(size: number): number {
  return Math.max(MIN_TERMINAL_FONT, Math.min(MAX_TERMINAL_FONT, Math.round(size * 2) / 2));
}

/**
 * Attaches mobile 1-finger momentum scrolling (bridged cleanly via synthetic WheelEvent
 * into xterm.js's native wheel pipeline) and 2-finger pinch-to-zoom. The pinch only reports
 * sizes; the caller owns the visual preview and the commit.
 */
export function attachTerminalTouchGestures(
  el: HTMLElement,
  opts: {
    getTerminal: () => Terminal | null;
    getFontSize: () => number;
    clampPinchSize?: (size: number) => number | null;
    onPinchStart: (clientX: number, clientY: number) => void;
    onPinchPreview: (size: number) => void;
    onPinchEnd: (committedSize: number | null) => void;
    onUserScroll?: () => void;
    onHorizontalPan?: (dx: number) => void;
    onVerticalPan?: (dy: number) => number;
    onTap?: () => void;
  },
): () => void {
  let lastTouchX = 0;
  let startTouchX = 0;
  let lastTouchY: number | null = null;
  let lastTouchTime = 0;
  let startTouchY = 0;
  let isDragging = false;
  let isHorizontalPan = false;
  let velocityPxPerMs = 0;
  let momentumRafId: number | null = null;
  let pendingDy = 0;
  let flushRafId: number | null = null;

  let pinchStartDist: number | null = null;
  let pinchStartFontSize = opts.getFontSize();
  let pinchPreviewSize = pinchStartFontSize;

  const touchDist = (t1: Touch, t2: Touch) => Math.hypot(t2.clientX - t1.clientX, t2.clientY - t1.clientY);

  const stopMotion = () => {
    if (momentumRafId !== null) {
      cancelAnimationFrame(momentumRafId);
      momentumRafId = null;
    }
    if (flushRafId !== null) {
      cancelAnimationFrame(flushRafId);
      flushRafId = null;
    }
    pendingDy = 0;
  };

  let wheelTarget: HTMLElement | null = null;
  const dispatchWheel = (dy: number, clientX: number, clientY: number) => {
    const term = opts.getTerminal();
    if (!term?.element || dy === 0) return;
    if (!wheelTarget || !wheelTarget.isConnected) {
      wheelTarget = (term.element.querySelector('.xterm-screen') as HTMLElement | null) ?? term.element;
    }
    wheelTarget.dispatchEvent(
      new WheelEvent('wheel', {
        deltaY: -dy * 1.25,
        deltaMode: WheelEvent.DOM_DELTA_PIXEL,
        clientX,
        clientY,
        bubbles: true,
        cancelable: true,
      }),
    );
  };

  const queueDelta = (dy: number, clientX: number, clientY: number) => {
    pendingDy += dy;
    if (flushRafId === null) {
      flushRafId = requestAnimationFrame(() => {
        flushRafId = null;
        const d = pendingDy;
        pendingDy = 0;
        if (d !== 0) dispatchWheel(d, clientX, clientY);
      });
    }
  };

  const onTouchStart = (e: TouchEvent) => {
    stopMotion();
    if (e.touches.length === 2) {
      pinchStartDist = touchDist(e.touches[0], e.touches[1]);
      pinchStartFontSize = opts.getFontSize();
      pinchPreviewSize = pinchStartFontSize;
      lastTouchY = null;
      isDragging = false;
      const [first, second] = Array.from(e.touches);
      opts.onPinchStart((first.clientX + second.clientX) / 2, (first.clientY + second.clientY) / 2);
      opts.onPinchPreview(pinchStartFontSize);
      return;
    }
    if (pinchStartDist === null && e.touches.length === 1) {
      startTouchX = e.touches[0].clientX;
      lastTouchX = startTouchX;
      startTouchY = e.touches[0].clientY;
      lastTouchY = startTouchY;
      lastTouchTime = performance.now();
      isDragging = false;
      isHorizontalPan = false;
      velocityPxPerMs = 0;
    }
  };

  const onTouchMove = (e: TouchEvent) => {
    if (e.touches.length === 2 && pinchStartDist !== null) {
      if (e.cancelable) e.preventDefault();
      e.stopPropagation();
      const rawScale = touchDist(e.touches[0], e.touches[1]) / Math.max(pinchStartDist, 10);
      const size = pinchStartFontSize * rawScale;
      pinchPreviewSize = opts.clampPinchSize?.(size)
        ?? Math.max(MIN_TERMINAL_FONT, Math.min(MAX_TERMINAL_FONT, size));
      opts.onPinchPreview(pinchPreviewSize);
      return;
    }
    if (e.touches.length !== 1 || lastTouchY === null) return;
    const now = performance.now();
    const curX = e.touches[0].clientX;
    const curY = e.touches[0].clientY;
    const dx = curX - lastTouchX;
    const dy = curY - lastTouchY;
    const dt = Math.max(now - lastTouchTime, 1);
    lastTouchX = curX;
    lastTouchY = curY;
    lastTouchTime = now;

    if (isHorizontalPan) {
      if (e.cancelable) e.preventDefault();
      opts.onHorizontalPan?.(dx);
      return;
    }
    if (!isDragging) {
      const dxTotal = Math.abs(curX - startTouchX);
      const dyTotal = Math.abs(curY - startTouchY);
      if (dxTotal > 8 && dxTotal > dyTotal * 1.2) {
        isHorizontalPan = true;
        if (e.cancelable) e.preventDefault();
        opts.onHorizontalPan?.(curX - startTouchX);
        return;
      }
      if (dyTotal > 6) {
        isDragging = true;
        opts.onUserScroll?.();
      }
    }
    if (!isDragging) return;

    if (e.cancelable) e.preventDefault();
    e.stopPropagation();

    const consumed = opts.onVerticalPan ? opts.onVerticalPan(dy) : 0;
    const remDy = dy - consumed;
    const instV = remDy / dt;
    velocityPxPerMs = Math.sign(instV) !== Math.sign(velocityPxPerMs) ? instV : velocityPxPerMs * 0.5 + instV * 0.5;
    if (Math.abs(remDy) > 0.1) {
      queueDelta(remDy, curX, curY);
    }
  };

  let lastDragEndTime = 0;

  const onTouchEnd = (e: TouchEvent) => {
    const endX = lastTouchX;
    const endY = lastTouchY ?? startTouchY;
    if (pinchStartDist !== null && e.touches.length < 2) {
      const committed = opts.clampPinchSize?.(pinchPreviewSize) ?? clampTerminalFontSize(pinchPreviewSize);
      const startSize = pinchStartFontSize;
      pinchStartDist = null;
      lastDragEndTime = performance.now();
      lastTouchY = null;
      opts.onPinchEnd(committed !== startSize ? committed : null);
      return;
    }
    if (isDragging) {
      lastDragEndTime = performance.now();
    }
    lastTouchY = null;
    if (!isDragging || Math.abs(velocityPxPerMs) < 0.08) {
      velocityPxPerMs = 0;
      return;
    }
    let prevTime = performance.now();
    const tick = (now: number) => {
      const dt = Math.min(now - prevTime, 32);
      prevTime = now;
      velocityPxPerMs *= Math.pow(0.92, dt / 16);
      if (Math.abs(velocityPxPerMs) < 0.03) {
        momentumRafId = null;
        return;
      }
      dispatchWheel(velocityPxPerMs * dt, endX, endY);
      momentumRafId = requestAnimationFrame(tick);
    };
    momentumRafId = requestAnimationFrame(tick);
  };

  const onTouchCancel = () => {
    stopMotion();
    if (pinchStartDist !== null) opts.onPinchEnd(null);
    pinchStartDist = null;
    isDragging = false;
    lastTouchY = null;
    velocityPxPerMs = 0;
    lastDragEndTime = performance.now();
  };

  // Focus on click (after synthetic click finishes) so browser never blurs textarea immediately after touchend
  const onClick = () => {
    if (performance.now() - lastDragEndTime < 250) return;
    opts.onTap?.();
  };

  el.addEventListener('touchstart', onTouchStart, { capture: true, passive: true });
  el.addEventListener('touchmove', onTouchMove, { capture: true, passive: false });
  el.addEventListener('touchend', onTouchEnd, { capture: true, passive: true });
  el.addEventListener('touchcancel', onTouchCancel, { capture: true, passive: true });
  el.addEventListener('click', onClick);

  return () => {
    stopMotion();
    el.removeEventListener('touchstart', onTouchStart, { capture: true });
    el.removeEventListener('touchmove', onTouchMove, { capture: true });
    el.removeEventListener('touchend', onTouchEnd, { capture: true });
    el.removeEventListener('touchcancel', onTouchCancel, { capture: true });
    el.removeEventListener('click', onClick);
  };
}
