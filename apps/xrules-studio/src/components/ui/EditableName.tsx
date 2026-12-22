'use client';
// A name shown as a heading that becomes a text box on click (or Enter): Enter or leaving the box saves, Escape keeps the old name.
import { useState } from 'react';

export function EditableName({ name, onSave, className = '', label = 'Name', canEdit = true }: { name: string; onSave: (n: string) => Promise<unknown> | void; className?: string; label?: string; canEdit?: boolean }) {
  const [text, setText] = useState<string | null>(null);
  const [error, setError] = useState('');
  if (!canEdit) return <span className={className}>{name}</span>;
  const save = async () => {
    const t = (text ?? '').trim(); setText(null);
    if (!t || t === name) return;
    try { setError(''); await onSave(t); } catch (e: any) { setError(`Couldn't rename — ${e?.message || 'the server did not answer'}`); }
  };
  return (
    <span className="block">
      {text === null
        ? <button type="button" title="Rename" aria-label={`${label}: ${name}. Rename`} className={`text-left hover:bg-[#e8e8e8] focus:outline focus:outline-2 focus:outline-[#0f62fe] ${className}`} onClick={() => setText(name)}>{name}</button>
        : <input autoFocus aria-label={label} value={text} onFocus={e => e.currentTarget.select()} onChange={e => setText(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); e.currentTarget.blur(); } if (e.key === 'Escape') { e.stopPropagation(); setText(null); } }}
            onBlur={save} className={`w-full bg-[#f4f4f4] border-b-2 border-[#0f62fe] outline-none px-1 ${className}`} />}
      {error && <span role="status" className="block text-[13px] text-[#da1e28]">{error}</span>}
    </span>
  );
}
