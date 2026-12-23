'use client';
// The one page frame (docs/ui-foundation.md): sticky header with title + status at top-left, exactly one
// primary action at top-right, secondary actions as tertiary/ghost, rare ones in a "…" menu.
import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { MoreVertical, PanelRightOpen, X } from 'lucide-react';
import { measureHead, menuStep, panelHeight } from '@/lib/frame-size';
import { onField, openedByKey, type LastKey } from '@/lib/focus-rules';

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

export type MenuItem = { label: string; onClick?: () => void; href?: string; danger?: boolean; hidden?: boolean; disabled?: boolean };
/**
 * The "…" menu for rare actions.
 * - `items`: label with `onClick` or `href`; `danger` (red), `hidden`, `disabled`.  - `label`: its name for screen readers.
 * - `small`: a 32px button, for 40px table rows.
 * Keys: opening puts the focus on the first item, arrows move, Escape closes and returns to the button.
 */
export function OverflowMenu({ items, label = 'More actions', small, left, icon }: { items: MenuItem[]; label?: string; small?: boolean; /** instead of the three dots, for a menu that is not about more actions */ icon?: React.ReactNode; /** the menu opens to the right of the button: for a button at the left end of a row */ left?: boolean }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null); const btn = useRef<HTMLButtonElement>(null); const menu = useRef<HTMLDivElement>(null);
  const entries = () => Array.from(menu.current?.querySelectorAll<HTMLElement>('[role="menuitem"]:not(:disabled)') || []);
  useEffect(() => {
    if (!open) return;
    entries()[0]?.focus();
    const off = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    // heard first (capture) and marked as used, so the same Escape does not also close the panel or dialog around the menu
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); setOpen(false); btn.current?.focus(); } };
    document.addEventListener('mousedown', off); document.addEventListener('keydown', esc, true);
    return () => { document.removeEventListener('mousedown', off); document.removeEventListener('keydown', esc, true); };
  }, [open]);
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === 'Tab') { setOpen(false); return; }
    const all = entries(); const to = menuStep(e.key, all.indexOf(document.activeElement as HTMLElement), all.length);
    if (to >= 0) { e.preventDefault(); all[to].focus(); }
  };
  const shown = items.filter(i => !i.hidden);
  if (!shown.length) return null;
  const row = (i: MenuItem) => `w-full text-left px-4 h-10 text-[14px] whitespace-nowrap hover:bg-[#f4f4f4] disabled:opacity-40 ${i.danger ? 'text-[#da1e28]' : 'text-[#161616]'}`;
  return (
    <div ref={ref} className="more-menu relative">
      <button ref={btn} type="button" aria-label={label} title={label} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(o => !o)}
        className={`${small ? 'h-8 w-7 text-[#6f6f6f]' : 'h-9 w-9 border border-[#c6c6c6] bg-white text-[#161616]'} flex items-center justify-center rounded hover:bg-[#f4f4f4]`}>{icon || <MoreVertical className="h-4 w-4" />}</button>
      {open && (
        <div ref={menu} role="menu" aria-label={label} onKeyDown={onKey} className={`pop absolute ${left ? 'left-0' : 'right-0'} ${small ? 'top-9' : 'top-10'} z-40 min-w-[200px] bg-white py-1`}>
          {shown.map(i => i.href && !i.disabled
            ? <Link key={i.label} role="menuitem" href={i.href} onClick={() => setOpen(false)} className={`block leading-10 ${row(i)}`}>{i.label}</Link>
            : <button key={i.label} role="menuitem" type="button" disabled={i.disabled} onClick={() => { setOpen(false); btn.current?.focus(); i.onClick?.(); }} className={row(i)}>{i.label}</button>)}
        </div>
      )}
    </div>
  );
}

