'use client';
import { appLocale } from '@/lib/locale';
import { useState as useStateUi, useEffect as useEffectUi, useRef as useRefUi, useId, Children } from 'react';
import { FrameHead, Status, TabRow, type FrameHeadProps } from '@/components/ui/frame';
import { isWider } from '@/lib/frame-size';
import { isField, isTopDialog, keepTabIn, tabStops } from '@/lib/focus-rules';
// Small Carbon g10 building blocks for the Data Layer pages.
/** The page head with every prop of FrameHead (components/ui/frame.tsx), `tabs`, `tab` and `onTab` included. */
export function PageHead(p: FrameHeadProps) {
  return <FrameHead {...p} />;
}
export function Tag({ tone = 'gray', children }: { tone?: 'gray' | 'green' | 'red' | 'blue' | 'orange'; children: React.ReactNode }) {
  const t = ({ gray: 'draft', green: 'pass', red: 'fail', blue: 'action', orange: 'attn' } as const)[tone];
  return <Status tone={t}>{children}</Status>;
}
/**
 * Holds a table and gives it a sideways scroll only while it is wider than the box. A box that always scrolls keeps the
 * column names from staying in view, so by default there is none and they stick under the page head.
 * While it does scroll sideways the box is at most as tall as the page under the head, so names and scroll bar stay in reach.
 */
export function TableBox({ children, className = '', label = 'Table' }: { children: React.ReactNode; className?: string; label?: string }) {
  const box = useRefUi<HTMLDivElement>(null); const [wide, setWide] = useStateUi(false);
  useEffectUi(() => {
    const b = box.current; const t = b?.querySelector('table'); if (!b || !t) return;
    // the box's outer width: its own scroll bar must not change the answer
    const ro = new ResizeObserver(() => setWide(isWider(t.offsetWidth, b.offsetWidth)));
    ro.observe(b); ro.observe(t); return () => ro.disconnect();
  }, []);
  return <div ref={box} className={`${wide ? 'table-wide' : ''} ${className}`} {...(wide ? { tabIndex: 0, role: 'region', 'aria-label': label } : {})}>{children}</div>;
}
/**
 * The plain table (GroupedList is the one with sort, filters and paging).
 * - `head`: column names, or { label, width?, right? } to give a column a width ('160px', '20%') or right-align its name.
 *   Column names stay under the page head while the page scrolls; do not wrap the table in an overflow-x-auto box.
 * - `children`: <tr> rows with <Td> cells, 40px each. Mark the row whose panel is open with aria-current="true".
 * - `search`: the search box; shown by itself above 8 rows.  - `empty`: what to show when there are no rows.
 */
