import React from 'react';

export interface PathDisplayParts {
  prefix: string;
  fileName: string;
}

export function splitPathDisplay(filePath: string): PathDisplayParts {
  const norm = filePath.replace(/\\/g, '/').replace(/^\/+/, '');
  const idx = norm.lastIndexOf('/');
  if (idx < 0) return { prefix: '', fileName: norm };
  return {
    prefix: norm.slice(0, idx + 1),
    fileName: norm.slice(idx + 1),
  };
}

function getLowerExt(filePath: string): string {
  const base = filePath.replace(/\\/g, '/').split('/').pop() || '';
  const dot = base.lastIndexOf('.');
  return dot >= 0 ? base.slice(dot + 1).toLowerCase() : '';
}

export function isRasterImageFile(filePath: string): boolean {
  const ext = getLowerExt(filePath);
  return ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'ico', 'avif'].includes(ext);
}

export function isSvgFile(filePath: string): boolean {
  return getLowerExt(filePath) === 'svg';
}

export function isImageFile(filePath: string): boolean {
  return isRasterImageFile(filePath) || isSvgFile(filePath);
}

export function isVideoFile(filePath: string): boolean {
  const ext = getLowerExt(filePath);
  return ['mp4', 'm4v', 'mov', 'webm', 'ogv'].includes(ext);
}

export function isAudioFile(filePath: string): boolean {
  const ext = getLowerExt(filePath);
  return ['mp3', 'wav', 'm4a', 'aac', 'ogg', 'oga', 'flac', 'opus'].includes(ext);
}

export function isMediaFile(filePath: string): boolean {
  return isVideoFile(filePath) || isAudioFile(filePath);
}

export function isPdfFile(filePath: string): boolean {
  return getLowerExt(filePath) === 'pdf';
}

export function isCsvFile(filePath: string): boolean {
  const ext = getLowerExt(filePath);
  return ext === 'csv' || ext === 'tsv';
}

export function formatFileBytes(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes) || bytes < 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function isMarkdownFile(filePath: string): boolean {
  const ext = getLowerExt(filePath);
  return ext === 'md' || ext === 'markdown' || ext === 'mdx';
}

export function isHtmlFile(filePath: string): boolean {
  const ext = getLowerExt(filePath);
  return ext === 'html' || ext === 'htm';
}

export type SyntaxLang =
  | 'ts'
  | 'go'
  | 'py'
  | 'rs'
  | 'json'
  | 'css'
  | 'html'
  | 'sh'
  | 'md'
  | 'yaml'
  | 'sql'
  | 'c'
  | 'plain';

export function detectLanguage(filePath: string): SyntaxLang {
  const ext = filePath.toLowerCase().split('.').pop() || '';
  switch (ext) {
    case 'ts':
    case 'tsx':
    case 'js':
    case 'jsx':
    case 'mjs':
    case 'cjs':
      return 'ts';
    case 'go':
      return 'go';
    case 'py':
    case 'pyw':
      return 'py';
    case 'rs':
      return 'rs';
    case 'json':
    case 'jsonc':
      return 'json';
    case 'css':
    case 'scss':
    case 'less':
      return 'css';
    case 'html':
    case 'htm':
    case 'xml':
    case 'svg':
      return 'html';
    case 'sh':
    case 'bash':
    case 'zsh':
    case 'ps1':
    case 'bat':
    case 'cmd':
      return 'sh';
    case 'md':
    case 'markdown':
    case 'mdx':
      return 'md';
    case 'yml':
    case 'yaml':
    case 'toml':
    case 'ini':
    case 'env':
      return 'yaml';
    case 'sql':
      return 'sql';
    case 'c':
    case 'h':
    case 'cpp':
    case 'hpp':
    case 'cc':
    case 'cs':
    case 'java':
    case 'kt':
    case 'swift':
      return 'c';
    default:
      return 'plain';
  }
}