export type HeadTab = string | { key: string; label: string; count?: number; href?: string; hidden?: boolean; /** finished: a tick before the name */ done?: boolean };
/** The row of underlined tabs, used by FrameHead and by Tabs (pipeline/ui). A tab with `href` is a link, else `onTab(key)` runs. */
export function TabRow({ tabs, tab, onTab }: { tabs: HeadTab[]; tab?: string; onTab?: (key: string) => void }) {
  return (
    <div className="tabs-row">
      {tabs.map(x => typeof x === 'string' ? { key: x, label: x } as Exclude<HeadTab, string> : x).filter(t => !t.hidden).map(t => {
        const on = tab === t.key; const name = t.count === undefined ? t.label : `${t.label} (${t.count.toLocaleString()})`; const text = t.done ? <><span aria-hidden className="mr-1.5">✓</span>{name}<span className="sr-only"> (finished)</span></> : name;
        const c = `h-10 px-4 text-[14px] whitespace-nowrap ${on ? 'border-b-2 border-[#0f62fe] text-[#0043ce] font-semibold' : 'text-[#525252] hover:bg-[#e8e8e8]'}`;
        // the bold text holds the width, so choosing a tab does not move the others
        const inside = <span className="inline-grid"><span aria-hidden className="col-start-1 row-start-1 invisible font-semibold">{text}</span><span className="col-start-1 row-start-1">{text}</span></span>;
        return t.href ? <Link key={t.key} href={t.href} aria-current={on ? 'page' : undefined} className={`flex items-center hover:no-underline ${c}`}>{inside}</Link>
          : <button key={t.key} type="button" aria-current={on ? 'page' : undefined} onClick={() => onTab?.(t.key)} className={c}>{inside}</button>;
      })}
    </div>
  );
}

/** What an empty list or an empty page shows, everywhere the same: one short line in the middle and at most one button.
 *  Inside a Table or a list give it as `empty`; standing alone on a page it is its own white box (`boxed`). */
export function Empty({ children, action, boxed }: { children: React.ReactNode; action?: React.ReactNode; boxed?: boolean }) {
  return (
    <div className={`px-4 py-12 text-center ${boxed ? 'list-box' : ''}`}>
      <div className="mx-auto max-w-[480px] text-[14px] text-[#161616]">{children}</div>
      {action && <div className="mt-4 flex justify-center">{action}</div>}
    </div>
  );
}

export type StepItem = { key: string; label: string; done?: boolean; disabled?: boolean };
/** The numbered steps of a task, always in one row of equal parts. Where the names do not fit, only the open step shows its name
 *  (.steps in globals.css); the others keep their mark and say their name to a screen reader and on hover. */
export function Steps({ steps, current, onPick }: { steps: StepItem[]; current: string; onPick: (key: string) => void }) {
  return (
    <ol className={`steps ${steps.length > 5 ? 'steps-many' : ''}`} aria-label="Steps">
      {steps.map((s, i) => { const cur = s.key === current, done = !!s.done && !cur, name = `${i + 1}. ${s.label}`; const line = cur || done ? '#0f62fe' : '#8d8d8d';
        return (
          <li key={s.key} data-current={cur || undefined}>
            <button type="button" className="step" data-done={done || undefined} disabled={s.disabled} onClick={() => onPick(s.key)} title={name} aria-label={done ? `${name}, done` : name} aria-current={cur ? 'step' : undefined}>
              <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden className="flex-none"><circle cx="8" cy="8" r="7" fill="none" stroke={line} />{done ? <path d="M5 8.2l2 2 4-4.4" fill="none" stroke={line} strokeWidth="1.5" /> : cur ? <circle cx="8" cy="8" r="4" fill={line} /> : null}</svg>
              <span className="step-name">{name}</span>
            </button>
          </li>);
      })}
    </ol>
  );
}

/**
 * The page header every screen uses. Sticky inside the scrolling <main>, so the primary action never scrolls away.
 * - `primary`: the one filled blue button. Any other filled button placed in `actions` is shown as tertiary (CSS).
 * - `actions`: secondary, tertiary/ghost.  - `more`: rare actions, in the "…" menu.  - `status`: shown after the title.
 * - `tabs`, `tab`, `onTab`: the page's tabs, drawn inside the head so they stay in view. `tabs` is a list of names or
 *   { key, label, count?, href?, hidden? }; `tab` is the key of the open one; `onTab(key)` runs on a press (not for href tabs).
 *   Keep the open tab in the address. About 105px high with tabs, 65px without; PageHead and PageHeader take the same three.
 * - `sub`, `stats`, `lifecycle`: extra lines under the title; each makes the head taller, so leave them out beside tabs.
 * AppShell measures the head and publishes its height as --head-h; nothing on a page needs to know the figure.
 */