export function Table({ head, children, empty, search }: { head: (string | { label: string; width?: string; right?: boolean })[]; children: React.ReactNode; empty?: React.ReactNode; search?: boolean }) {
  // every list longer than a screen gets a search box (filters the rows shown); headers stay put while scrolling
  const n = Children.toArray(children).length;
  const [q, setQ] = useStateUi('');
  const body = useRefUi<HTMLTableSectionElement>(null);
  useEffectUi(() => {
    const rows = Array.from(body.current?.rows || []);
    const s = q.trim().toLowerCase();
    rows.forEach(r => { r.style.display = !s || (r.textContent || '').toLowerCase().includes(s) ? '' : 'none'; });
  }, [q, children]);
  return (
    <div className="bg-white">
      {(search ?? n > 8) && <div className="border-b border-[#e0e0e0]"><input type="search" aria-label="Search this list" placeholder="Search" value={q} onChange={e => setQ(e.target.value)} className="w-full h-10 px-4 text-[14px] bg-white outline-none focus:outline focus:outline-2 focus:outline-[#0f62fe]" /></div>}
      <TableBox>
        <table className="w-full text-[14px] tabular-nums">
          <thead><tr className="bg-[#e0e0e0]">{head.map(x => typeof x === 'string' ? { label: x } as { label: string; width?: string; right?: boolean } : x).map((h, i) =>
            <th key={`${i}:${h.label}`} style={h.width ? { width: h.width } : undefined} className={`${h.right ? 'text-right' : 'text-left'} font-semibold px-4 h-10 whitespace-nowrap bg-[#e0e0e0]`}>{h.label}</th>)}</tr></thead>
          <tbody ref={body}>{children}</tbody>
        </table>
      </TableBox>
      {empty ?? (n === 0 ? <div className="px-4 py-6 text-[14px] text-[#525252]">Nothing here yet</div> : null)}
    </div>
  );
}
export const Td = ({ children, mono, className = '' }: any) => <td className={`px-4 h-10 border-b border-[#e0e0e0] whitespace-nowrap ${mono ? 'font-mono text-[13px]' : ''} ${className}`}>{children}</td>;
export function Btn({ kind = 'primary', children, ...p }: any) {
  const c = { primary: 'bg-[#0f62fe] text-white hover:bg-[#0353e9]', secondary: 'bg-[#393939] text-white hover:bg-[#474747]', danger: 'bg-[#da1e28] text-white hover:bg-[#b81921]', tertiary: 'border border-[#0f62fe] text-[#0f62fe] hover:bg-[#0f62fe] hover:text-white', ghost: 'text-[#0f62fe] hover:bg-[#e8e8e8]' }[kind as string];
  return <button data-kind={kind} {...p} className={`h-10 pl-4 pr-8 text-[14px] disabled:opacity-40 flex items-center gap-2 ${c} ${p.className || ''}`}>{children}</button>;
}
export const fmtTime = (s?: string | null) => s ? new Date(s).toLocaleString(appLocale(), { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—';

/** "0 23 * * *" → "Daily 23:00" for the common shapes; anything else stays as cron. */
export function cronText(cron?: string | null): string {
  if (!cron) return 'Manual';
  const f = cron.trim().split(/\s+/);
  if (f.length !== 5 || !/^\d+$/.test(f[0]) || !/^\d+$/.test(f[1])) return cron;
  const t = `${f[1].padStart(2, '0')}:${f[0].padStart(2, '0')}`;
  const days = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  if (f[2] === '*' && f[3] === '*' && f[4] === '*') return `Every day at ${t}`;
  if (f[2] === '*' && f[3] === '*' && /^[0-6]$/.test(f[4])) return `Every ${days[+f[4]]} at ${t}`;
  if (/^\d+$/.test(f[2]) && f[3] === '*' && f[4] === '*') return `Monthly on day ${f[2]} at ${t}`;
  return cron;
}

/** Tabs inside a page's content. A page's own tabs go into its head instead: <PageHead tabs tab onTab>. */
export function Tabs({ tabs, value, onChange }: { tabs: string[]; value: string; onChange: (t: string) => void }) {
  return <div className="mb-6"><TabRow tabs={tabs} tab={value} onTab={onChange} /></div>;
}
export function Input({ label, id, value, onChange, mono, placeholder, type = 'text', className = '', disabled, autoComplete, autoFocus }: any) {
  return (
    <div className={className}>
      {label && <label htmlFor={id} className="block text-[12px] text-[#525252] mb-1.5">{label}</label>}
      {/* cmd+A / ctrl+A selects the whole box; tabbing in selects what is there, so typing replaces it */}
      <input id={id} type={type} disabled={disabled} className={`input w-full ${mono ? 'font-mono text-[13px]' : ''}`} value={value ?? ''} placeholder={placeholder} autoComplete={autoComplete} autoFocus={autoFocus} onChange={e => onChange(e.target.value)}
        onFocus={e => { const el = e.currentTarget; if (el.value) requestAnimationFrame(() => { if (document.activeElement === el && el.selectionStart === el.selectionEnd) el.select(); }); }}
        onKeyDown={e => { if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'a') { e.preventDefault(); e.stopPropagation(); e.currentTarget.select(); } }} />
    </div>
  );
}
export function TextArea({ label, id, value, onChange, rows = 6, mono = true }: any) {
  return (
    <div>
      {label && <label htmlFor={id} className="block text-[12px] text-[#525252] mb-1.5">{label}</label>}
      <textarea id={id} rows={rows} className={`w-full bg-[#f4f4f4] border-b border-[#8d8d8d] px-3 py-2 text-[13px] ${mono ? 'font-mono' : ''} focus:outline focus:outline-2 focus:outline-[#0f62fe] focus:-outline-offset-2`} value={value ?? ''} onChange={e => onChange(e.target.value)} />
    </div>
  );
}
export function Panel({ title, actions, children, className = '' }: { title?: React.ReactNode; actions?: React.ReactNode; children: React.ReactNode; className?: string }) {
  return (
    <div className={`bg-white ${className}`}>
      {(title || actions) && <div className="h-12 px-4 flex items-center justify-between border-b border-[#e0e0e0]"><div className="text-[16px]">{title}</div><div className="flex gap-2">{actions}</div></div>}
      <div className="p-4">{children}</div>
    </div>
  );
}
export function Notice({ kind = 'info', children }: { kind?: 'info' | 'error' | 'success' | 'warning'; children: React.ReactNode }) {
  const c = { info: ['#edf5ff', '#0043ce'], error: ['#fff1f1', '#da1e28'], success: ['#defbe6', '#24a148'], warning: ['#fcf4d6', '#f1c21b'] }[kind];
  return <div className="px-4 py-3 text-[14px] border-l-[3px]" style={{ background: c[0], borderColor: c[1] }}>{children}</div>;
}
export function DropZone({ onFile, label = 'Drop a file here or click to choose', accept }: { onFile: (f: File) => void; label?: string; accept?: string }) {
  const id = `dz-${Math.random().toString(36).slice(2)}`;
  return (
    <label htmlFor={id} className="block border border-dashed border-[#8d8d8d] bg-[#f4f4f4] px-4 py-6 text-center text-[14px] text-[#525252] cursor-pointer hover:bg-[#e8e8e8]"
      onDragOver={e => e.preventDefault()} onDrop={e => { e.preventDefault(); const f = e.dataTransfer.files?.[0]; if (f) onFile(f); }}>
      {label}
      <input id={id} type="file" accept={accept} className="sr-only" onChange={e => { const f = e.target.files?.[0]; if (f) onFile(f); }} />
    </label>
  );
}
export const fileToBase64 = (f: File) => new Promise<string>((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(',')[1] || ''); r.onerror = rej; r.readAsDataURL(f); });
export const pct = (a: number, b: number) => (b ? Math.round((a / b) * 1000) / 10 : 0);

