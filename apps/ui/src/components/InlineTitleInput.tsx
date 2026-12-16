import React, { useLayoutEffect, useRef, useState } from 'react';

/** Enter/Tab/blur commit once; Escape and IME composition never submit. */
export function InlineTitleInput({ value, label, onCommit, onCancel }: {
  value: string;
  label: string;
  onCommit: (value: string) => void;
  onCancel: () => void;
}) {
  const [draft, setDraft] = useState(value);
  const input = useRef<HTMLInputElement>(null);
  const settled = useRef(false);
  useLayoutEffect(() => { input.current?.focus(); input.current?.select(); }, []);
  const commit = () => {
    if (settled.current) return;
    settled.current = true;
    onCommit(draft.trim());
  };
  return <input
    ref={input}
    aria-label={label}
    data-tab-rename-input=""
    className="inline-title-input"
    value={draft}
    onChange={(event) => setDraft(event.target.value)}
    onClick={(event) => event.stopPropagation()}
    onDoubleClick={(event) => event.stopPropagation()}
    onPointerDown={(event) => event.stopPropagation()}
    onKeyDown={(event) => {
      event.stopPropagation();
      if (event.nativeEvent.isComposing || event.keyCode === 229) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        settled.current = true;
        onCancel();
      } else if (event.key === 'Enter' || event.key === 'Tab') {
        if (event.key === 'Enter') event.preventDefault();
        commit();
      }
    }}
    onBlur={commit}
  />;
}
