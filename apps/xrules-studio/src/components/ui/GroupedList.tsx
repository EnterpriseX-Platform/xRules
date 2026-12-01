'use client';
// One list frame for every list page (flows, rules, APIs, scorecards, products, tests): search, tag and collection
// filters, Group by (Product, Project, Tag, Status, Owner, Last changed, none) with collapsible counted groups,
// Collections (hand-picked, display only, private or shared) and saved Views (filters + group-by + sort, pinnable).
// Grouping never changes ownership or rights. Default: grouped by Product, Shared last.
import { useEffect, useMemo, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { api } from '@/lib/api';
import { Dropdown } from '@/components/pipeline/Dropdown';
import { Modal } from '@/components/pipeline/ui';
import { BulkBar, SelectBox, useSelection, OverflowMenu } from './frame';
import { toastChanged } from '@/lib/listRemove';

export interface GLColumn<T> { header: string; cell: (row: T) => React.ReactNode; align?: 'left' | 'right'; width?: string }
export interface GLRow { id: string; name: string; product?: string | null; project?: string | null; tags?: string[]; status?: string | null; owner?: string | null; updatedAt?: string | Date | null }
type GroupBy = 'product' | 'project' | 'tag' | 'status' | 'owner' | 'week' | 'month' | 'none';
const GROUPS: { value: GroupBy; label: string }[] = [
  { value: 'product', label: 'Product' }, { value: 'project', label: 'Project' }, { value: 'tag', label: 'Tag' }, { value: 'status', label: 'Status' },
  { value: 'owner', label: 'Owner' }, { value: 'week', label: 'Last changed (week)' }, { value: 'month', label: 'Last changed (month)' }, { value: 'none', label: 'No grouping' },
];
const SHARED = 'Shared';
const weekOf = (d: Date) => { const x = new Date(d); x.setHours(0, 0, 0, 0); x.setDate(x.getDate() - ((x.getDay() + 6) % 7)); return `Week of ${x.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}`; };

export function GroupedList<T extends GLRow>({ listKey, tagKind, rows, columns, hrefFor, onRowClick, isLoading, emptyText = 'Nothing here yet', emptyCta, groupDefault = 'product', primary, rowActions, bulkActions = [] }: {
  listKey: 'rules' | 'flows' | 'apis' | 'scorecards' | 'products' | 'tests' | 'approvals' | 'releases';
  tagKind?: 'rule' | 'flow' | 'api' | 'product';
  rows: T[]; columns: GLColumn<T>[]; hrefFor?: (row: T) => string | undefined; onRowClick?: (row: T) => void; isLoading?: boolean; emptyText?: string; emptyCta?: React.ReactNode; groupDefault?: GroupBy;
  /** the page's one create button, at the far right of the toolbar */ primary?: React.ReactNode;
  /** the row's own actions, in its trailing … menu */ rowActions?: (row: T) => { label: string; onClick?: () => void; href?: string; danger?: boolean; hidden?: boolean }[];
  /** actions on the selected rows (batch-action bar) */ bulkActions?: { label: string; onClick: (rows: T[]) => void }[];
}) {
  const router = useRouter();
  const sp = useSearchParams();
  const qc = useQueryClient();
  const memo = `xrules:list:${listKey}`;
  const saved = (() => { try { return JSON.parse(localStorage.getItem(memo) || '{}'); } catch { return {}; } })();
  const [q, setQ] = useState('');
  const [groupBy, setGroupBy] = useState<GroupBy>(saved.groupBy || groupDefault);
  const [tag, setTag] = useState<string>(saved.tag || '');
  const [coll, setColl] = useState<string>(saved.coll || '');
  const [status, setStatus] = useState<string>('');
  const [sort, setSort] = useState<'name' | 'changed'>(saved.sort || 'name');
  const [closed, setClosed] = useState<Record<string, boolean>>({});
  useEffect(() => { try { localStorage.setItem(memo, JSON.stringify({ groupBy, tag, coll, sort })); } catch {} }, [groupBy, tag, coll, sort]);

  const { data: views = [] } = useQuery({ queryKey: ['list-views', listKey], queryFn: () => api.get<any[]>(`/platform/list-views?list=${listKey}`), retry: false });
  const collections = (views as any[]).filter(v => v.kind === 'collection');
  const savedViews = (views as any[]).filter(v => v.kind === 'view');
  // ?view=<id> opens a saved view (from the side nav)
  const viewId = sp?.get('view') || '';
  useEffect(() => {
    const v = savedViews.find(x => x.id === viewId); if (!v) return;
    const c = v.config || {}; setGroupBy(c.groupBy || groupDefault); setTag(c.tag || ''); setColl(c.coll || ''); setSort(c.sort || 'name'); setQ(c.q || '');
  }, [viewId, savedViews.length]);

  const pick = useSelection<string>();
  const inv = () => qc.invalidateQueries({ queryKey: ['list-views', listKey] });
  const [dialog, setDialog] = useState<null | 'collection' | 'view' | 'tag'>(null);
  const [name, setName] = useState(''); const [shared, setShared] = useState(false); const [pinned, setPinned] = useState(true); const [target, setTarget] = useState('');
  const create = useMutation({ meta: { silent: true }, mutationFn: (body: any) => api.post<any>('/platform/list-views', body), onSuccess: () => { inv(); qc.invalidateQueries({ queryKey: ['pinned-views'] }); } });
  const addTo = useMutation({ meta: { silent: true }, mutationFn: ({ id, add }: { id: string; add: string[] }) => api.post<any>(`/platform/list-views/${id}`, { add }), onSuccess: inv });
  const tagRows = useMutation({ meta: { silent: true }, mutationFn: async (t: string) => { for (const r of rows.filter(x => pick.has(x.id))) await api.put(`/platform/tags/${tagKind}/${r.id}`, { tags: Array.from(new Set([...(r.tags || []), t])) }); }, onSuccess: () => qc.invalidateQueries() });

  const tags = useMemo(() => Array.from(new Set(rows.flatMap(r => r.tags || []))).sort(), [rows]);
  const shown = useMemo(() => {
    const c = collections.find(x => x.id === coll);
    const s = q.trim().toLowerCase();
    return rows
      .filter(r => !s || `${r.name} ${(r.tags || []).join(' ')} ${r.product || ''}`.toLowerCase().includes(s))
      .filter(r => !tag || (r.tags || []).includes(tag))
      .filter(r => !status || String(r.status || '').toLowerCase() === status)
      .filter(r => !c || c.items.includes(r.id))
      .sort((a, b) => sort === 'changed' ? +new Date(b.updatedAt || 0) - +new Date(a.updatedAt || 0) : a.name.localeCompare(b.name));
  }, [rows, q, tag, coll, sort, collections, status]);
  const statuses = useMemo(() => Array.from(new Set(rows.map(r => String(r.status || '').toLowerCase()).filter(Boolean))).sort(), [rows]);
  const clearAll = () => { setQ(''); setTag(''); setColl(''); setStatus(''); };
  const active = [...(status ? [{ k: 'Status', v: status, x: () => setStatus('') }] : []), ...(tag ? [{ k: 'Tag', v: tag, x: () => setTag('') }] : []), ...(coll ? [{ k: 'Collection', v: collections.find(c => c.id === coll)?.name || '', x: () => setColl('') }] : [])];

  const groups = useMemo(() => {
    if (groupBy === 'none') return [{ key: '', items: shown }];
    const m = new Map<string, T[]>();
    const put = (k: string, r: T) => m.set(k, [...(m.get(k) || []), r]);
    for (const r of shown) {
      if (groupBy === 'tag') { (r.tags?.length ? r.tags : ['No tag']).forEach(t => put(t, r)); continue; }
      const k = groupBy === 'product' ? (r.product || SHARED) : groupBy === 'project' ? (r.project || 'This project') : groupBy === 'status' ? (r.status ? String(r.status)[0].toUpperCase() + String(r.status).slice(1).toLowerCase() : 'No status')
        : groupBy === 'owner' ? (r.owner || 'Unknown') : r.updatedAt ? (groupBy === 'week' ? weekOf(new Date(r.updatedAt)) : new Date(r.updatedAt).toLocaleDateString('en-GB', { month: 'long', year: 'numeric' })) : 'Never';
      put(k, r);
    }
    const keys = Array.from(m.keys());
    keys.sort((a, b) => (a === SHARED ? 1 : 0) - (b === SHARED ? 1 : 0) || (groupBy === 'week' || groupBy === 'month' ? +new Date(m.get(b)![0].updatedAt || 0) - +new Date(m.get(a)![0].updatedAt || 0) : a.localeCompare(b)));
    // one group only: no group header (nothing to tell apart)
    if (keys.length === 1 && groupBy !== 'tag') return [{ key: '', items: shown }];
    return keys.map(k => ({ key: k, items: m.get(k)! }));
  }, [shown, groupBy]);

  const cols = columns.length + 1 + (rowActions ? 1 : 0);
  // one Carbon data-table toolbar row: search left; filter button and one View menu right (only when the list is long)
  const [menu, setMenu] = useState<null | 'view' | 'filter'>(null);
  const rich = rows.length > 10 || savedViews.length > 0 || collections.length > 0 || !!tag || !!coll || !!status;
  const btn = (on: boolean) => `h-10 px-3 flex items-center gap-2 text-[14px] ${on ? 'bg-[#e0e0e0]' : 'bg-white hover:bg-[#e8e8e8]'}`;
  const toolbar = (
    <div className="relative flex items-stretch border-b border-[#e0e0e0]">
      <input type="search" value={q} onChange={e => setQ(e.target.value)} placeholder="Search" aria-label="Search this list" className="flex-1 min-w-0 h-10 px-4 bg-white text-[14px] outline-none focus:outline focus:outline-2 focus:outline-[#0f62fe] focus:-outline-offset-2" />
      {rich && <>
        {(tags.length > 0 || collections.length > 0 || statuses.length > 1) && <button type="button" aria-label="Filter" title="Filter" aria-expanded={menu === 'filter'} className={btn(menu === 'filter' || !!tag || !!coll)} onClick={() => setMenu(m => m === 'filter' ? null : 'filter')}>
          <svg viewBox="0 0 32 32" width="16" height="16" fill="currentColor" aria-hidden><path d="M18 28h-4a2 2 0 01-2-2v-7.59L4.59 11A2 2 0 014 9.59V6a2 2 0 012-2h20a2 2 0 012 2v3.59a2 2 0 01-.59 1.41L20 18.41V26a2 2 0 01-2 2zM6 6v3.59l8 8V26h4v-8.41l8-8V6z"/></svg>{active.length ? <span className="text-[12px]">{active.length}</span> : null}</button>}
        <button type="button" aria-expanded={menu === 'view'} className={btn(menu === 'view')} onClick={() => setMenu(m => m === 'view' ? null : 'view')}>View</button>
      </>}
      {primary && <div className="flex items-stretch [&>*]:!h-10">{primary}</div>}
      {menu && <div className={`${menu === 'filter' ? 'fixed right-0 top-12 bottom-0 w-[320px] z-40 border-l border-[#e0e0e0] overflow-y-auto' : 'absolute right-0 top-10 z-30 w-[300px]'} bg-white shadow-[0_2px_6px_rgba(0,0,0,0.3)] p-4 space-y-4`}>
        {menu === 'filter' ? <>
          <div className="flex items-center"><h3 className="m-0 flex-1 text-[16px]">Filter</h3><button type="button" className="h-8 px-3 text-[14px] text-[#0f62fe] hover:bg-[#e8e8e8]" onClick={() => setMenu(null)}>Close</button></div>
          {statuses.length > 1 && <div><div className="text-[12px] text-[#525252] mb-1.5">Status</div><Dropdown value={status} onChange={setStatus} options={[{ value: '', label: 'Any status' }, ...statuses.map(x => ({ value: x, label: x[0].toUpperCase() + x.slice(1) }))]} /></div>}
          {tags.length > 0 && <div><div className="text-[12px] text-[#525252] mb-1.5">Tag</div><Dropdown value={tag} onChange={setTag} options={[{ value: '', label: 'All tags' }, ...tags.map(t => ({ value: t, label: t }))]} /></div>}
          {collections.length > 0 && <div><div className="text-[12px] text-[#525252] mb-1.5">Collection</div><Dropdown value={coll} onChange={setColl} options={[{ value: '', label: 'All items' }, ...collections.map(c => ({ value: c.id, label: `${c.name}${c.shared ? ' (team)' : ''}`, hint: `${c.items.length}` }))]} /></div>}
        </> : <>
          <div><div className="text-[12px] text-[#525252] mb-1.5">Group by</div><Dropdown value={groupBy} onChange={v => setGroupBy(v as GroupBy)} options={GROUPS.map(g => ({ value: g.value, label: g.label }))} /></div>
          <div><div className="text-[12px] text-[#525252] mb-1.5">Sort</div><Dropdown value={sort} onChange={v => setSort(v as any)} options={[{ value: 'name', label: 'Name' }, { value: 'changed', label: 'Last changed' }]} /></div>
          {savedViews.length > 0 && <div><div className="text-[12px] text-[#525252] mb-1.5">Saved view</div><Dropdown value={viewId} onChange={v => { setMenu(null); router.replace(v ? `?view=${v}` : '?', { scroll: false }); }} options={[{ value: '', label: 'None' }, ...savedViews.map(v => ({ value: v.id, label: `${v.name}${v.shared ? ' (team)' : ''}` }))]} /></div>}
          <div className="flex gap-2 pt-1">
            <button type="button" className="h-8 px-3 text-[14px] text-[#0f62fe] hover:bg-[#e8e8e8]" onClick={() => { setMenu(null); setName(''); setShared(false); setPinned(true); setDialog('view'); }}>Save view</button>
            <button type="button" className="h-8 px-3 text-[14px] text-[#0f62fe] hover:bg-[#e8e8e8]" onClick={() => { setMenu(null); setName(''); setShared(false); setTarget(''); setDialog('collection'); }}>New collection</button>
          </div>
        </>}
      </div>}
    </div>
  );

  return (
    <div className="bg-white border border-[#e0e0e0]">
      {pick.size ? null : toolbar}
      {!pick.size && active.length > 0 && <div className="flex flex-wrap items-center gap-2 px-4 py-2 border-b border-[#e0e0e0] text-[13px]">
        {active.map(a => <span key={a.k} className="inline-flex items-center gap-1 h-6 pl-2 pr-1 bg-[#e0e0e0] text-[#161616]">{a.k}: {a.v}<button type="button" aria-label={`Remove ${a.k} filter`} className="h-5 w-5 hover:bg-[#c6c6c6]" onClick={a.x}>×</button></span>)}
        <button type="button" className="h-6 px-2 text-[#0f62fe] hover:bg-[#e8e8e8]" onClick={clearAll}>Clear all</button>
        <span className="ml-auto text-[#525252] tabular-nums">{shown.length} of {rows.length}</span>
      </div>}
      <BulkBar count={pick.size} actions={[
        ...bulkActions.map(b => ({ label: b.label, onClick: () => { b.onClick(rows.filter(r => pick.has(r.id))); pick.clear(); } })),
        ...(collections.length ? [{ label: 'Add to collection', onClick: () => { setTarget(collections[0].id); setDialog('collection'); } }] : []),
        ...(tagKind ? [{ label: 'Add tag', onClick: () => { setName(''); setDialog('tag'); } }] : []),
      ]} onCancel={pick.clear} />
      <div>
        <table className="w-full text-[14px] table-fixed">
          <thead className="bg-[#e0e0e0]"><tr className="text-left">
            <th className="w-10 px-4" />
            {columns.map((c, i) => <th key={i} className={`h-12 px-4 font-semibold text-[#161616] bg-[#e0e0e0] ${c.align === 'right' ? 'text-right' : ''}`} style={c.width ? { width: c.width } : undefined}>{c.header}</th>)}
            {rowActions && <th className="w-12 bg-[#e0e0e0]" />}
          </tr></thead>
          <tbody>
            {isLoading && [0, 1, 2].map(i => <tr key={i}><td colSpan={cols} className="h-12 border-t border-[#e0e0e0]"><div className="h-3 w-1/3 bg-[#e0e0e0] ml-4" /></td></tr>)}
            {!isLoading && !shown.length && <tr><td colSpan={cols} className="py-10 text-center"><div className="text-[16px] text-[#161616] mb-4">{rows.length ? 'No items match these filters' : emptyText}</div>{rows.length ? <button type="button" className="h-8 px-3 text-[14px] text-[#0f62fe] hover:bg-[#e8e8e8]" onClick={clearAll}>Clear filters</button> : emptyCta && <div className="flex justify-center">{emptyCta}</div>}</td></tr>}
            {!isLoading && groups.map(g => (
              <GroupRows key={g.key || '_'} g={g} groupBy={groupBy} cols={cols} closed={!!closed[g.key]} toggle={() => setClosed(c => ({ ...c, [g.key]: !c[g.key] }))}>
                {g.items.map(r => { const href = hrefFor?.(r); return (
                  <tr key={`${g.key}:${r.id}`} className={`border-t border-[#e0e0e0] hover:bg-[#e8e8e8] ${href || onRowClick ? 'cursor-pointer' : ''}`} onClick={() => onRowClick ? onRowClick(r) : href && router.push(href)}>
                    <td className="px-4 w-10" onClick={e => e.stopPropagation()}><SelectBox checked={pick.has(r.id)} onChange={() => pick.toggle(r.id)} label={`Select ${r.name}`} /></td>
                    {columns.map((c, i) => <td key={i} className={`h-12 px-4 truncate ${c.align === 'right' ? 'text-right' : ''}`}>{c.cell(r)}</td>)}
                    {rowActions && <td className="w-12 px-1" onClick={e => e.stopPropagation()}><OverflowMenu items={rowActions(r)} /></td>}
                  </tr>); })}
              </GroupRows>
            ))}
          </tbody>
        </table>
      </div>
      {dialog === 'view' && <Modal title="Save view" onClose={() => setDialog(null)} submitLabel="Save view" submitDisabled={!name.trim() || create.isPending}
        onSubmit={() => create.mutate({ kind: 'view', list: listKey, name, shared, pinned, config: { groupBy, tag, coll, sort, q } }, { onSuccess: (v: any) => { setDialog(null); toastChanged(`Saved view ${v.name}${pinned ? ' · pinned in the side menu' : ''}`); router.replace(`?view=${v.id}`, { scroll: false }); } })}>
        <Field label="Name" value={name} onChange={setName} />
        <Toggle label="Share with the team" on={shared} set={setShared} /><Toggle label="Pin in the side menu" on={pinned} set={setPinned} />
      </Modal>}
      {dialog === 'collection' && <Modal title={pick.size ? `Add ${pick.size} to a collection` : 'New collection'} onClose={() => setDialog(null)} submitLabel={pick.size && target ? 'Add' : 'Create'} submitDisabled={(!target && !name.trim()) || create.isPending || addTo.isPending}
        onSubmit={() => {
          const items = Array.from(pick.sel);
          const done = (n: string) => { setDialog(null); pick.clear(); toastChanged(items.length ? `Added ${items.length} to ${n}` : `Made collection ${n}`); };
          if (target) addTo.mutate({ id: target, add: items }, { onSuccess: () => done(collections.find(c => c.id === target)?.name || '') });
          else create.mutate({ kind: 'collection', list: listKey, name, shared, items }, { onSuccess: () => done(name) });
        }}>
        {pick.size > 0 && collections.length > 0 && <div className="mb-3"><div className="text-[12px] text-[#525252] mb-1.5">Collection</div><Dropdown value={target} onChange={setTarget} options={[...collections.map(c => ({ value: c.id, label: c.name })), { value: '', label: 'A new collection' }]} /></div>}
        {!target && <><Field label="Name" value={name} onChange={setName} /><Toggle label="Share with the team" on={shared} set={setShared} /></>}
      </Modal>}
      {dialog === 'tag' && <Modal title={`Tag ${pick.size} item${pick.size === 1 ? '' : 's'}`} onClose={() => setDialog(null)} submitLabel="Add tag" submitDisabled={!name.trim() || tagRows.isPending}
        onSubmit={() => tagRows.mutate(name.trim(), { onSuccess: () => { setDialog(null); toastChanged(`Tagged ${pick.size} with ${name.trim()}`); pick.clear(); } })}>
        <Field label="Tag" value={name} onChange={setName} />
        {tags.length > 0 && <div className="flex flex-wrap gap-2 mt-3">{tags.slice(0, 12).map(t => <button key={t} type="button" className="h-8 px-3 border border-[#8d8d8d] text-[13px] hover:bg-[#e8e8e8]" onClick={() => setName(t)}>{t}</button>)}</div>}
      </Modal>}
    </div>
  );
}

function GroupRows({ g, groupBy, cols, closed, toggle, children }: { g: { key: string; items: any[] }; groupBy: GroupBy; cols: number; closed: boolean; toggle: () => void; children: React.ReactNode }) {
  if (groupBy === 'none' || !g.key) return <>{children}</>;
  return (
    <>
      <tr className="border-t border-[#e0e0e0] bg-[#f4f4f4]">
        <td colSpan={cols} className="h-10 px-4">
          <button type="button" aria-expanded={!closed} onClick={toggle} className="flex items-center gap-2 text-[14px] font-semibold text-[#161616]">
            {closed ? <ChevronRight className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}{g.key}<span className="font-normal text-[#525252] tabular-nums">· {g.items.length}</span>
          </button>
        </td>
      </tr>
      {!closed && children}
    </>
  );
}
const Field = ({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) => (
  <label className="block"><span className="block text-[12px] text-[#525252] mb-1.5">{label}</span><input value={value} onChange={e => onChange(e.target.value)} className="w-full h-10 px-4 bg-[#f4f4f4] border-b border-[#8d8d8d] text-[14px] outline-none focus:outline focus:outline-2 focus:outline-[#0f62fe]" /></label>
);
const Toggle = ({ label, on, set }: { label: string; on: boolean; set: (v: boolean) => void }) => (
  <button type="button" role="switch" aria-checked={on} onClick={() => set(!on)} className="mt-3 h-8 flex items-center gap-2 text-[14px] text-[#161616]">
    <span aria-hidden className={`w-8 h-4 rounded-full relative ${on ? 'bg-[#0f62fe]' : 'bg-[#8d8d8d]'}`}><span className={`absolute top-0.5 h-3 w-3 rounded-full bg-white ${on ? 'left-[18px]' : 'left-0.5'}`} /></span>{label}
  </button>
);
