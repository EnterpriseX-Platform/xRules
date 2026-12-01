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
  const hasActions = actions || primary || (more && more.some(m => !m.hidden));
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