export type FrameHeadProps = {
  title: React.ReactNode; status?: React.ReactNode; sub?: React.ReactNode;
  stats?: { label: string; value: string | number }[];
  actions?: React.ReactNode; primary?: React.ReactNode; more?: MenuItem[];
  lifecycle?: React.ReactNode;
  tabs?: HeadTab[]; tab?: string; onTab?: (key: string) => void;
};
export function FrameHead({ title, status, sub, stats, actions, primary, more, lifecycle, tabs, tab, onTab }: FrameHeadProps) {
  const hasActions = true; void (actions || primary || more);
  return (
    <div className={`page-head ${tabs?.length ? 'page-head-tabs' : ''}`}>
      <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
        <div className="flex-1 min-w-[min(100%,200px)]">
          <div className="flex flex-wrap items-center gap-x-3">
            <h1 className="text-[20px] leading-[30px] font-semibold text-[#0043ce]">{title}</h1>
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
          <div className="page-actions flex flex-wrap items-center justify-end gap-2 ml-auto">
            <JumpTo />
            {actions}
            {more && <OverflowMenu items={more} />}
            {primary}
          </div>
        )}
      </div>
      {lifecycle && <div className="mt-3">{lifecycle}</div>}
      {tabs && tabs.length > 0 && <nav aria-label="Views of this page" className="mt-2"><TabRow tabs={tabs} tab={tab} onTab={onTab} /></nav>}
    </div>
  );
}

const readClosed = (key?: string) => { try { return !!key && localStorage.getItem(`xrules:panel:${key}`) === 'closed'; } catch { return false; } };
/**
 * Work on the left, evidence on the right (`aside`), and a folded history under both (`history`).
 * From a 1280px window the panel stands beside the work, stays under the page head and scrolls inside itself; its last
 * line is always on screen. In a smaller window it comes under the work at its full height.
 * - `aside`: the panel's content; null or false = no panel, and the work takes the full width.
 * - `width`: 320 for facts, 360 (default) for results, 400 for a trace or review evidence.
 * - `asideTitle`: draws the panel as a white box with a 48px heading; without it (and without onClose or closable) the
 *   content is placed as it is, e.g. your own <Panel>.  - `asideActions`: buttons in that heading.  - `asideFlush`: no padding.
 * Closing, one of two:
 * - `onClose`: the panel shows the item chosen on the left. Close and Escape call it; clear the choice there. The focus
 *   goes back to where it was. Give the item's id as `asideKey`: a new item starts at its top, in a small window comes into
 *   view, and takes the focus when Enter or Space opened it.
 * - `closable="some-key"`: the panel belongs to the page. Closing folds it to a narrow button that opens it again, remembered
 *   in this browser under that key. Add `open` and `onOpenChange` only when the page itself must open or close it.
 */
