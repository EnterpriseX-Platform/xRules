'use client';
// One way to remove a row from a list, used by every list in the studio:
//  - with Undo the row stays where it is, greyed and marked Removed (the cached list is patched locally, no refetch),
//    so no row ever moves under the pointer; without Undo it leaves at once after the confirm dialog;
//  - while the call is in flight the row's buttons are disabled and a second click is ignored;
//  - with a restore (soft-deleted rows) a toast offers Undo; without one, the app's own dialog asks first, naming the item.
import { useRef, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { create } from 'zustand';
import { useQueryClient, type QueryKey } from '@tanstack/react-query';
import { X } from 'lucide-react';
import { Modal } from '@/components/pipeline/ui';

type Toast = { id: number; message: string; error?: boolean; undo?: () => Promise<unknown>; link?: { href: string; label: string } };
const useToasts = create<{ list: Toast[]; push: (t: Omit<Toast, 'id'>) => void; drop: (id: number) => void }>(set => ({
  list: [],
  push: t => {
    const id = Date.now() + Math.random();
    set(s => ({ list: [...s.list.slice(-2), { ...t, id }] }));
    setTimeout(() => set(s => ({ list: s.list.filter(x => x.id !== id) })), 10_000);
  },
  drop: id => set(s => ({ list: s.list.filter(x => x.id !== id) })),
}));

/** The same "Removed … · Undo" toast for a removal that is not a list row (a step of a topic). */
export function toastRemoved(message: string, undo?: () => Promise<unknown>, link?: { href: string; label: string }) { useToasts.getState().push({ message, undo, link }); }
/** A toast that says what changed, with a link to it (and Undo when the change can be undone). */
export function toastChanged(message: string, link?: { href: string; label: string }, undo?: () => Promise<unknown>) { useToasts.getState().push({ message, undo, link }); }

/** An Undo made for a table that is not on the screen any more is not offered. */
export function forgetUndo() { useToasts.setState(s => ({ list: s.list.filter(t => !t.undo) })); }

/** Rendered once (Providers): "Removed reason code M021 · Undo". */
export function RemoveToasts() {
  const { list, drop, push } = useToasts();
  const [undoing, setUndoing] = useState<number | null>(null);
  if (!list.length) return null;
  return (
    <div className="fixed left-4 bottom-4 z-[1100] w-[380px] space-y-2" role="status" aria-live="polite">
      {list.map(t => (
        <div key={t.id} className={`flex items-center gap-3 px-4 py-3 text-[14px] shadow-[0_2px_6px_rgba(0,0,0,.2)] ${t.error ? 'bg-[#fff1f1] border border-[#ffb3b8] rounded text-[#161616]' : 'bg-[#262626] text-[#f4f4f4]'}`}>
          <span className="flex-1">{t.message}</span>
          {t.link && <Link href={t.link.href} className="h-8 px-2 leading-8 text-[#78a9ff] hover:underline whitespace-nowrap">{t.link.label}</Link>}
          {t.undo && (
            <button type="button" disabled={undoing === t.id} className="h-8 px-2 text-[#78a9ff] hover:underline disabled:text-[#8d8d8d]"
              onClick={async () => { setUndoing(t.id); try { await t.undo!(); drop(t.id); } catch (e: any) { drop(t.id); push({ error: true, message: `Couldn't undo — ${e?.message || 'the server did not answer'}` }); } finally { setUndoing(null); } }}>
              {undoing === t.id ? 'Restoring' : 'Undo'}
            </button>
          )}
          <button type="button" aria-label="Dismiss" onClick={() => drop(t.id)} className="h-5 w-5 flex items-center justify-center"><X className="h-4 w-4" /></button>
        </div>
      ))}
    </div>
  );
}

export function useListRemove<T extends { id: string }>({ queryKey, also = [], noun, name, remove, restore, effect }: {
  queryKey: QueryKey; also?: QueryKey[]; noun: string; name: (row: T) => string;
  remove: (row: T) => Promise<unknown>; restore?: (row: T) => Promise<unknown>;
  /** what the removal does, above "This cannot be undone." in the confirm dialog */
  effect?: (row: T) => ReactNode;
}) {
  const qc = useQueryClient();
  const push = useToasts(s => s.push);
  const [busy, setBusy] = useState<Set<string>>(() => new Set());
  const inFlight = useRef(0);
  const [ask, setAsk] = useState<T | null>(null);
  const refresh = () => { if (inFlight.current === 0) [queryKey, ...also].forEach(k => qc.invalidateQueries({ queryKey: k })); };
  const run = async (row: T) => {
    inFlight.current++; setBusy(s => new Set(s).add(row.id));
    await qc.cancelQueries({ queryKey });
    const before = qc.getQueryData(queryKey);
    qc.setQueryData(queryKey, (old: any) => (Array.isArray(old) ? (restore ? old.map((r: any) => (r.id === row.id ? { ...r, _removed: true } : r)) : old.filter((r: any) => r.id !== row.id)) : old));
    try {
      await remove(row);
      push({ message: `Removed ${noun} ${name(row)}`, undo: restore ? () => undo(row) : undefined });
    } catch (e: any) {
      if (before !== undefined && inFlight.current === 1) qc.setQueryData(queryKey, before);
      push({ error: true, message: `Couldn't remove ${noun} ${name(row)} — ${e?.message || 'the server did not answer'}` });
    } finally {
      inFlight.current--; setBusy(s => { const n = new Set(s); n.delete(row.id); return n; }); if (!restore) refresh();
    }
  };
  const undo = async (row: T) => { await restore!(row); [queryKey, ...also].forEach(k => qc.invalidateQueries({ queryKey: k })); };
  const request = (row: T) => { if (busy.has(row.id) || (row as any)._removed) return; if (restore) run(row); else setAsk(row); };
  const confirm = ask ? (
    <Modal title={`Delete ${noun} ${name(ask)}?`} danger submitLabel="Delete" onClose={() => setAsk(null)} onSubmit={() => { const r = ask; setAsk(null); run(r); }}>
      {effect && <div className="text-[14px] text-[#161616]">{effect(ask)}</div>}
      <p className="text-[14px] text-[#525252]">This cannot be undone.</p>
    </Modal>
  ) : null;
  /** The row's buttons are off while its removal runs or after it is removed. */
  const isBusy = (row: T) => busy.has(row.id) || !!(row as any)._removed;
  const isRemoved = (row: T) => !!(row as any)._removed;
  return { request, isBusy, isRemoved, undo, confirm };
}

/** The action cell of a row removed with Undo: it keeps its place until the list is next loaded. */
export function RemovedCell({ onUndo }: { onUndo: () => Promise<unknown> }) {
  const [state, setState] = useState<'idle' | 'busy' | 'failed'>('idle');
  return (
    <span className="inline-flex items-center gap-1 no-underline" onClick={e => e.stopPropagation()}>
      <span className="px-3 text-[#6f6f6f]">{state === 'failed' ? "Couldn't undo" : 'Removed'}</span>
      <button type="button" disabled={state === 'busy'} className="h-8 px-3 text-[#0f62fe] hover:bg-[#e8e8e8] disabled:text-[#8d8d8d]"
        onClick={async () => { setState('busy'); try { await onUndo(); setState('idle'); } catch { setState('failed'); } }}>{state === 'busy' ? 'Restoring' : 'Undo'}</button>
    </span>
  );
}

/** Remove many rows at once: they stay greyed and marked Removed in place, one toast offers Undo for all of them. */
export function useBulkRemove<T extends { id: string }>({ queryKey, also = [], noun, remove, restore }: {
  queryKey: QueryKey; also?: QueryKey[]; noun: string; remove: (rows: T[]) => Promise<unknown>; restore: (rows: T[]) => Promise<unknown>;
}) {
  const qc = useQueryClient();
  const push = useToasts(s => s.push);
  const [busy, setBusy] = useState(false);
  const mark = (ids: Set<string>, on: boolean) => qc.setQueryData(queryKey, (old: any) => (Array.isArray(old) ? old.map((r: any) => (ids.has(r.id) ? { ...r, _removed: on } : r)) : old));
  const removeMany = async (rows: T[]) => {
    const live = rows.filter(r => !(r as any)._removed); if (busy || !live.length) return;
    const ids = new Set(live.map(r => r.id)); const what = `${live.length} ${noun}${live.length === 1 ? '' : 's'}`;
    setBusy(true); await qc.cancelQueries({ queryKey }); mark(ids, true);
    try {
      await remove(live);
      push({ message: `Removed ${what}`, undo: async () => { await restore(live); [queryKey, ...also].forEach(k => qc.invalidateQueries({ queryKey: k })); } });
    } catch (e: any) { mark(ids, false); push({ error: true, message: `Couldn't remove ${what} — ${e?.message || 'the server did not answer'}` }); }
    finally { setBusy(false); }
  };
  const undoOne = async (row: T) => { await restore([row]); mark(new Set([row.id]), false); also.forEach(k => qc.invalidateQueries({ queryKey: k })); };
  return { removeMany, undoOne, busy, isRemoved: (row: T) => !!(row as any)._removed };
}

/** Remove an item from a list kept in the page (lines of a decision, lines of a calculation): the item leaves the saved
 *  list at once, but a greyed "Removed · Undo" row keeps its place, so nothing moves under the pointer and a click that
 *  landed on the bin by mistake is one click to take back. The rows go when the page is left. */
export function useLocalRemove<T>(keyOf: (item: T) => string) {
  const [gone, setGone] = useState<{ key: string; item: T; prev: string | null; text: string }[]>([]);
  /** The list without item i; remembers where it was. */
  const remove = (list: T[], i: number, text = '') => {
    const item = list[i]; if (item === undefined) return list;
    const key = keyOf(item); const prev = i > 0 ? keyOf(list[i - 1]) : null;
    setGone(g => [...g.filter(x => x.key !== key), { key, item, prev, text }]);
    return list.filter((_, k) => k !== i);
  };
  /** The list with the removed item back where it was. */
  const restore = (list: T[], key: string) => {
    const g = gone.find(x => x.key === key); if (!g) return list;
    setGone(all => all.filter(x => x.key !== key));
    const p = g.prev === null ? -1 : list.findIndex(x => keyOf(x) === g.prev);
    const at = g.prev === null ? 0 : p < 0 ? list.length : p + 1;
    return [...list.slice(0, at), g.item, ...list.slice(at)];
  };
  /** Removed rows to draw right after the item with this key (null: before the first item). */
  const after = (key: string | null) => {
    const out: typeof gone = []; let k: string | null = key;
    // a run of removed rows in a row: each one remembers the one before it
    for (;;) { const nx = gone.find(x => x.prev === k && !out.includes(x)); if (!nx) break; out.push(nx); k = nx.key; }
    return out;
  };
  /** Removed rows whose neighbour is no longer in the list are drawn at the end. */
  const orphans = (list: T[]) => { const keys = new Set(list.map(keyOf)); const shown = new Set<string>(); [null, ...Array.from(keys)].forEach(k => after(k).forEach(x => shown.add(x.key))); return gone.filter(x => !shown.has(x.key) && !keys.has(x.key)); };
  return { remove, restore, after, orphans, count: gone.length };
}

/** The greyed row left where a removed item was. */
export function RemovedRow({ text, onUndo, className = '' }: { text: string; onUndo: () => void; className?: string }) {
  return (
    <div className={`flex items-center gap-3 px-4 min-h-[48px] border-b border-[#e0e0e0] bg-[#f4f4f4] text-[14px] text-[#8d8d8d] ${className}`}>
      <span className="w-6 shrink-0" />
      <span className="flex-1 min-w-0 truncate line-through">{text}</span>
      <span className="text-[#6f6f6f]">Removed</span>
      <button type="button" className="h-8 px-3 text-[#0f62fe] hover:bg-[#e8e8e8]" onClick={onUndo}>Undo</button>
    </div>
  );
}
