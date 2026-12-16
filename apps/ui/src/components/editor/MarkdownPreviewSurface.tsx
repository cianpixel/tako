import React, { useMemo } from 'react';
import { api } from '../../api/client';
import { detectLanguage, renderSyntaxLine } from './syntax';

function resolveWorkspaceRelativePath(baseFilePath: string | undefined, rawTarget: string): string | null {
  const cleaned = rawTarget.trim().split('#')[0].split('?')[0].trim();
  if (!cleaned) return null;
  if (/^(https?:|data:|blob:|mailto:)/i.test(cleaned)) return null;

  const normalizedTarget = cleaned.replace(/\\/g, '/');
  if (normalizedTarget.startsWith('/')) {
    const stripped = normalizedTarget.replace(/^\/+/, '');
    return stripped || null;
  }

  const baseNorm = (baseFilePath || '').replace(/\\/g, '/').replace(/^\/+/, '');
  const dirParts = baseNorm.includes('/') ? baseNorm.split('/').slice(0, -1) : [];
  const relParts = normalizedTarget.split('/');
  const stack = [...dirParts];

  for (const part of relParts) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (stack.length === 0) return null;
      stack.pop();
    } else {
      stack.push(part);
    }
  }
  return stack.length > 0 ? stack.join('/') : null;
}

export function resolveMarkdownImageSrc(cwd: string | undefined, baseFilePath: string | undefined, rawSrc: string): string {
  const trimmed = rawSrc.trim().replace(/^<|>$/g, '');
  if (/^(https?:|data:|blob:)/i.test(trimmed)) return trimmed;
  if (!cwd) return trimmed;
  const resolved = resolveWorkspaceRelativePath(baseFilePath, trimmed);
  if (!resolved) return trimmed;
  return api.workspaceFileRawUrl(cwd, resolved);
}

interface InlineRenderContext {
  cwd?: string;
  filePath?: string;
  onOpenWorkspaceFile?: (relPath: string) => void;
}

function renderInlineMarkdown(text: string, ctx: InlineRenderContext): React.ReactNode {
  const parts: React.ReactNode[] = [];
  // Match inline code, markdown image ![alt](src), markdown link [label](href), HTML <img ...>, bold, italic
  const regex =
    /(`[^`]+`|!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)|\[([^\]]+)\]\(([^)]+)\)|<img\b[^>]*\bsrc=["']([^"']+)["'][^>]*>|\*\*[^*]+\*\*|\*[^*]+\*)/gi;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let key = 0;

  while ((match = regex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      parts.push(text.slice(lastIndex, match.index));
    }
    const token = match[0];
    if (token.startsWith('`')) {
      parts.push(
        <code
          key={key++}
          className="rounded bg-white/[0.08] px-1.5 py-0.5 font-mono text-[12px] text-[#e5e5e5]"
        >
          {token.slice(1, -1)}
        </code>,
      );
    } else if (token.startsWith('![')) {
      const alt = match[2] || '';
      const rawSrc = match[3] || '';
      const resolvedSrc = resolveMarkdownImageSrc(ctx.cwd, ctx.filePath, rawSrc);
      parts.push(
        <img
          key={key++}
          src={resolvedSrc}
          alt={alt}
          loading="lazy"
          className="my-2 max-w-full rounded-md border border-white/[0.08] inline-block"
        />,
      );
    } else if (/^<img\b/i.test(token)) {
      const rawSrc = match[6] || '';
      const altMatch = token.match(/\balt=["']([^"']*)["']/i);
      const widthMatch = token.match(/\bwidth=["']?([0-9]+)["']?/i);
      const resolvedSrc = resolveMarkdownImageSrc(ctx.cwd, ctx.filePath, rawSrc);
      parts.push(
        <img
          key={key++}
          src={resolvedSrc}
          alt={altMatch ? altMatch[1] : ''}
          width={widthMatch ? Number(widthMatch[1]) : undefined}
          loading="lazy"
          className="my-2 max-w-full rounded-md border border-white/[0.08] inline-block"
        />,
      );
    } else if (token.startsWith('[')) {
      const label = match[4] || '';
      const href = (match[5] || '').trim();
      const isExternal = /^(https?:|mailto:)/i.test(href);
      const workspaceTarget = !isExternal ? resolveWorkspaceRelativePath(ctx.filePath, href) : null;
      if (workspaceTarget && ctx.onOpenWorkspaceFile) {
        parts.push(
          <button
            key={key++}
            type="button"
            onClick={() => ctx.onOpenWorkspaceFile?.(workspaceTarget)}
            className="text-sky-400 underline underline-offset-2 hover:text-sky-300 cursor-pointer"
          >
            {label}
          </button>,
        );
      } else {
        parts.push(
          <a
            key={key++}
            href={href}
            target={isExternal ? '_blank' : undefined}
            rel={isExternal ? 'noopener noreferrer' : undefined}
            className="text-sky-400 underline underline-offset-2 hover:text-sky-300"
          >
            {label}
          </a>,
        );
      }
    } else if (token.startsWith('**')) {
      parts.push(
        <strong key={key++} className="font-semibold text-[#f5f5f5]">
          {token.slice(2, -2)}
        </strong>,
      );
    } else if (token.startsWith('*')) {
      parts.push(
        <em key={key++} className="italic text-[#e5e5e5]">
          {token.slice(1, -1)}
        </em>,
      );
    }
    lastIndex = match.index + token.length;
  }

  if (lastIndex < text.length) {
    parts.push(text.slice(lastIndex));
  }
  return parts;
}

