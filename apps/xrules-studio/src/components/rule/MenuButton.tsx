'use client';
// A button with a list under it: "Add", "Insert", the "…" of a row or a column. The list is drawn on top of the page, so
// a table with its own scroll does not cut it. Keys as in OverflowMenu; with `find` a search box takes the focus first.
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown, MoreHorizontal } from 'lucide-react';
import { menuStep } from '@/lib/frame-size';

export type Entry = { label: string; onClick: () => void; group?: string; hint?: string; danger?: boolean; hidden?: boolean; disabled?: boolean };

export function MenuButton({ items, label, text, find, className, keepFocus, onOpen }: {
  items: Entry[] | /** a long list, made only when it is opened */ (() => Entry[]); /** name for screen readers */ label: string; /** the words on the button; none = "…" */ text?: string; find?: boolean; className?: string;
  /** the focus stays where the picked action puts it, instead of going back to the button */ keepFocus?: boolean; onOpen?: () => void;
}) {
  const [at, setAt] = useState<DOMRect | null>(null); const [q, setQ] = useState('');
  const btn = useRef<HTMLButtonElement>(null); const list = useRef<HTMLDivElement>(null); const box = useRef<HTMLInputElement>(null);
  const open = !!at; const close = (back = true) => { setAt(null); setQ(''); if (back) btn.current?.focus(); };
  const entries = () => Array.from(list.current?.querySelectorAll<HTMLElement>('[role="menuitem"]:not(:disabled)') || []);
  useEffect(() => { if (open) (box.current || entries()[0])?.focus({ preventScroll: true }); }, [open]);
  useEffect(() => {
    if (!open) return;
    const off = (e: Event) => { const t = e.target as Node; if (!btn.current?.contains(t) && !list.current?.contains(t)) { setAt(null); setQ(''); } };
    // heard first and marked as used: the same Escape does not also close the panel around the menu
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); } };
    document.addEventListener('mousedown', off); document.addEventListener('keydown', esc, true); window.addEventListener('scroll', off, true); window.addEventListener('resize', off);
    return () => { document.removeEventListener('mousedown', off); document.removeEventListener('keydown', esc, true); window.removeEventListener('scroll', off, true); window.removeEventListener('resize', off); };
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const s = q.trim().toLowerCase();
  const listed = typeof items !== 'function' ? items : open ? items() : [];
  const shown = listed.filter(i => !i.hidden && (!s || i.label.toLowerCase().includes(s) || (i.hint || '').toLowerCase().includes(s)));
  if (typeof items !== 'function' && !items.some(i => !i.hidden)) return null;
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === 'Tab') { close(); return; }
    const inBox = e.target === box.current; if (inBox && e.key === 'Enter') { e.preventDefault(); entries()[0]?.click(); return; }
    if (inBox && (e.key === 'Home' || e.key === 'End')) return;
    const all = entries(); const to = menuStep(e.key, all.indexOf(document.activeElement as HTMLElement), all.length); if (to >= 0) { e.preventDefault(); all[to].focus(); }
  };
  const below = at ? window.innerHeight - at.bottom > 260 || at.top < 260 : true;
  return (
    <>
      <button ref={btn} type="button" aria-label={label} title={text ? undefined : label} aria-haspopup="menu" aria-expanded={open} onMouseDown={() => onOpen?.()} onClick={() => (open ? close() : setAt(btn.current!.getBoundingClientRect()))}
        className={className ?? (text ? 'h-10 px-3 inline-flex items-center gap-1 text-[14px] text-[#0f62fe] hover:bg-[#e8e8e8] whitespace-nowrap' : 'h-8 w-8 inline-flex items-center justify-center text-[#161616] hover:bg-[#e0e0e0]')}>
        {text ? <>{text}<ChevronDown aria-hidden className="h-4 w-4" /></> : <MoreHorizontal aria-hidden className="h-4 w-4" />}</button>
      {at && createPortal(
        <div ref={list} role="menu" aria-label={label} onKeyDown={onKey} className="fixed z-[1000] min-w-[200px] max-w-[320px] bg-white shadow-[0_2px_6px_rgba(0,0,0,0.3)] py-1 flex flex-col"
          style={{ right: Math.max(8, window.innerWidth - Math.max(at.right, 216)), maxHeight: Math.min(400, (below ? window.innerHeight - at.bottom : at.top) - 8), ...(below ? { top: at.bottom } : { bottom: window.innerHeight - at.top }) }}>
          {find && <input ref={box} type="search" aria-label="Find" placeholder="Find" value={q} onChange={e => setQ(e.target.value)} className="h-10 shrink-0 mx-4 mb-1 px-3 bg-[#f4f4f4] border-b border-[#8d8d8d] text-[14px] outline-none focus:outline focus:outline-2 focus:outline-[#0f62fe] focus:-outline-offset-2" />}
          <div className="overflow-y-auto">
            {shown.map((i, k) => <div key={`${i.group || ''}${i.label}${k}`}>
              {i.group && i.group !== shown[k - 1]?.group && <div className="px-4 pt-3 pb-1 text-[12px] text-[#525252]">{i.group}</div>}
              <button role="menuitem" type="button" disabled={i.disabled} title={i.hint} onClick={() => { close(!keepFocus); i.onClick(); }}
                className={`w-full text-left px-4 min-h-8 py-1.5 text-[14px] leading-5 hover:bg-[#e8e8e8] focus:bg-[#e8e8e8] disabled:text-[#8d8d8d] ${find ? '' : 'min-h-10'} ${i.danger ? 'text-[#da1e28]' : 'text-[#161616]'}`}>{i.label}</button></div>)}
            {!shown.length && <div className="px-4 py-2 text-[14px] text-[#525252]">Nothing found</div>}
          </div>
        </div>, document.body)}
    </>
  );
}