export function WorkArea({ children, aside, width = 360, asideTitle, asideActions, asideFlush, asideKey, onClose, closable, open: openProp, onOpenChange, history, historyLabel = 'History' }: {
  children: React.ReactNode; aside?: React.ReactNode; width?: 320 | 360 | 400;
  asideTitle?: string; asideActions?: React.ReactNode; asideFlush?: boolean; asideKey?: string;
  onClose?: () => void; closable?: string; open?: boolean; onOpenChange?: (open: boolean) => void;
  history?: React.ReactNode; historyLabel?: string;
}) {
  const [past, setPast] = useState(false);
  const [mine, setMine] = useState(() => !readClosed(closable));
  const grid = useRef<HTMLDivElement>(null); const panel = useRef<HTMLElement>(null); const body = useRef<HTMLDivElement>(null);
  const closeBtn = useRef<HTMLButtonElement>(null); const openBtn = useRef<HTMLButtonElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const from = useRef<HTMLElement | null>(null); const lastKey = useRef(asideKey); const pressed = useRef<LastKey>(null); const follow = useRef(false);
  const has = !!aside; const open = openProp ?? (closable ? mine : true); const shown = has && open;
  const name = asideTitle || 'Details'; const boxed = !!(asideTitle || onClose || closable);

  // the room between where the panel starts now and the foot of the page; it grows as the page scrolls
  useEffect(() => {
    const g = grid.current; const main = g?.closest('main');
    if (!shown || !g || !main) return;
    const fit = () => { const box = main.getBoundingClientRect();
      panel.current?.style.setProperty('--panel-h', `${panelHeight({ view: main.clientHeight, head: measureHead(main), top: g.getBoundingClientRect().top - box.top })}px`); };
    fit();
    const ro = new ResizeObserver(fit); ro.observe(main); Array.from(main.children).forEach(c => ro.observe(c));
    main.addEventListener('scroll', fit, { passive: true });
    return () => { ro.disconnect(); main.removeEventListener('scroll', fit); };
  }, [shown]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => { pressed.current = { key: e.key, at: Date.now() }; }; const click = () => { pressed.current = null; };
    document.addEventListener('keydown', key, true); document.addEventListener('pointerdown', click, true);
    return () => { document.removeEventListener('keydown', key, true); document.removeEventListener('pointerdown', click, true); };
  }, []);
  // another item chosen: start at its top; when the panel is under the work, bring it into view; opened with the keyboard,
  // the focus goes to its heading, so the panel is read and used without passing the rest of the list
  useEffect(() => {
    if (lastKey.current !== asideKey) {
      lastKey.current = asideKey; follow.current = false; if (!asideKey) return;
      const on = document.activeElement as HTMLElement | null;
      if (!panel.current?.contains(on)) {
        if (on && on !== document.body) from.current = on;
        follow.current = openedByKey(pressed.current, Date.now(), onField(on));
      }
      body.current?.scrollTo({ top: 0 });
      if (!window.matchMedia('(min-width: 1280px)').matches) panel.current?.scrollIntoView({ block: 'start' });
    }
    if (follow.current && shown) { follow.current = false; (heading.current || body.current)?.focus({ preventScroll: true }); }
  }, [asideKey, shown]);

  const setOpen = (v: boolean) => {
    setMine(v); onOpenChange?.(v);
    try { if (closable) { if (v) localStorage.removeItem(`xrules:panel:${closable}`); else localStorage.setItem(`xrules:panel:${closable}`, 'closed'); } } catch {}
    // the pressed button is gone: the focus goes to the one that undoes it
    requestAnimationFrame(() => (v ? closeBtn : openBtn).current?.focus());
  };
  const close = () => {
    if (!onClose) { setOpen(false); return; }
    onClose(); const back = from.current;
    requestAnimationFrame(() => { if (back?.isConnected) back.focus(); });
  };
  // Escape closes the chosen item only when nothing nearer uses the key: a dialog, an open menu, a field being typed in
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key !== 'Escape' || !onClose || !shown || e.defaultPrevented) return;
    const t = e.target as HTMLElement;
    if (t.closest('input, textarea, select, [contenteditable="true"], [role="dialog"], [aria-expanded="true"]') || document.querySelector('[role="dialog"][aria-modal="true"]')) return;
    e.preventDefault(); close();
  };
  return (
    <div className="min-w-0" onKeyDown={onKey}>
      <div ref={grid} className={!has ? '' : open ? `work-beside work-${width}` : 'work-beside work-folded'}>
        <div className="min-w-0">{children}</div>
        {shown && (
          <aside ref={panel} aria-label={name} className={`work-aside min-w-0 ${boxed ? 'bg-white border border-[#e0e0e0]' : ''}`}>
            {boxed && (
              <div className="h-12 shrink-0 pl-4 pr-1 flex items-center gap-2 border-b border-[#e0e0e0]">
                <h2 ref={heading} tabIndex={-1} className="flex-1 min-w-0 truncate text-[16px] text-[#161616]" title={name}>{name}</h2>
                {asideActions}
                {(onClose || closable) && <button ref={closeBtn} type="button" aria-label={`Close ${name}`} title="Close" onClick={close} className="h-10 w-10 shrink-0 flex items-center justify-center text-[#525252] hover:bg-[#e8e8e8]"><X className="h-4 w-4" /></button>}
              </div>
            )}
            {/* in the tab order, so the arrow keys can scroll it */}
            <div ref={body} tabIndex={0} role="group" aria-label={name} className={`work-aside-body ${boxed && !asideFlush ? 'p-4' : ''}`}>{aside}</div>
          </aside>
        )}
        {has && !open && (
          <button ref={openBtn} type="button" aria-expanded={false} aria-label={`Show ${name}`} title={`Show ${name}`} onClick={() => setOpen(true)} className="work-open text-[14px] text-[#0f62fe] bg-white border border-[#e0e0e0] hover:bg-[#e8e8e8]">
            <PanelRightOpen aria-hidden className="h-4 w-4" /><span className="xl:hidden">Show {name}</span>
          </button>
        )}
      </div>
      {history && (
        <div className="mt-8 border-t border-[#e0e0e0]">
          <button type="button" aria-expanded={past} onClick={() => setPast(o => !o)} className="h-10 px-0 text-[14px] text-[#0f62fe] hover:underline">{past ? `Hide ${historyLabel.toLowerCase()}` : historyLabel}</button>
          {past && <div className="pt-2">{history}</div>}
        </div>
      )}
    </div>
  );
}

