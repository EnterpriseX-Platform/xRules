'use client';
// A box whose text is read when it is left (Enter leaves it, Escape puts the old text back), so a value half typed is
// never saved. `ok` says whether the text can be used; a text that can't stays in the box, marked and not saved.
import { useState } from 'react';

export const FIELD = 'h-8 w-full min-w-0 bg-transparent px-2 text-[14px] text-[#161616] outline-none hover:bg-[#f4f4f4] focus:bg-white focus:outline focus:outline-2 focus:outline-[#0f62fe] focus:-outline-offset-2 disabled:hover:bg-transparent';
export const BOXED = 'h-8 w-full min-w-0 bg-[#f4f4f4] border-b border-[#8d8d8d] px-2 text-[14px] text-[#161616] outline-none focus:outline focus:outline-2 focus:outline-[#0f62fe] focus:-outline-offset-2 disabled:border-transparent';
export function EditText({ value, onDone, ok, className = FIELD, ...rest }: { value: string; onDone: (text: string) => void; ok?: (text: string) => boolean; className?: string } & Omit<React.InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange'>) {
  const [draft, setDraft] = useState<string | null>(null);
  const wrong = draft !== null && !!ok && !ok(draft);
  return <input {...rest} value={draft ?? value} aria-invalid={wrong || undefined} className={`${className} ${wrong ? '!outline !outline-2 !outline-[#da1e28] -outline-offset-2' : ''}`}
    onFocus={e => { const el = e.currentTarget; requestAnimationFrame(() => { if (document.activeElement === el && el.selectionStart === el.selectionEnd) el.select(); }); }}
    onChange={e => setDraft(e.target.value)}
    onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); e.currentTarget.blur(); } if (e.key === 'Escape' && draft !== null) { e.preventDefault(); e.stopPropagation(); setDraft(null); } }}
    onBlur={() => { const t = draft; if (t === null) return; if (t !== value && ok && !ok(t)) return; setDraft(null); if (t !== value) onDone(t); }} />;
}
