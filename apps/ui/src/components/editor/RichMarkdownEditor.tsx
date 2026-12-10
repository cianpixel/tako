import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { EditorContent, useEditor, useEditorState } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import { Markdown } from '@tiptap/markdown';
import Image from '@tiptap/extension-image';
import { TableKit } from '@tiptap/extension-table';
import TaskList from '@tiptap/extension-task-list';
import TaskItem from '@tiptap/extension-task-item';
import DiffMatchPatch from 'diff-match-patch';
import { Bold, Code2, Ellipsis, Heading1, Heading2, Heading3, ImagePlus, Italic, Link, List, ListOrdered, ListTodo, Pilcrow, Quote, Strikethrough } from 'lucide-react';
import { showPrompt } from '../AppDialog';
import { MarkdownPreviewSurface, resolveMarkdownImageSrc } from './MarkdownPreviewSurface';
import './rich-markdown.css';

type Props = { cwd: string; filePath: string; content: string; dirty: boolean; readOnly: boolean; onChange: (value: string) => void; onSource: () => void };

function comparable(value: string) { return value.replace(/\r\n/g, '\n').replace(/(?<! ) $(?=\n|$)/g, '').replace(/\n+$/, ''); }
// HTML, reference definitions and footnotes can be lost by the Markdown codec.
function hasUnsupportedSyntax(value: string) {
  const withoutCode = value.replace(/^\s*(`{3,}|~{3,})[^\n]*\n[\s\S]*?^\s*\1[^\n]*$/gm, '').replace(/`+[^`\n]*`+/g, '');
  return /<!--|<\/?[A-Za-z][^>]*>|^\s*\[[^\]]+\]:\s+\S+/m.test(withoutCode);
}

export default function RichMarkdownEditor({ cwd, filePath, content, dirty, readOnly, onChange, onSource }: Props) {
  const initial = useRef(content);
  const callbacks = useRef({ onChange });
  callbacks.current = { onChange };
  const lastEmitted = useRef(content);
  const canonical = useRef('');
  const [safe, setSafe] = useState(false);
  const [reconcileError, setReconcileError] = useState(false);
  const [more, setMore] = useState(false);
  const editor = useEditor({
    extensions: [StarterKit.configure({ link: { openOnClick: false } }), Markdown, Image.extend({
      addNodeView() {
        return ({ node }) => {
          const dom = document.createElement('img');
          const update = (image: typeof node) => {
            if (image.type !== node.type) return false;
            dom.src = resolveMarkdownImageSrc(cwd, filePath, image.attrs.src || '');
            dom.alt = image.attrs.alt || '';
            dom.title = image.attrs.title || '';
            return true;
          };
          update(node);
          return { dom, update };
        };
      },
    }), TableKit, TaskList, TaskItem.configure({ nested: true })],
    content: initial.current,
    contentType: 'markdown',
    editable: false,
    editorProps: { attributes: { 'aria-label': 'Markdown editor', class: 'tako-rich-markdown outline-none' } },
    onUpdate: ({ editor }) => {
      const edited = editor.getMarkdown();
      if (edited === canonical.current) return;
      const diff = new DiffMatchPatch();
      diff.Diff_Timeout = 0.05;
      const source = lastEmitted.current.replace(/\r\n/g, '\n');
      const trailing = source.match(/\n+$/)?.[0] ?? '';
      const [patched, applied] = diff.patch_apply(diff.patch_make(canonical.current, edited), source.slice(0, source.length - trailing.length));
      const result = patched + trailing;
      const manager = editor.markdown;
      const verified = manager && applied.every(Boolean) && comparable(manager.serialize(manager.parse(result))) === comparable(manager.serialize(manager.parse(edited)));
      if (!verified) {
        setReconcileError(true);
        editor.commands.setContent(lastEmitted.current, { contentType: 'markdown', emitUpdate: false });
        return;
      }
      const markdown = initial.current.includes('\r\n') ? result.replace(/\n/g, '\r\n') : result;
      canonical.current = edited;
      lastEmitted.current = markdown;
      setReconcileError(false);
      callbacks.current.onChange(markdown);
    },
  });

  useLayoutEffect(() => {
    if (!editor) return;
    canonical.current = editor.getMarkdown();
    const supported = !hasUnsupportedSyntax(initial.current);
    setSafe(supported);
    editor.setEditable(supported && !readOnly, false);
  }, [editor, readOnly]);

  useEffect(() => {
    if (!editor || dirty || content === lastEmitted.current) return;
    initial.current = content;
    lastEmitted.current = content;
    editor.commands.setContent(content, { contentType: 'markdown', emitUpdate: false });
    canonical.current = editor.getMarkdown();
    const supported = !hasUnsupportedSyntax(content);
    setSafe(supported);
    editor.setEditable(supported && !readOnly, false);
  }, [content, dirty, editor, readOnly]);

  const active = useEditorState({ editor, selector: ({ editor: current }) => ({
    bold: current?.isActive('bold') ?? false, italic: current?.isActive('italic') ?? false,
    strike: current?.isActive('strike') ?? false, heading1: current?.isActive('heading', { level: 1 }) ?? false,
    heading2: current?.isActive('heading', { level: 2 }) ?? false, heading3: current?.isActive('heading', { level: 3 }) ?? false,
    bullet: current?.isActive('bulletList') ?? false, ordered: current?.isActive('orderedList') ?? false,
    task: current?.isActive('taskList') ?? false, quote: current?.isActive('blockquote') ?? false,
  }) });

  if (!editor) return <div className="flex-1 p-4 text-xs text-[#999]">Loading editor…</div>;
  if (!safe) return <div className="flex min-h-0 flex-1 flex-col">
    <div className="border-b border-white/10 px-4 py-2 text-xs text-[#bbb]" role="status">
      This file contains Markdown that cannot be edited visually without changing its formatting. Use Source to edit it safely.
      <button type="button" onClick={onSource} className="ml-3 rounded border border-white/20 px-2 py-1 hover:bg-white/10">Open Source</button>
    </div>
    <MarkdownPreviewSurface content={content} cwd={cwd} filePath={filePath} />
  </div>;

  const insertLink = async () => {
    const href = await showPrompt({ title: 'Link', placeholder: 'https://example.com or relative path', defaultValue: editor.getAttributes('link').href || '' });
    if (href === null) return;
    editor.view.focus();
    if (!href.trim()) editor.chain().extendMarkRange('link').unsetLink().run();
    else if (/^(https?:|mailto:|#|\.?\.?\/|[^:/?#]+(?:[/?#]|$))/i.test(href.trim())) editor.chain().extendMarkRange('link').setLink({ href: href.trim() }).run();
  };
  const insertImage = async () => {
    const src = await showPrompt({ title: 'Insert image', description: 'Enter an image URL or a path relative to this file.', placeholder: 'images/example.png' });
    if (!src?.trim()) return;
    editor.view.focus();
    editor.chain().setImage({ src: src.trim() }).run();
  };
  const tools = [
    { label: 'Body text', icon: Pilcrow, run: () => editor.chain().setParagraph().run() },
    { label: 'Heading 1', icon: Heading1, run: () => editor.chain().toggleHeading({ level: 1 }).run(), active: active?.heading1 },
    { label: 'Heading 2', icon: Heading2, run: () => editor.chain().toggleHeading({ level: 2 }).run(), active: active?.heading2 },
    { label: 'Heading 3', icon: Heading3, run: () => editor.chain().toggleHeading({ level: 3 }).run(), active: active?.heading3 },
    { label: 'Bold', icon: Bold, run: () => editor.chain().toggleBold().run(), active: active?.bold, separator: true },
    { label: 'Italic', icon: Italic, run: () => editor.chain().toggleItalic().run(), active: active?.italic },
    { label: 'Strike', icon: Strikethrough, run: () => editor.chain().toggleStrike().run(), active: active?.strike },
    { label: 'Bullet list', icon: List, run: () => editor.chain().toggleBulletList().run(), active: active?.bullet, separator: true },
    { label: 'Numbered list', icon: ListOrdered, run: () => editor.chain().toggleOrderedList().run(), active: active?.ordered },
    { label: 'Checklist', icon: ListTodo, run: () => editor.chain().toggleTaskList().run(), active: active?.task },
    { label: 'Quote', icon: Quote, run: () => editor.chain().toggleBlockquote().run(), active: active?.quote, separator: true },
    { label: 'Link', icon: Link, run: () => void insertLink() },
    { label: 'Image', icon: ImagePlus, run: () => void insertImage() },
  ];
  return <div className="flex min-h-0 flex-1 flex-col">
    <div role="toolbar" aria-label="Markdown formatting" className="flex shrink-0 items-center gap-0.5 overflow-x-auto border-b border-white/10 bg-[#111] px-3 py-1.5">
      {tools.map(tool => <React.Fragment key={tool.label}>{tool.separator && <span className="mx-1 h-5 w-px shrink-0 bg-white/10" />}<button type="button" title={tool.label} aria-label={tool.label} disabled={readOnly} aria-pressed={tool.active ?? false} onMouseDown={event => event.preventDefault()} onClick={() => { editor.view.focus(); tool.run(); }} className={`inline-flex size-7 shrink-0 items-center justify-center rounded focus-visible:outline focus-visible:outline-1 focus-visible:outline-white disabled:opacity-40 ${tool.active ? 'bg-white/15 text-white' : 'text-[#aaa] hover:bg-white/10 hover:text-white'}`}><tool.icon size={15} /></button></React.Fragment>)}
      <div className="relative shrink-0"><button type="button" title="More blocks" aria-label="More blocks" aria-expanded={more} disabled={readOnly} onClick={() => setMore(!more)} className="inline-flex size-7 items-center justify-center rounded text-[#aaa] hover:bg-white/10"><Ellipsis size={16} /></button></div>
    </div>
    {more && <div className="flex gap-2 border-b border-white/10 px-3 py-2 text-xs">{[{ label: 'Code block', icon: Code2, run: () => editor.chain().toggleCodeBlock().run() }, { label: 'Insert table', icon: List, run: () => editor.chain().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run() }].map(item => <button key={item.label} onMouseDown={event => event.preventDefault()} onClick={() => { editor.view.focus(); item.run(); setMore(false); }} className="flex items-center gap-1 rounded px-2 py-1 hover:bg-white/10"><item.icon size={14} />{item.label}</button>)}</div>}
    {reconcileError && <div role="alert" className="border-b border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">This change could not be applied without altering other Markdown. The last safe version was restored; use Source for this edit.</div>}
    <div className="min-h-0 flex-1 overflow-auto px-6 py-5"><EditorContent editor={editor} className="mx-auto max-w-3xl" /></div>
  </div>;
}
