'use client';
// Date and time typed as text (no browser date picker): "2026-12-02 09:00", "2/12/2026 9:00" or "tomorrow 9:00".
// value / onChange use the same form as <input type="datetime-local">: "YYYY-MM-DDTHH:mm", '' when empty.
import { useEffect, useState } from 'react';

const pad = (n: number) => String(n).padStart(2, '0');
const toLocal = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
export const showDateTime = (v: string) => (v ? v.replace('T', ' ') : '');

export function parseDateTime(text: string, now = new Date()): string | null {
  const t = text.trim().toLowerCase();
  if (!t) return '';
  const time = (s: string) => { const m = /(\d{1,2})(?::(\d{2}))?$/.exec(s.trim()); return m ? [Number(m[1]), Number(m[2] || 0)] : [0, 0]; };
  const rel = /^(today|tomorrow)\b\s*(.*)$/.exec(t);
  if (rel) { const d = new Date(now); if (rel[1] === 'tomorrow') d.setDate(d.getDate() + 1); const [h, mi] = time(rel[2] || '0:00'); d.setHours(h, mi, 0, 0); return h < 24 && mi < 60 ? toLocal(d) : null; }
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ t](\d{1,2})(?::(\d{2}))?)?$/.exec(t);
  let y: number, mo: number, da: number, h = 0, mi = 0;
  if (m) { y = +m[1]; mo = +m[2]; da = +m[3]; h = +(m[4] || 0); mi = +(m[5] || 0); }
  else { m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:\s+(\d{1,2})(?::(\d{2}))?)?$/.exec(t); if (!m) return null; da = +m[1]; mo = +m[2]; y = +m[3]; h = +(m[4] || 0); mi = +(m[5] || 0); }
  const d = new Date(y, mo - 1, da, h, mi);
  if (d.getMonth() !== mo - 1 || d.getDate() !== da || h > 23 || mi > 59) return null;
  return toLocal(d);
}

export function DateTimeField({ id, value, onChange, placeholder = 'On approval', className = '', onBad }: { id?: string; value: string; onChange: (v: string) => void; /** told on every key whether the text is no date, so that a form does not save the one before it; a box that goes away is not wrong */ onBad?: (bad: boolean) => void; placeholder?: string; className?: string }) {
  const [text, setText] = useState(showDateTime(value));
  const [bad, setBad] = useState(false);
  useEffect(() => { setText(showDateTime(value)); }, [value]);
  useEffect(() => () => onBad?.(false), []); // eslint-disable-line react-hooks/exhaustive-deps
  const commit = () => { const v = parseDateTime(text); if (v === null) { setBad(true); return; } setBad(false); onChange(v); setText(showDateTime(v)); };
  return (
    <div>
      <input id={id} type="text" inputMode="text" value={text} placeholder={placeholder} aria-invalid={bad || undefined}
        onChange={e => { setText(e.target.value); setBad(false); onBad?.(parseDateTime(e.target.value) === null); }} onBlur={commit} onKeyDown={e => { if (e.key === 'Enter') commit(); }}
        className={`w-full h-10 px-3 bg-[#f4f4f4] border-b ${bad ? 'border-[#da1e28]' : 'border-[#8d8d8d]'} text-[14px] outline-none focus:outline focus:outline-2 focus:outline-[#0f62fe] ${className}`} />
      {bad && <div className="mt-1 text-[12px] text-[#da1e28]">Not a date and time: use 2026-12-02 09:00</div>}
    </div>
  );
}
