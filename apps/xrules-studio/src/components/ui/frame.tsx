'use client';
// The one page frame (docs/ui-foundation.md): sticky header with title + status at top-left, exactly one
// primary action at top-right, secondary actions as tertiary/ghost, rare ones in a "…" menu.
import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { MoreHorizontal } from 'lucide-react';

/** Status words → one of five meanings. Colour is never the only signal: the word is always shown. */
export type Tone = 'action' | 'pass' | 'attn' | 'fail' | 'draft';
const PASS = ['published', 'live', 'active', 'ok', 'success', 'succeeded', 'pass', 'passed', 'ready', 'approved', 'healthy', 'done'];
const ATTN = ['pending', 'waiting', 'running', 'training', 'testing', 'review', 'in_review', 'submitted', 'warning', 'stale', 'queued', 'scheduled'];
const FAIL = ['failed', 'fail', 'error', 'revoked', 'rejected', 'blocked', 'broken', 'down'];
export function toneOf(status?: string | null): Tone {
  const s = String(status ?? '').toLowerCase().replace(/\s+/g, '_');
  if (PASS.includes(s)) return 'pass';
  if (ATTN.includes(s)) return 'attn';
  if (FAIL.includes(s)) return 'fail';
  return 'draft';
}

export function Status({ tone, children }: { tone: Tone; children: React.ReactNode }) {
  return <span className={`st st-${tone}`}><span aria-hidden className="st-mark" />{children}</span>;
}

export function OverflowMenu({ items, label = 'More actions' }: { items: { label: string; onClick?: () => void; href?: string; danger?: boolean; hidden?: boolean }[]; label?: string }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const off = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', off); document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('mousedown', off); document.removeEventListener('keydown', esc); };
  }, [open]);
  const shown = items.filter(i => !i.hidden);
  if (!shown.length) return null;
  return (
    <div ref={ref} className="relative">
      <button type="button" aria-label={label} title={label} aria-expanded={open} onClick={() => setOpen(o => !o)}
        className="h-10 w-10 flex items-center justify-center text-[#161616] hover:bg-[#e8e8e8]"><MoreHorizontal className="h-4 w-4" /></button>
      {open && (
        <div role="menu" className="absolute right-0 top-10 z-40 min-w-[200px] bg-white shadow-[0_2px_6px_rgba(0,0,0,0.3)] py-1">
          {shown.map(i => i.href
            ? <Link key={i.label} role="menuitem" href={i.href} onClick={() => setOpen(false)} className={`block px-4 h-10 leading-10 text-[14px] hover:bg-[#e8e8e8] ${i.danger ? 'text-[#da1e28]' : 'text-[#161616]'}`}>{i.label}</Link>
            : <button key={i.label} role="menuitem" type="button" onClick={() => { setOpen(false); i.onClick?.(); }} className={`w-full text-left px-4 h-10 text-[14px] hover:bg-[#e8e8e8] ${i.danger ? 'text-[#da1e28]' : 'text-[#161616]'}`}>{i.label}</button>)}
        </div>
      )}
    </div>
  );
}

/**
 * The page header every screen uses. Sticky inside the scrolling <main>, so the primary action never scrolls away.
 * - `primary`: the one filled blue button. Any other filled button placed in `actions` is shown as tertiary (CSS).
 * - `actions`: secondary, tertiary/ghost.  - `more`: rare actions, in the "…" menu.  - `status`: shown after the title.
 */
export function FrameHead({ title, status, sub, stats, actions, primary, more, lifecycle }: {
  title: React.ReactNode; status?: React.ReactNode; sub?: React.ReactNode;
  stats?: { label: string; value: string | number }[];
  actions?: React.ReactNode; primary?: React.ReactNode; more?: Parameters<typeof OverflowMenu>[0]['items'];
  lifecycle?: React.ReactNode;
}) {
  const hasActions = true; void (actions || primary || more);
  return (
    <div className="page-head">
      <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
        <div className="flex-1 min-w-[min(100%,360px)]">
          <div className="flex flex-wrap items-baseline gap-x-3">
            <h1 className="text-[28px] leading-9 font-normal text-[#161616]">{title}</h1>
            {status}
          </div>
          {sub && <div className="text-[14px] text-[#525252] mt-1">{sub}</div>}
          {stats && stats.length > 0 && (
            <div className="mt-2 text-[14px] text-[#525252] tabular-nums">
              {stats.map((s, i) => <span key={i}>{i > 0 && ' · '}{s.value} {s.label.toLowerCase()}</span>)}
            </div>
          )}
        </div>
        {hasActions && (
          <div className="page-actions flex flex-wrap items-center gap-2">
            <JumpTo />
            {actions}
            {more && <OverflowMenu items={more} />}
            {primary}
          </div>
        )}
      </div>
      {lifecycle && <div className="mt-3">{lifecycle}</div>}
    </div>
  );
}