// Add/edit forms open in a side panel by default; the header button switches to a centered modal (remembered per browser).
const FORM_MODE_KEY = 'xrules:form-mode';
function readMode(): 'drawer' | 'modal' {
  try { return localStorage.getItem(FORM_MODE_KEY) === 'modal' ? 'modal' : 'drawer'; } catch { return 'drawer'; }
}
/** Every dialog. It opens at its first field (else at Close), keeps Tab inside, and gives the focus back when it closes. */
export function Modal({ title, onClose, onSubmit, submitLabel = 'Save', submitDisabled, danger, error, wide, children }: {
  title: React.ReactNode; onClose: () => void; onSubmit?: () => void; submitLabel?: string; submitDisabled?: boolean;
  danger?: boolean; error?: string | null; wide?: boolean | 'xl'; children?: React.ReactNode;
}) {
  const [mode, setMode] = useStateUi<"drawer" | "modal">(readMode);
  const titleId = useId(); const box = useRefUi<HTMLElement>(null); const closeBtn = useRefUi<HTMLButtonElement>(null);
  // what had the focus before; read while drawing, since an autoFocus inside takes it before any effect runs
  const [before] = useStateUi(() => (typeof document === 'undefined' ? null : document.activeElement as HTMLElement | null));
  const closeRef = useRefUi(onClose); closeRef.current = onClose;
  useEffectUi(() => {
    const b = box.current; if (!b) return;
    if (!b.contains(document.activeElement)) (tabStops(b).find(x => isField(x.tagName, (x as HTMLInputElement).type)) || closeBtn.current)?.focus();
    // Escape closes the dialog wherever the focus is (not only inside it)
    const k = (e: KeyboardEvent) => {
      if (e.defaultPrevented || !isTopDialog(b)) return;
      if (e.key === 'Escape') { e.preventDefault(); closeRef.current(); } else if (e.key === 'Tab') keepTabIn(b, e);
    };
    document.addEventListener('keydown', k);
    return () => {
      document.removeEventListener('keydown', k);
      // only when the focus went away with the dialog: something that took it on purpose keeps it
      const on = document.activeElement; if ((!on || on === document.body) && before?.isConnected) before.focus();
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const flip = () => setMode(m => { const n = m === 'drawer' ? 'modal' : 'drawer'; try { localStorage.setItem(FORM_MODE_KEY, n); } catch {} return n; });
  // a form only when the panel submits itself; pages that bring their own form get a plain box (no nested forms)
  const Box: any = onSubmit ? 'form' : 'div';
  const drawer = mode === 'drawer';
  const width = wide === 'xl' ? 'max-w-[1200px]' : wide ? 'max-w-[720px]' : 'max-w-[480px]';
  return (
    <div className={`fixed inset-0 z-50 bg-[#161616]/50 flex ${drawer ? 'justify-end' : 'items-start justify-center pt-[10vh] px-4 overflow-y-auto'}`}
      onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}>
      <Box ref={box} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1}
        className={`w-full ${width} bg-white shadow-xl flex flex-col outline-none ${drawer ? 'h-full' : 'mb-10'}`}
        onSubmit={(e: any) => { e.preventDefault(); const by = e.nativeEvent?.submitter; if (by && !by.dataset?.modalSubmit) return; if (!submitDisabled) onSubmit?.(); }}
        >
        <div className="pl-6 pr-1 pt-3 pb-2 flex items-center gap-1 shrink-0">
          <span id={titleId} className="flex-1 text-[20px] text-[#161616] pt-2 truncate">{title}</span>
          <button type="button" onClick={flip} title={drawer ? 'Open as dialog' : 'Open as side panel'} aria-label={drawer ? 'Open as dialog' : 'Open as side panel'}
            className="h-10 w-10 flex items-center justify-center text-[#525252] hover:bg-[#e8e8e8]">
            {drawer
              ? <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor"><rect x="2.5" y="3.5" width="11" height="9" /></svg>
              : <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor"><rect x="1.5" y="2.5" width="13" height="11" /><path d="M9.5 2.5v11" /></svg>}
          </button>
          <button ref={closeBtn} type="button" aria-label="Close" onClick={onClose} className="h-10 w-10 flex items-center justify-center text-[20px] text-[#525252] hover:bg-[#e8e8e8]">×</button>
        </div>
        <div className={`px-6 space-y-4 text-[14px] text-[#161616] ${drawer ? 'flex-1 overflow-y-auto pb-6' : ''}`}>
          {children}
          {error && <div className="border-l-4 border-[#da1e28] bg-[#fff1f1] px-4 py-3">{error}</div>}
        </div>
        {onSubmit ? <div className={`grid grid-cols-2 shrink-0 ${drawer ? '' : 'mt-6'}`}>
          <button type="button" className="h-12 px-4 text-left text-[14px] bg-[#393939] text-white hover:bg-[#474747]" onClick={onClose}>Cancel</button>
          <button type="submit" data-modal-submit="1" disabled={submitDisabled} className={`h-12 px-4 text-left text-[14px] text-white disabled:bg-[#c6c6c6] ${danger ? 'bg-[#da1e28] hover:bg-[#b81921]' : 'bg-[#0f62fe] hover:bg-[#0353e9]'}`}>{submitLabel}</button>
        </div> : !drawer && <div className="h-6" />}
      </Box>
    </div>
  );
}
