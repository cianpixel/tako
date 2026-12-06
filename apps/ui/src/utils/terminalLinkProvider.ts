import type { Terminal, ILink } from '@xterm/xterm';
import {
  detectTerminalLinks,
  parseFileLocation,
  safeTerminalURL,
  type TerminalLinkCandidate,
} from './terminalLinks';

export interface ResolvedTerminalLink extends TerminalLinkCandidate {
  cwd?: string;
  path?: string;
  absolutePath?: string;
  directory?: boolean;
}
type PathResult = {
  path: string;
  exists: boolean;
  cwd?: string;
  relative_path?: string;
  absolute_path?: string;
  directory?: boolean;
};

export function installTerminalLinks(
  term: Terminal,
  options: {
    resolve: (paths: string[], cwd?: string) => Promise<PathResult[]>;
    activate: (link: ResolvedTerminalLink, event: MouseEvent) => void;
    canActivate: (event: MouseEvent) => boolean;
    hint: () => string;
  },
) {
  let disposed = false;
  let shellCwd: string | undefined;
  let cwdRevision = 0;
  const cwdHandler = term.parser.registerOscHandler(7, (data) => {
    if (data.startsWith('file:') && data.length <= 4096) {
      shellCwd = data;
      cwdRevision++;
      cache.clear();
      hits.clear();
    }
    return false;
  });
  let gesture: {
    x: number;
    y: number;
    dragged: boolean;
    selection: boolean;
    claimed: boolean;
    resolving?: boolean;
  } | null = null;
  let deferTimer: ReturnType<typeof setTimeout> | undefined;
  let deferred: (() => void)[] = [];
  const element = term.element!;
  const hits = new Map<
    number,
    { text: string; entries: { range: ILink['range']; link: ResolvedTerminalLink }[] }
  >();
  // Orca primes this same xterm hook: output may change under a stationary
  // pointer, leaving OSC 8 links absent from the linkifier's cached row.
  type Linkifier = {
    _activeLine?: number;
    _lastBufferCell?: unknown;
    _currentLink?: { link: ILink };
    _handleMouseMove?: (event: MouseEvent) => void;
  };
  const linkifier = () =>
    (term as unknown as { _core?: { linkifier?: Linkifier } })._core?.linkifier;
  const cache = new Map<string, { time: number; promise: Promise<PathResult[]> }>();
  const activatedEvents = new WeakSet<MouseEvent>();
  const flush = (claimed = false) => {
    clearTimeout(deferTimer);
    const queue = deferred;
    deferred = [];
    if (!claimed) queue.forEach((send) => send());
  };
  const activate = (link: ResolvedTerminalLink, event: MouseEvent) => {
    if (
      disposed ||
      activatedEvents.has(event) ||
      event.altKey ||
      event.button > 1 ||
      gesture?.claimed ||
      gesture?.dragged ||
      gesture?.selection ||
      term.hasSelection() ||
      !options.canActivate(event)
    )
      return;
    if (event.button === 0 || event.button === 1) {
      if (gesture) gesture.claimed = true;
      activatedEvents.add(event);
      flush(true);
      event.preventDefault();
      options.activate(link, event);
    }
  };
  const resolve = (paths: string[]) => {
    const key = JSON.stringify([shellCwd, paths]),
      cached = cache.get(key);
    if (cached && Date.now() - cached.time < 3000) return cached.promise;
    const promise = options.resolve(paths, shellCwd).catch(() => []);
    if (cache.size > 128) cache.clear();
    cache.set(key, { time: Date.now(), promise });
    return promise;
  };
  const provideLinks = (row: number, callback: (links: ILink[]) => void) => {
    const requestCwdRevision = cwdRevision;
    const buffer = term.buffer.active;
    let first = row - 1,
      last = row - 1;
    while (first > 0 && row - 1 - first < 32 && buffer.getLine(first)?.isWrapped) first--;
    while (last + 1 < buffer.length && last - first < 64 && buffer.getLine(last + 1)?.isWrapped)
      last++;
    let text = '';
    const cells: { x: number; y: number; width: number }[] = [];
    for (let y = first; y <= last; y++) {
      const line = buffer.getLine(y);
      if (!line) break;
      const end = y === last ? line.translateToString(true).length : Infinity;
      let used = 0;
      for (let x = 0; x < term.cols; x++) {
        const cell = line.getCell(x);
        if (!cell || cell.getWidth() === 0) continue;
        const chars = cell.getChars() || ' ';
        if (used >= end) break;
        for (let i = 0; i < chars.length; i++)
          cells.push({ x: x + 1, y: y + 1, width: cell.getWidth() });
        text += chars;
        used += chars.length;
      }
      if (text.length > 16384) break;
    }
    const snapshot = text;
    const candidates = detectTerminalLinks(text);
    void resolve(candidates.filter((c) => c.kind === 'file').map((c) => c.target)).then(
      (results) => {
        if (disposed) return;
        // Async stats must not install links over output that has since changed.
        if (
          buffer !== term.buffer.active ||
          requestCwdRevision !== cwdRevision ||
          snapshot !==
            Array.from(
              { length: last - first + 1 },
              (_, i) => buffer.getLine(first + i)?.translateToString(i === last - first) ?? '',
            ).join('')
        ) {
          callback([]);
          return;
        }
        const entries: { range: ILink['range']; link: ResolvedTerminalLink }[] = [];
        const links: ILink[] = [];
        for (const candidate of candidates) {
          const result =
            candidate.kind === 'file'
              ? results.find((r) => r.path === candidate.target && r.exists)
              : undefined;
          if (candidate.kind === 'file' && !result) continue;
          const start = cells[candidate.start],
            end = cells[candidate.end - 1];
          if (!start || !end || row < start.y || row > end.y) continue;
          const link: ResolvedTerminalLink = {
            ...candidate,
            cwd: result?.cwd,
            path: result?.relative_path,
            absolutePath: result?.absolute_path,
            directory: result?.directory,
          };
          const range = {
            start: { x: start.x, y: start.y },
            end: { x: end.x + end.width - 1, y: end.y },
          };
          entries.push({ range, link });
          links.push({
            range,
            text: candidate.text,
            activate: (event) => activate(link, event),
            hover: () => {
              element.title = `${link.absolutePath || link.target} — ${options.hint()}`;
            },
            leave: () => {
              element.title = '';
            },
          });
        }
        if (hits.size > 256) hits.clear();
        hits.set(row, { text: buffer.getLine(row - 1)?.translateToString(false) || '', entries });
        callback(links);
      },
    );
  };
  const provider = term.registerLinkProvider({ provideLinks });
  const resized = term.onResize(() => hits.clear());
  const bufferChanged = term.buffer.onBufferChange(() => hits.clear());
  const parsed = term.onWriteParsed(() => {
    hits.clear();
    const current = linkifier();
    if (current) {
      current._activeLine = -1;
      current._lastBufferCell = undefined;
    }
  });
  const position = (event: MouseEvent) => {
    const screen = element.querySelector('.xterm-screen')?.getBoundingClientRect();
    if (!screen) return null;
    const x = Math.floor(((event.clientX - screen.left) / screen.width) * term.cols) + 1;
    const y =
      Math.floor(((event.clientY - screen.top) / screen.height) * term.rows) +
      1 +
      term.buffer.active.viewportY;
    return { x, y };
  };
  const hit = (event: MouseEvent) => {
    const p = position(event);
    if (!p) return;
    const row = hits.get(p.y);
    if (row?.text !== term.buffer.active.getLine(p.y - 1)?.translateToString(false)) return;
    return row?.entries.find(
      ({ range }) =>
        p.y >= range.start.y &&
        p.y <= range.end.y &&
        (p.y !== range.start.y || p.x >= range.start.x) &&
        (p.y !== range.end.y || p.x <= range.end.x),
    )?.link;
  };
  const down = (event: MouseEvent) => {
    flush();
    gesture = {
      x: event.clientX,
      y: event.clientY,
      dragged: false,
      selection: term.hasSelection(),
      claimed: false,
    };
    if (!options.canActivate(event)) return;
    try {
      const current = linkifier();
      if (current && !current._currentLink) {
        current._activeLine = -1;
        current._lastBufferCell = undefined;
      }
      current?._handleMouseMove?.(event);
    } catch {
      /* Plain-link fallback remains available if xterm changes. */
    }
  };
  let hoverRow = -1;
  const move = (event: MouseEvent) => {
    if (gesture && Math.hypot(event.clientX - gesture.x, event.clientY - gesture.y) > 4) {
      gesture.dragged = true;
      flush();
    }
    // Application mouse tracking can disable xterm's own linkifier. Warm our
    // fallback from the same provider so links still work in full-screen CLIs.
    const screen = element.querySelector('.xterm-screen')?.getBoundingClientRect();
    if (
      !screen ||
      event.clientX < screen.left ||
      event.clientX > screen.right ||
      event.clientY < screen.top ||
      event.clientY > screen.bottom
    )
      return;
    const row =
      Math.floor(((event.clientY - screen.top) / screen.height) * term.rows) +
      1 +
      term.buffer.active.viewportY;
    if (row !== hoverRow || !hits.has(row)) {
      hoverRow = row;
      provideLinks(row, () => {});
    }
  };
  const up = (event: MouseEvent) => {
    // Linkifier activation normally runs during mouseup. Capture fallback handles
    // terminals whose application mouse mode would otherwise bypass it.
    const link = hit(event);
    const current = linkifier()?._currentLink?.link;
    if (link && !gesture?.claimed && (!current || current.text === link.text))
      activate(link, event);
    const owner = gesture;
    const finish = () => {
      if (gesture === owner) {
        flush(owner?.claimed);
        gesture = null;
      }
    };
    // First taps can arrive before the host has answered the path lookup.
    // Keep the mouse frames until that lookup completes, rather than sending
    // a click into Codex and then opening the file as a second action.
    const p = position(event);
    if (
      p &&
      !link &&
      !current &&
      owner &&
      !owner.dragged &&
      !owner.selection &&
      options.canActivate(event) &&
      !event.altKey &&
      event.button < 2
    ) {
      owner.resolving = true;
      const timeout = setTimeout(finish, 500);
      provideLinks(p.y, () => {
        clearTimeout(timeout);
        if (gesture !== owner) return;
        const resolved = hit(event);
        if (resolved) activate(resolved, event);
        finish();
      });
    } else queueMicrotask(finish);
  };
  element.addEventListener('mousedown', down, true);
  document.addEventListener('mousemove', move);
  element.addEventListener('mouseup', up, true);
  const oldHandler = term.options.linkHandler;
  term.options.linkHandler = {
    allowNonHttpProtocols: true,
    activate: (event, value) => {
      if (
        event.altKey ||
        gesture?.dragged ||
        gesture?.selection ||
        term.hasSelection() ||
        !options.canActivate(event)
      )
        return;
      const url = safeTerminalURL(value);
      if (url) {
        activate(
          {
            kind: 'url',
            target: url,
            text: value,
            start: 0,
            end: value.length,
          },
          event,
        );
        return;
      }
      if (!value.startsWith('file:') && !/^(?:[A-Za-z]:[/\\]|\/|~\/|\.\.?\/)/.test(value)) return;
      const location = parseFileLocation(value);
      void resolve([location.path]).then((results) => {
        const result = results[0];
        if (!disposed && result?.exists)
          activate(
            {
              kind: 'file',
              target: location.path,
              text: value,
              start: 0,
              end: value.length,
              line: location.line,
              column: location.column,
              cwd: result.cwd,
              path: result.relative_path,
              absolutePath: result.absolute_path,
              directory: result.directory,
            },
            event,
          );
      });
    },
  };
  return {
    handleInput(data: string, send: () => void) {
      if (gesture && /^\x1b\[(?:<|M)/.test(data)) {
        if (gesture.claimed) return;
        if (deferred.length >= 64) flush();
        deferred.push(send);
        clearTimeout(deferTimer);
        deferTimer = setTimeout(() => flush(), gesture.resolving ? 500 : 200);
        return;
      }
      send();
    },
    dispose() {
      disposed = true;
      provider.dispose();
      parsed.dispose();
      resized.dispose();
      bufferChanged.dispose();
      cwdHandler.dispose();
      flush(true);
      term.options.linkHandler = oldHandler;
      element.removeEventListener('mousedown', down, true);
      document.removeEventListener('mousemove', move);
      element.removeEventListener('mouseup', up, true);
      element.title = '';
    },
  };
}