/** The visible button on the open page whose label matches; `head`: only in the page head, where it is the page's own action. */
export const findOnPage = (label: RegExp, head = false): HTMLElement | undefined =>
  Array.from(document.querySelectorAll<HTMLElement>(head ? 'main .page-actions button, main .page-actions a' : 'main button, main a')).find(x => label.test((x.textContent || '').trim()) && !(x as HTMLButtonElement).disabled && x.offsetParent);
/** Press it (command palette: run tests, submit…). */
export function pressOnPage(label: RegExp, head = false): boolean {
  const b = findOnPage(label, head);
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
  const [long, setLong] = useState(false);   // a page that is all in view, or nearly, needs no way to move in it
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const scan = () => {
      const main = document.querySelector('main'); if (!main) return;
      setItems(Array.from(main.querySelectorAll<HTMLElement>('h2')).filter(h => h.offsetParent && (h.textContent || '').trim()).map(h => ({ label: (h.textContent || '').trim().slice(0, 60), el: h })));
      setLong(main.scrollHeight > main.clientHeight * 1.4);
      setFails(main.querySelectorAll('.st-fail, [data-status="fail"]').length);
    };
    scan(); const t = setInterval(scan, 2000); return () => clearInterval(t);
  }, []);
  useEffect(() => { if (!open) return; const off = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); }; document.addEventListener('mousedown', off); return () => document.removeEventListener('mousedown', off); }, [open]);
  if (!long || (items.length < 3 && !fails)) return null;
  const go = (el: HTMLElement) => { const main = document.querySelector('main')!; const head = (main.querySelector('.page-head') as HTMLElement | null)?.offsetHeight || 0; main.scrollTo({ top: el.getBoundingClientRect().top + main.scrollTop - main.getBoundingClientRect().top - head - 16 }); setOpen(false); };
  return (
    <div ref={ref} className="more-menu relative">
      <button type="button" aria-expanded={open} onClick={() => setOpen(o => !o)} className="h-10 px-3 text-[14px] text-[#0f62fe] hover:bg-[#e8e8e8]">Jump to</button>
      {open && (
        <div role="menu" className="pop absolute right-0 top-10 z-40 min-w-[220px] max-h-[60vh] overflow-y-auto bg-white py-1">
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
      className={`h-4 w-4 !rounded-[3px] flex items-center justify-center border ${checked ? 'bg-[#161616] border-[#161616] text-white' : 'border-[#161616] bg-white'}`}>
      {checked && <svg viewBox="0 0 12 12" className="h-3 w-3" aria-hidden><path d="M2 6l3 3 5-6" fill="none" stroke="currentColor" strokeWidth="1.6" /></svg>}
    </button>
  );
}
/** Replaces a list's toolbar while rows are selected; stays under the page head. Set --bar-h: 48px on the table under it. */
export function BulkBar({ count, actions, onCancel }: { count: number; actions: { label: string; onClick: () => void; disabled?: boolean }[]; onCancel: () => void }) {
  if (!count) return null;
  return (
    <div className="sticky top-[var(--head-h,0px)] z-10 h-12 mb-4 flex items-center rounded bg-[#0f62fe] text-white text-[14px]" role="toolbar" aria-label="Bulk actions">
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