export interface MarkdownPreviewSurfaceProps {
  compact?: boolean;
  content: string;
  cwd?: string;
  filePath?: string;
  onOpenWorkspaceFile?: (relPath: string) => void;
}

export const MarkdownPreviewSurface: React.FC<MarkdownPreviewSurfaceProps> = ({
  content,
  cwd,
  filePath,
  onOpenWorkspaceFile,
  compact = false,
}) => {
  const blocks = useMemo(() => {
    const ctx: InlineRenderContext = { cwd, filePath, onOpenWorkspaceFile };
    const lines = content.replace(/\r\n/g, '\n').split('\n');
    const elements: React.ReactNode[] = [];
    let i = 0;
    let key = 0;

    while (i < lines.length) {
      const line = lines[i];

      // Fenced code block
      const fenceMatch = /^\s*```(\w*)/.exec(line);
      if (fenceMatch) {
        const langHint = fenceMatch[1] || 'txt';
        const syntaxLang = detectLanguage(`file.${langHint}`);
        const codeLines: string[] = [];
        i++;
        while (i < lines.length && !/^\s*```/.test(lines[i])) {
          codeLines.push(lines[i]);
          i++;
        }
        i++; // skip closing fence
        elements.push(
          <pre
            key={key++}
            className="my-3 overflow-x-auto rounded-md border border-white/[0.08] bg-[#121212] p-3 font-mono text-[12px] leading-[1.55] text-[#d4d4d4]"
          >
            <code>
              {codeLines.map((cl, idx) => (
                <div key={idx}>{renderSyntaxLine(cl, syntaxLang)}</div>
              ))}
            </code>
          </pre>,
        );
        continue;
      }

      // Headings
      const headingMatch = /^(#{1,6})\s+(.*)$/.exec(line);
      if (headingMatch) {
        const level = headingMatch[1].length;
        const text = headingMatch[2];
        const sizes: Record<number, string> = {
          1: 'text-2xl font-bold mt-6 mb-3 pb-2 border-b border-white/[0.08] text-[#f5f5f5]',
          2: 'text-xl font-semibold mt-5 mb-2.5 pb-1.5 border-b border-white/[0.06] text-[#f0f0f0]',
          3: 'text-base font-semibold mt-4 mb-2 text-[#ebebeb]',
          4: 'text-sm font-semibold mt-3 mb-1.5 text-[#e5e5e5]',
          5: 'text-xs font-semibold mt-3 mb-1 text-[#d4d4d4]',
          6: 'text-xs font-medium mt-2 mb-1 text-[#a3a3a3]',
        };
        elements.push(
          <div key={key++} className={sizes[level] || sizes[4]}>
            {renderInlineMarkdown(text, ctx)}
          </div>,
        );
        i++;
        continue;
      }

      // Horizontal rule
      if (/^\s*([-*_])\1{2,}\s*$/.test(line)) {
        elements.push(<hr key={key++} className="my-4 border-white/[0.1]" />);
        i++;
        continue;
      }

      // Blockquote
      if (/^\s*>\s?/.test(line)) {
        const quoteLines: string[] = [];
        while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
          quoteLines.push(lines[i].replace(/^\s*>\s?/, ''));
          i++;
        }
        elements.push(
          <blockquote
            key={key++}
            className="my-3 border-l-2 border-white/25 pl-3.5 text-[#a3a3a3] italic space-y-1"
          >
            {quoteLines.map((ql, idx) => (
              <p key={idx}>{renderInlineMarkdown(ql, ctx)}</p>
            ))}
          </blockquote>,
        );
        continue;
      }

      // GFM Table
      if (line.includes('|') && i + 1 < lines.length && /^\s*\|?[\s:-]+\|[\s|:-]*$/.test(lines[i + 1])) {
        const parseRow = (r: string) =>
          r
            .trim()
            .replace(/^\|/, '')
            .replace(/\|$/, '')
            .split('|')
            .map((c) => c.trim());
        const headers = parseRow(line);
        i += 2;
        const rows: string[][] = [];
        while (i < lines.length && lines[i].includes('|') && lines[i].trim() !== '') {
          rows.push(parseRow(lines[i]));
          i++;
        }
        elements.push(
          <div key={key++} className="my-3 overflow-x-auto">
            <table className="w-full border-collapse text-xs">
              <thead>
                <tr className="border-b border-white/[0.12] bg-white/[0.03]">
                  {headers.map((h, hi) => (
                    <th key={hi} className="px-3 py-1.5 text-left font-semibold text-[#e5e5e5]">
                      {renderInlineMarkdown(h, ctx)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((r, ri) => (
                  <tr key={ri} className="border-b border-white/[0.06]">
                    {r.map((cell, ci) => (
                      <td key={ci} className="px-3 py-1.5 text-[#d4d4d4]">
                        {renderInlineMarkdown(cell, ctx)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>,
        );
        continue;
      }

      // Bullet / checklist / numbered list
      if (/^\s*([-*+]|\d+\.)\s+/.test(line)) {
        const listItems: { text: string; checked?: boolean }[] = [];
        const isOrdered = /^\s*\d+\.\s+/.test(line);
        while (i < lines.length && /^\s*([-*+]|\d+\.)\s+/.test(lines[i])) {
          const raw = lines[i].replace(/^\s*([-*+]|\d+\.)\s+/, '');
          const chk = /^\[( |x|X)\]\s+(.*)$/.exec(raw);
          if (chk) {
            listItems.push({ checked: chk[1].toLowerCase() === 'x', text: chk[2] });
          } else {
            listItems.push({ text: raw });
          }
          i++;
        }
        const Tag = isOrdered ? 'ol' : 'ul';
        elements.push(
          <Tag
            key={key++}
            className={`my-2.5 space-y-1 pl-5 text-[13px] leading-relaxed text-[#d4d4d4] ${
              isOrdered ? 'list-decimal' : 'list-disc'
            }`}
          >
            {listItems.map((it, idx) => (
              <li key={idx} className={it.checked !== undefined ? 'list-none -ml-4 flex items-start gap-2' : ''}>
                {it.checked !== undefined && (
                  <input
                    type="checkbox"
                    checked={it.checked}
                    readOnly
                    className="mt-1 accent-emerald-500"
                  />
                )}
                <span>{renderInlineMarkdown(it.text, ctx)}</span>
              </li>
            ))}
          </Tag>,
        );
        continue;
      }

      // Blank line
      if (line.trim() === '') {
        i++;
        continue;
      }

      // Paragraph
      const paraLines: string[] = [];
      while (
        i < lines.length &&
        lines[i].trim() !== '' &&
        !/^(#{1,6}\s|```|\s*>\s?|\s*[-*+]\s|\s*\d+\.\s)/.test(lines[i])
      ) {
        paraLines.push(lines[i]);
        i++;
      }
      elements.push(
        <p key={key++} className="my-2 text-[13px] leading-[1.65] text-[#d4d4d4]">
          {renderInlineMarkdown(paraLines.join(' '), ctx)}
        </p>,
      );
    }

    return elements;
  }, [content, cwd, filePath, onOpenWorkspaceFile]);

  return (
    <div className={compact ? 'min-w-0' : 'flex-1 min-h-0 overflow-auto bg-[#171717] px-8 py-6'}>
      <div className="mx-auto max-w-3xl">{blocks}</div>
    </div>
  );
};
