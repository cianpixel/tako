export interface TerminalLinkCandidate {
  kind: 'url' | 'file';
  text: string;
  target: string;
  start: number;
  end: number;
  line?: number;
  column?: number;
}

export function safeTerminalURL(value: string): string | null {
  try {
    const url = new URL(/^www\./i.test(value) ? `https://${value}` : value);
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password
      ? url.href
      : null;
  } catch {
    return null;
  }
}

export function parseFileLocation(value: string): {
  path: string;
  line?: number;
  column?: number;
} {
  const match = /(?::(\d+)(?::(\d+))?|#L(\d+)(?:C(\d+))?|\((\d+)(?:,\s*(\d+))?\))$/.exec(value);
  if (!match) return { path: value };
  const line = Number(match[1] || match[3] || match[5]);
  const column = Number(match[2] || match[4] || match[6]) || undefined;
  return {
    path: value.slice(0, match.index),
    line: line > 0 ? line : undefined,
    column,
  };
}

/** Plain URLs, Markdown destinations, quoted paths, and conservative bare filenames. */
export function detectTerminalLinks(text: string): TerminalLinkCandidate[] {
  const found: TerminalLinkCandidate[] = [];
  const add = (raw: string, start: number, end = start + raw.length) => {
    const url = safeTerminalURL(raw);
    if (url) {
      found.push({
        kind: 'url',
        text: text.slice(start, end),
        target: url,
        start,
        end,
      });
      return;
    }
    const location = parseFileLocation(raw);
    if (
      /^(?:https?:|www\.)/i.test(raw) ||
      (!location.path.startsWith('file:') && /[a-z][a-z\d+.-]*:\/\//i.test(location.path))
    )
      return;
    found.push({
      kind: 'file',
      text: text.slice(start, end),
      target: location.path,
      start,
      end,
      line: location.line,
      column: location.column,
    });
  };
  for (const match of text.matchAll(/\[([^\]\r\n]+)\]\(([^\r\n]+?)\)/g)) {
    add(match[2].replace(/^<|>$/g, ''), match.index!, match.index! + match[0].length);
  }
  for (const match of text.matchAll(/https?:\/\/[^\s<>"'`]+|www\.[^\s<>"'`]+/gi)) {
    let raw = match[0].replace(/[.,;:!?]+$/, '');
    while (raw.endsWith(')') && (raw.match(/\)/g)?.length ?? 0) > (raw.match(/\(/g)?.length ?? 0))
      raw = raw.slice(0, -1);
    add(raw, match.index!);
  }
  for (const match of text.matchAll(/["'`]([^"'`\r\n]+)["'`]/g)) {
    const raw = match[1];
    if (/[/\\]|\.[\p{L}\d]{1,12}(?::\d+(?::\d+)?)?$/u.test(raw)) add(raw, match.index! + 1);
  }
  for (const match of text.matchAll(
    /(?:file:\/\/[^\s<>"'`]+|(?:[A-Za-z]:[/\\]|~[/\\]|\.{1,2}[/\\]|\/)?[\p{L}\p{N}\p{M}_@.[\]~+%-]+(?:[/\\][\p{L}\p{N}\p{M}_@.[\]~+%-]+)*[/\\]?(?::\d+(?::\d+)?|#L\d+(?:C\d+)?|\(\d+(?:,\d+)?\))?)/gu,
  )) {
    const raw = match[0].replace(/[.,;]+$/, '');
    const path = parseFileLocation(raw).path;
    if ((/[/\\]/.test(path) || /\.[\p{L}\d]{1,12}$/u.test(path)) && !/^[\d.]+$/.test(path))
      add(raw, match.index!);
  }
  // Whole Markdown/quoted links win over pieces recognized inside them.
  const chosen: TerminalLinkCandidate[] = [];
  for (const item of found.sort((a, b) => b.end - b.start - (a.end - a.start))) {
    if (!chosen.some((other) => item.start < other.end && item.end > other.start))
      chosen.push(item);
  }
  return chosen.sort((a, b) => a.start - b.start).slice(0, 64);
}