const KEYWORDS_BY_LANG: Record<SyntaxLang, Set<string>> = {
  ts: new Set([
    'import', 'export', 'from', 'default', 'const', 'let', 'var', 'function', 'return',
    'if', 'else', 'for', 'while', 'do', 'switch', 'case', 'break', 'continue', 'try',
    'catch', 'finally', 'throw', 'new', 'class', 'extends', 'implements', 'interface',
    'type', 'enum', 'async', 'await', 'as', 'in', 'of', 'typeof', 'keyof', 'void',
    'null', 'undefined', 'true', 'false', 'this', 'super', 'readonly', 'private', 'public', 'protected',
  ]),
  go: new Set([
    'package', 'import', 'func', 'return', 'var', 'const', 'type', 'struct', 'interface',
    'map', 'chan', 'go', 'defer', 'select', 'case', 'default', 'switch', 'if', 'else',
    'for', 'range', 'break', 'continue', 'fallthrough', 'nil', 'true', 'false', 'iota',
    'string', 'int', 'int64', 'int32', 'uint', 'uint32', 'uint64', 'byte', 'rune', 'bool', 'error', 'any',
  ]),
  py: new Set([
    'import', 'from', 'as', 'def', 'class', 'return', 'yield', 'if', 'elif', 'else',
    'for', 'while', 'break', 'continue', 'pass', 'try', 'except', 'finally', 'raise',
    'with', 'lambda', 'async', 'await', 'and', 'or', 'not', 'in', 'is', 'None', 'True', 'False', 'self',
  ]),
  rs: new Set([
    'fn', 'let', 'mut', 'const', 'static', 'pub', 'use', 'mod', 'struct', 'enum', 'trait',
    'impl', 'for', 'in', 'while', 'loop', 'if', 'else', 'match', 'return', 'break',
    'continue', 'async', 'await', 'move', 'ref', 'where', 'type', 'unsafe', 'true', 'false', 'self', 'Self',
  ]),
  json: new Set(['true', 'false', 'null']),
  css: new Set(['@import', '@media', '@keyframes', '@layer', '@apply', 'important', 'from', 'to']),
  html: new Set([]),
  sh: new Set([
    'if', 'then', 'else', 'elif', 'fi', 'for', 'do', 'done', 'while', 'case', 'esac',
    'function', 'return', 'exit', 'export', 'local', 'echo', 'set', 'true', 'false', 'param',
  ]),
  md: new Set([]),
  yaml: new Set(['true', 'false', 'null', 'yes', 'no']),
  sql: new Set([
    'SELECT', 'FROM', 'WHERE', 'JOIN', 'LEFT', 'RIGHT', 'INNER', 'OUTER', 'ON', 'AS',
    'INSERT', 'INTO', 'VALUES', 'UPDATE', 'SET', 'DELETE', 'CREATE', 'TABLE', 'INDEX',
    'DROP', 'ALTER', 'ORDER', 'BY', 'GROUP', 'HAVING', 'LIMIT', 'OFFSET', 'AND', 'OR', 'NOT', 'NULL', 'IN',
    'select', 'from', 'where', 'join', 'left', 'right', 'inner', 'on', 'as',
    'insert', 'into', 'values', 'update', 'set', 'delete', 'create', 'table', 'order', 'by', 'group', 'limit', 'and', 'or', 'not', 'null', 'in',
  ]),
  c: new Set([
    'include', 'define', 'if', 'else', 'for', 'while', 'do', 'switch', 'case', 'break',
    'continue', 'return', 'struct', 'class', 'enum', 'typedef', 'const', 'static', 'void',
    'int', 'long', 'float', 'double', 'char', 'bool', 'auto', 'public', 'private', 'protected',
    'new', 'delete', 'true', 'false', 'null', 'nullptr', 'namespace', 'using', 'virtual', 'override',
  ]),
  plain: new Set([]),
};

const MAX_TOKENIZE_LEN = 600;

export interface HighlightSpan {
  start: number;
  end: number;
  className: string;
}

/**
 * Ultra-fast single-line tokenizer capped at 600 chars so minified bundles never freeze scrolling.
 */