/** Main work area with an optional right context/results panel and a bottom history drawer. */
export function WorkArea({ children, aside, history, historyLabel = 'History' }: { children: React.ReactNode; aside?: React.ReactNode; history?: React.ReactNode; historyLabel?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="min-w-0">
      <div className={aside ? 'grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(320px,420px)] items-start' : ''}>
        <div className="min-w-0">{children}</div>
        {aside && <aside className="min-w-0 lg:sticky lg:top-[var(--head-h,96px)]">{aside}</aside>}
      </div>
      {history && (
        <div className="mt-8 border-t border-[#e0e0e0]">
          <button type="button" aria-expanded={open} onClick={() => setOpen(o => !o)} className="h-10 px-0 text-[14px] text-[#0f62fe] hover:underline">{open ? `Hide ${historyLabel.toLowerCase()}` : historyLabel}</button>
          {open && <div className="pt-2">{history}</div>}
        </div>
      )}
    </div>
  );
}

/** Press the visible button on the open page whose label matches (command palette: run tests, submit…). */
export function pressOnPage(label: RegExp): boolean {
  const b = Array.from(document.querySelectorAll<HTMLElement>('main button, main a')).find(x => label.test((x.textContent || '').trim()) && !(x as HTMLButtonElement).disabled && x.offsetParent);
  if (b) { b.scrollIntoView({ block: 'center' }); b.click(); return true; }
  return false;
}

/** Scroll to the next failing case / red status after the current scroll position, wrapping around. */
export function nextFailing(): boolean {
  const main = document.querySelector('main'); if (!main) return false;
  const marks = Array.from(main.querySelectorAll<HTMLElement>('.st-fail, [data-status="fail"]')).filter(e => e.offsetParent);
  if (!marks.length) return false;
  const head = (main.querySelector('.page-head') as HTMLElement | null)?.offsetHeight || 0;
  const y = main.scrollTop + head + 8;
  const next = marks.find(e => e.getBoundingClientRect().top + main.scrollTop - main.getBoundingClientRect().top > y + 4) || marks[0];
  main.scrollTo({ top: next.getBoundingClientRect().top + main.scrollTop - main.getBoundingClientRect().top - head - 16 });
  next.animate?.([{ outline: '2px solid #da1e28' }, { outline: '2px solid transparent' }], { duration: 1200 });
  return true;
}

/** "Jump to" for long pages: the page's section headings, plus "Next failing" when something on the page fails. */
export function JumpTo() {
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<{ label: string; el: HTMLElement }[]>([]);
  const [fails, setFails] = useState(0);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const scan = () => {
      const main = document.querySelector('main'); if (!main) return;
      setItems(Array.from(main.querySelectorAll<HTMLElement>('h2')).filter(h => h.offsetParent && (h.textContent || '').trim()).map(h => ({ label: (h.textContent || '').trim().slice(0, 60), el: h })));
      setFails(main.querySelectorAll('.st-fail, [data-status="fail"]').length);
    };
    scan(); const t = setInterval(scan, 2000); return () => clearInterval(t);
  }, []);
  useEffect(() => { if (!open) return; const off = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); }; document.addEventListener('mousedown', off); return () => document.removeEventListener('mousedown', off); }, [open]);
  if (items.length < 3 && !fails) return null;
  const go = (el: HTMLElement) => { const main = document.querySelector('main')!; const head = (main.querySelector('.page-head') as HTMLElement | null)?.offsetHeight || 0; main.scrollTo({ top: el.getBoundingClientRect().top + main.scrollTop - main.getBoundingClientRect().top - head - 16 }); setOpen(false); };
  return (
    <div ref={ref} className="relative">
      <button type="button" aria-expanded={open} onClick={() => setOpen(o => !o)} className="h-10 px-3 text-[14px] text-[#0f62fe] hover:bg-[#e8e8e8]">Jump to</button>
      {open && (
        <div role="menu" className="absolute right-0 top-10 z-40 min-w-[220px] max-h-[60vh] overflow-y-auto bg-white shadow-[0_2px_6px_rgba(0,0,0,0.3)] py-1">
          {fails > 0 && <button type="button" role="menuitem" onClick={() => { nextFailing(); setOpen(false); }} className="w-full text-left px-4 h-10 text-[14px] text-[#da1e28] hover:bg-[#e8e8e8]">Next failing ({fails})</button>}
          {items.map((it, i) => <button key={i} type="button" role="menuitem" onClick={() => go(it.el)} className="w-full text-left px-4 h-10 text-[14px] text-[#161616] hover:bg-[#e8e8e8] truncate">{it.label}</button>)}
        </div>
      )}
    </div>
  );
}