export function renderSyntaxLine(
  line: string,
  lang: SyntaxLang,
  opts?: { showWhitespace?: boolean; highlightRanges?: HighlightSpan[] },
): React.ReactNode {
  const displayText = opts?.showWhitespace
    ? line.replace(/ /g, '·').replace(/\t/g, '→   ')
    : line;

  if (!line) return '\u00a0';

  // If explicit highlight ranges (search matches or intra-line diff) are provided, render them cleanly
  if (opts?.highlightRanges && opts.highlightRanges.length > 0 && !opts.showWhitespace) {
    const nodes: React.ReactNode[] = [];
    let cursor = 0;
    for (let i = 0; i < opts.highlightRanges.length; i++) {
      const r = opts.highlightRanges[i];
      if (r.start > cursor) {
        nodes.push(line.slice(cursor, r.start));
      }
      if (r.end > r.start) {
        nodes.push(
          <span key={i} className={r.className}>
            {line.slice(r.start, r.end)}
          </span>,
        );
      }
      cursor = Math.max(cursor, r.end);
    }
    if (cursor < line.length) {
      nodes.push(line.slice(cursor));
    }
    return nodes;
  }

  if (lang === 'plain' || line.length > MAX_TOKENIZE_LEN || opts?.showWhitespace) {
    return displayText;
  }

  // Markdown heading / bullet quick styling
  if (lang === 'md') {
    if (/^\s*#{1,6}\s/.test(line)) {
      return <span className="text-[#569cd6] font-semibold">{line}</span>;
    }
    if (/^\s*```/.test(line)) {
      return <span className="text-[#6a9955]">{line}</span>;
    }
    if (/^\s*>\s/.test(line)) {
      return <span className="text-[#9cdcfe] italic">{line}</span>;
    }
    return line;
  }

  const kw = KEYWORDS_BY_LANG[lang];
  const nodes: React.ReactNode[] = [];
  let i = 0;
  const n = line.length;
  let plainStart = 0;
  let keyIdx = 0;

  const flushPlain = (end: number) => {
    if (end > plainStart) {
      nodes.push(line.slice(plainStart, end));
    }
  };

  while (i < n) {
    const ch = line[i];

    // Single-line comments: // or # (for py/sh/yaml) or -- (for sql)
    if (
      (ch === '/' && line[i + 1] === '/' && (lang === 'ts' || lang === 'go' || lang === 'rs' || lang === 'c' || lang === 'css' || lang === 'json')) ||
      (ch === '#' && (lang === 'py' || lang === 'sh' || lang === 'yaml')) ||
      (ch === '-' && line[i + 1] === '-' && lang === 'sql')
    ) {
      flushPlain(i);
      nodes.push(
        <span key={keyIdx++} className="text-[#6a9955]">
          {line.slice(i)}
        </span>,
      );
      return nodes;
    }

    // Strings: ", ', `
    if (ch === '"' || ch === "'" || (ch === '`' && (lang === 'ts' || lang === 'go' || lang === 'sh'))) {
      flushPlain(i);
      const quote = ch;
      let j = i + 1;
      while (j < n) {
        if (line[j] === '\\' && j + 1 < n) {
          j += 2;
          continue;
        }
        if (line[j] === quote) {
          j++;
          break;
        }
        j++;
      }
      // JSON keys followed by ':' get property color
      let isJsonKey = false;
      if (lang === 'json' && quote === '"') {
        let k = j;
        while (k < n && (line[k] === ' ' || line[k] === '\t')) k++;
        if (line[k] === ':') isJsonKey = true;
      }
      nodes.push(
        <span key={keyIdx++} className={isJsonKey ? 'text-[#9cdcfe]' : 'text-[#ce9178]'}>
          {line.slice(i, j)}
        </span>,
      );
      i = j;
      plainStart = i;
      continue;
    }

    // Numbers
    if (ch >= '0' && ch <= '9' && (i === 0 || !/[A-Za-z0-9_$]/.test(line[i - 1]))) {
      flushPlain(i);
      let j = i + 1;
      while (j < n && /[0-9a-fA-FxXoObB._]/.test(line[j])) j++;
      nodes.push(
        <span key={keyIdx++} className="text-[#b5cea8]">
          {line.slice(i, j)}
        </span>,
      );
      i = j;
      plainStart = i;
      continue;
    }

    // Identifiers / Keywords
    if ((ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || ch === '_' || ch === '@' || ch === '$') {
      let j = i + 1;
      while (j < n && /[A-Za-z0-9_$-]/.test(line[j])) j++;
      const word = line.slice(i, j);
      if (kw.has(word)) {
        flushPlain(i);
        nodes.push(
          <span key={keyIdx++} className="text-[#c586c0]">
            {word}
          </span>,
        );
        plainStart = j;
      } else if (word[0] >= 'A' && word[0] <= 'Z' && /[a-z]/.test(word) && lang !== 'sql') {
        flushPlain(i);
        nodes.push(
          <span key={keyIdx++} className="text-[#4ec9b0]">
            {word}
          </span>,
        );
        plainStart = j;
      } else if (line[j] === '(' && lang !== 'json' && lang !== 'yaml') {
        flushPlain(i);
        nodes.push(
          <span key={keyIdx++} className="text-[#dcdcaa]">
            {word}
          </span>,
        );
        plainStart = j;
      }
      i = j;
      continue;
    }

    i++;
  }

  flushPlain(n);
  return nodes;
}