/** Bulk select for any list with actions: a custom check box per row and a Carbon batch-action bar. */
export function useSelection<T extends string>() {
  const [sel, setSel] = useState<Set<T>>(new Set());
  return {
    sel, size: sel.size, has: (id: T) => sel.has(id),
    toggle: (id: T) => setSel(s => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n; }),
    setAll: (ids: T[], on: boolean) => setSel(on ? new Set(ids) : new Set()),
    clear: () => setSel(new Set()),
  };
}
export function SelectBox({ checked, onChange, label }: { checked: boolean; onChange: () => void; label: string }) {
  return (
    <button type="button" role="checkbox" aria-checked={checked} aria-label={label} onClick={e => { e.stopPropagation(); onChange(); }}
      className={`h-4 w-4 flex items-center justify-center border ${checked ? 'bg-[#161616] border-[#161616] text-white' : 'border-[#161616] bg-white'}`}>
      {checked && <svg viewBox="0 0 12 12" className="h-3 w-3" aria-hidden><path d="M2 6l3 3 5-6" fill="none" stroke="currentColor" strokeWidth="1.6" /></svg>}
    </button>
  );
}
export function BulkBar({ count, actions, onCancel }: { count: number; actions: { label: string; onClick: () => void; disabled?: boolean }[]; onCancel: () => void }) {
  if (!count) return null;
  return (
    <div className="sticky top-[var(--head-h,0px)] z-10 h-12 flex items-center bg-[#0f62fe] text-white text-[14px]" role="toolbar" aria-label="Bulk actions">
      <span className="px-4 flex-1">{count} selected</span>
      {actions.map(a => <button key={a.label} type="button" disabled={a.disabled} onClick={a.onClick} className="h-12 px-4 hover:bg-[#0353e9] disabled:opacity-50">{a.label}</button>)}
      <span aria-hidden className="w-px h-6 bg-white/40" />
      <button type="button" onClick={onCancel} className="h-12 px-4 hover:bg-[#0353e9]">Cancel</button>
    </div>
  );
}

/** "8 of 10 pass · 2 failing": green only when all pass, amber when some fail, grey when nothing ran. */
export function PassCount({ pass, total, ran = true, suffix = 'pass' }: { pass: number; total: number; ran?: boolean; suffix?: string }) {
  if (!total || !ran) return <Status tone="draft">{!total ? 'No cases' : `${total} cases, not run yet`}</Status>;
  const fail = total - pass;
  return <span data-status={fail ? 'fail' : 'pass'}><Status tone={fail ? 'attn' : 'pass'}>{pass} of {total} {suffix}{fail ? ` · ${fail} failing` : ''}</Status></span>;
}

/** Long values cut in the middle ("/xrules/v1/de…/loan"), the full value as a tooltip. */
export function MidText({ text, max = 40, className = '' }: { text: string; max?: number; className?: string }) {
  const t = String(text ?? '');
  const shown = t.length <= max ? t : `${t.slice(0, Math.ceil((max - 1) / 2))}…${t.slice(t.length - Math.floor((max - 1) / 2))}`;
  return <span title={t.length > max ? t : undefined} className={className}>{shown}</span>;
}
/** A small copy button for URLs and ids. */
export function CopyButton({ value, label = 'Copy' }: { value: string; label?: string }) {
  const [done, setDone] = useState(false);
  return <button type="button" aria-label={`${label} ${value}`} onClick={e => { e.stopPropagation(); navigator.clipboard?.writeText(value).then(() => { setDone(true); setTimeout(() => setDone(false), 1500); }); }}
    className="ml-2 h-6 px-1.5 text-[12px] text-[#0f62fe] hover:bg-[#e8e8e8]">{done ? 'Copied' : 'Copy'}</button>;
}
