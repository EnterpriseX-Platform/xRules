'use client';
import { appLocale } from '@/lib/locale';
// The one Carbon data table for every list in the studio (docs/ui-foundation.md › Lists).
//  - toolbar over the table: search on the left; the page's create button, Filter and ⋮ (Save view, Collections, Columns, Export) on the right
//  - column headers (Excel-style): sort, filter (checklist with search, or a range for numbers and dates),
//    group by this column, hide; a filter mark on filtered columns, sort/filter marks on hover
//  - active filters as tags with Clear all and "N of M"; batch bar replaces the toolbar while rows are selected;
//    select all asks "this page" or "all N matching"; row actions only in the ⋮ menu at the left end of the row
//  - numbered pages (50/100/200 rows each) above 50 rows; page, size, sort, group and filters live in the URL
//  - 44px rows, column names under the page head; `activeId` marks the row whose panel is open beside the list (WorkArea);
//    a row that opens something is reached with Tab and opened with Enter
//  - server mode (`server`): the page gives one page of rows and the total; the same state goes to the server
// Grouping and collections are display only: they never change ownership or rights.
import { useEffect, useMemo, useRef, useState } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronDown, ChevronRight, ArrowUp, ArrowDown, Filter as FilterIcon } from 'lucide-react';
import { api } from '@/lib/api';
import { Dropdown } from '@/components/pipeline/Dropdown';
import { Modal, SearchBox } from '@/components/pipeline/ui';
import { FilterPanel } from './FilterPanel';
import { pageNumbers } from '@/lib/page-numbers';
import { valueWord } from '@/lib/kinds';
import { BulkBar, SelectBox, useSelection, OverflowMenu } from './frame';
import { toastChanged } from '@/lib/listRemove';

export interface GLColumn<T> {
  header: string; cell: (row: T) => React.ReactNode; align?: 'left' | 'right'; width?: string;
  /** the value used to sort, filter and group by this column (defaults exist for Status, Type, Project, Product, Owner, Tags, When/Made/Changed, Version) */
  value?: (row: T) => any; type?: 'text' | 'number' | 'date';
  /** drop order when space is tight: higher drops first. The first column is the identifier and never drops. Default: column order. */ priority?: number;
  /** narrowest useful width in px when no fixed width is set (default 160) */ minWidth?: number;
  /** the server's column name for sort and filter (server mode, /platform list params) */ serverKey?: string;
}
export interface GLRow { id: string; name: string; product?: string | null; project?: string | null; tags?: string[]; status?: string | null; owner?: string | null; updatedAt?: string | Date | null }
type GroupBy = string; // 'product' | 'project' | 'tag' | 'status' | 'owner' | 'week' | 'month' | 'none' | `col:<header>`
const SHARED = 'Shared';
const weekOf = (d: Date) => { const x = new Date(d); x.setHours(0, 0, 0, 0); x.setDate(x.getDate() - ((x.getDay() + 6) % 7)); return `Week of ${x.toLocaleDateString(appLocale(), { day: 'numeric', month: 'short', year: 'numeric' })}`; };
const DEFAULT_VALUE: Record<string, { v: (r: any) => any; t?: 'number' | 'date' }> = {
  Status: { v: r => r.status }, Stage: { v: r => r.status }, Type: { v: r => r.type || r.kind }, Project: { v: r => r.project }, Product: { v: r => r.product ?? r.name },
  Owner: { v: r => r.owner }, 'Requested by': { v: r => r.owner }, Tags: { v: r => r.tags }, Version: { v: r => r.version, t: 'number' },
  When: { v: r => r.updatedAt || r.createdAt, t: 'date' }, Made: { v: r => r.updatedAt || r.createdAt, t: 'date' }, Changed: { v: r => r.updatedAt, t: 'date' },
};
type Filter = { col: string; values?: string[]; min?: string; max?: string };
const asText = (v: any) => Array.isArray(v) ? v.join(', ') : v === null || v === undefined || v === '' ? '—' : String(v);

/** Table state kept in the URL (back and shared links restore it). */
function useUrlState(listKey: string) {
  const sp = useSearchParams(); const router = useRouter(); const path = usePathname();
  const get = (k: string) => sp?.get(`${listKey}.${k}`) || '';
  const set = (patch: Record<string, string | null>) => {
    const q = new URLSearchParams(sp?.toString() || '');
    for (const [k, v] of Object.entries(patch)) { const key = `${listKey}.${k}`; if (v === null || v === '') q.delete(key); else q.set(key, v); }
    router.replace(`${path}${q.toString() ? `?${q}` : ''}`, { scroll: false });
  };
  return { get, set };
}

export function GroupedList<T extends GLRow>({ listKey, tagKind, rows, columns, hrefFor, onRowClick, isLoading, emptyText = 'Nothing here yet', emptyCta, groupDefault = 'product', primary, rowActions, bulkActions = [], server, defaultSort, activeId, closedGroups }: {
  listKey: 'rules' | 'flows' | 'apis' | 'scorecards' | 'products' | 'tests' | 'approvals' | 'releases' | 'executions' | 'audit' | 'alerts' | 'decisions' | 'users';
  tagKind?: 'rule' | 'flow' | 'api' | 'product';
  rows: T[]; columns: GLColumn<T>[]; hrefFor?: (row: T) => string | undefined; onRowClick?: (row: T) => void; isLoading?: boolean; emptyText?: string; emptyCta?: React.ReactNode; groupDefault?: GroupBy;
  primary?: React.ReactNode;
  rowActions?: (row: T) => { label: string; onClick?: () => void; href?: string; danger?: boolean; hidden?: boolean }[];
  bulkActions?: { label: string; onClick: (rows: T[]) => void }[];
  /** server paging: rows are one page; total counts all matching. The state (q, sort, dir, page, size, filters) is in the URL under `${listKey}.` */
  server?: { total: number; nextCursor?: string | null; /** distinct values of a column over the whole filtered set (server groupBy) */ distinct?: (serverKey: string) => Promise<string[]> };
  /** the sort when the URL has none, e.g. { col: 'When', dir: 'asc' } for oldest first */ defaultSort?: { col: string; dir: 'asc' | 'desc' };
  /** the row open in the panel beside: drawn as chosen */ activeId?: string | null;
  /** groups folded to one line with their count until the person opens them, by the name they show */ closedGroups?: string[];
}) {
  const router = useRouter();
  const sp = useSearchParams();
  const qc = useQueryClient();
  const url = useUrlState(listKey);
  const q = url.get('q');
  const sortCol = url.get('sort') || defaultSort?.col || ''; const dir = (url.get('dir') || (url.get('sort') ? '' : defaultSort?.dir) || 'asc') === 'desc' ? 'desc' : 'asc';
  const page = Math.max(1, Number(url.get('page')) || 1); const size = [50, 100, 200].includes(Number(url.get('size'))) ? Number(url.get('size')) : 50;
  const groupBy: GroupBy = url.get('group') || groupDefault;
  const filters: Filter[] = (() => { try { return JSON.parse(url.get('f') || '[]'); } catch { return []; } })();
  const hidden: string[] = (url.get('hide') || '').split('|').filter(Boolean);
  const coll = url.get('coll');
  const setFilters = (f: Filter[]) => url.set({ f: f.length ? JSON.stringify(f) : null, page: null });
  const [search, setSearch] = useState(q);
  useEffect(() => { const t = setTimeout(() => { if (search !== q) url.set({ q: search || null, page: null }); }, 250); return () => clearTimeout(t); }, [search]);

  const { data: views = [] } = useQuery({ queryKey: ['list-views', listKey], queryFn: () => api.get<any[]>(`/platform/list-views?list=${listKey}`), retry: false });
  const collections = (views as any[]).filter(v => v.kind === 'collection');
  const savedViews = (views as any[]).filter(v => v.kind === 'view');
  const viewId = sp?.get('view') || '';
  useEffect(() => { const v = savedViews.find(x => x.id === viewId); if (!v) return; const c = v.config || {}; url.set({ q: c.q || null, sort: c.sort || null, dir: c.dir || null, group: c.groupBy || null, f: c.f || null, hide: c.hide || null, coll: c.coll || null }); }, [viewId, savedViews.length]);

  // fit columns to the space: the first (identifying) column always stays; the rest drop by priority
  const boxRef = useRef<HTMLDivElement>(null); const [boxW, setBoxW] = useState(0);
  useEffect(() => { const el = boxRef.current; if (!el) return; const ro = new ResizeObserver(e => setBoxW(e[0].contentRect.width)); ro.observe(el); return () => ro.disconnect(); }, []);
  const wanted = columns.filter((c, i) => i === 0 || !hidden.includes(c.header));
  const colW = (c: GLColumn<T>) => (c.width && /px$/.test(c.width) ? parseInt(c.width) : c.minWidth || 160);
  const squeezed: string[] = (() => {
    if (!boxW) return [];
    let room = boxW - 40 - (rowActions ? 44 : 0); const out: string[] = [];
    const order = wanted.slice(1).map((c, i) => ({ c, p: c.priority ?? i + 1 })).sort((a, b) => b.p - a.p);
    let need = wanted.reduce((n, c) => n + colW(c), 0);
    for (const { c } of order) { if (need <= room) break; out.push(c.header); need -= colW(c); }
    return out;
  })();
  const cols = wanted.filter(c => !squeezed.includes(c.header));
  const valueOf = (c: GLColumn<T>, r: T) => c.value ? c.value(r) : DEFAULT_VALUE[c.header]?.v(r);
  const typeOf = (c: GLColumn<T>) => c.type || DEFAULT_VALUE[c.header]?.t || 'text';
  const hasValue = (c: GLColumn<T>) => !!(c.value || DEFAULT_VALUE[c.header]);
  const byHeader = (h: string) => columns.find(c => c.header === h);
  const extraFilterValue = (f: string, r: T) => f === 'Tag' ? r.tags : f === 'Owner' ? r.owner : undefined;

  const filtered = useMemo(() => {
    if (server) return rows;
    const s = q.trim().toLowerCase(); const c = collections.find(x => x.id === coll);
    let out = rows.filter(r => !s || `${r.name} ${(r.tags || []).join(' ')} ${r.product || ''} ${r.owner || ''}`.toLowerCase().includes(s));
    if (c) out = out.filter(r => c.items.includes(r.id));
    for (const f of filters) {
      const col = byHeader(f.col); const get = (r: T) => col ? valueOf(col, r) : extraFilterValue(f.col, r);
      if (f.values?.length) out = out.filter(r => { const v = get(r); const vs = Array.isArray(v) ? v.map(String) : [asText(v)]; return vs.some(x => f.values!.includes(x)); });
      if (f.min || f.max) { const num = (x: any) => (col && typeOf(col) === 'date') ? +new Date(x) : Number(x); out = out.filter(r => { const v = num(get(r)); return (!f.min || v >= num(f.min)) && (!f.max || v <= num(f.max)); }); }
    }
    const sc = sortCol ? byHeader(sortCol) : null;
    if (sc) { const k = (r: T) => { const v = valueOf(sc, r); return typeOf(sc) === 'date' ? +new Date(v || 0) : typeOf(sc) === 'number' ? Number(v) : asText(v).toLowerCase(); };
      out = [...out].sort((a, b) => { const x = k(a), y = k(b); return (x < y ? -1 : x > y ? 1 : 0) * (dir === 'desc' ? -1 : 1); }); }
    else out = [...out].sort((a, b) => a.name.localeCompare(b.name));
    return out;
  }, [rows, q, coll, JSON.stringify(filters), sortCol, dir, collections, server]);

  const total = server ? server.total : filtered.length;
  const paged = server || filtered.length <= 50 ? filtered : filtered.slice((page - 1) * size, page * size);

  const groups = useMemo(() => {
    if (groupBy === 'none') return [{ key: '', items: paged }];
    const m = new Map<string, T[]>(); const put = (k: string, r: T) => m.set(k, [...(m.get(k) || []), r]);
    for (const r of paged) {
      if (groupBy === 'tag') { (r.tags?.length ? r.tags : ['No tag']).forEach(t => put(t, r)); continue; }
      if (groupBy.startsWith('col:')) { const c = byHeader(groupBy.slice(4)); put(c ? asText(valueOf(c, r)) : '—', r); continue; }
      const k = groupBy === 'product' ? (r.product || SHARED) : groupBy === 'project' ? (r.project || 'This project') : groupBy === 'status' ? (r.status ? String(r.status)[0].toUpperCase() + String(r.status).slice(1).toLowerCase() : 'No status')
        : groupBy === 'owner' ? (r.owner || 'Unknown') : r.updatedAt ? (groupBy === 'week' ? weekOf(new Date(r.updatedAt)) : new Date(r.updatedAt).toLocaleDateString(appLocale(), { month: 'long', year: 'numeric' })) : 'Never';
      put(k, r);
    }
    const keys = Array.from(m.keys()).sort((a, b) => (a === SHARED ? 1 : 0) - (b === SHARED ? 1 : 0) || a.localeCompare(b));
    if (keys.length === 1 && groupBy !== 'tag') return [{ key: '', items: paged }];
    return keys.map(k => ({ key: k, items: m.get(k)! }));
  }, [paged, groupBy]);
  const [closed, setClosed] = useState<Record<string, boolean>>(() => Object.fromEntries((closedGroups || []).map(k => [k, true])));

  // selection: this page, or all matching
  const pick = useSelection<string>();
  const [allMatching, setAllMatching] = useState(false);
  const selectedRows = () => allMatching ? filtered : rows.filter(r => pick.has(r.id));
  const clearPick = () => { pick.clear(); setAllMatching(false); };

  const [dialog, setDialog] = useState<null | 'collection' | 'view' | 'tag'>(null);
  const [name, setName] = useState(''); const [shared, setShared] = useState(false); const [pinned, setPinned] = useState(true); const [target, setTarget] = useState('');
  const inv = () => qc.invalidateQueries({ queryKey: ['list-views', listKey] });
  const create = useMutation({ meta: { silent: true }, mutationFn: (body: any) => api.post<any>('/platform/list-views', body), onSuccess: () => { inv(); qc.invalidateQueries({ queryKey: ['pinned-views'] }); } });
  const addTo = useMutation({ meta: { silent: true }, mutationFn: ({ id, add }: { id: string; add: string[] }) => api.post<any>(`/platform/list-views/${id}`, { add }), onSuccess: inv });
  const tagRows = useMutation({ meta: { silent: true }, mutationFn: async (t: string) => { for (const r of selectedRows()) await api.put(`/platform/tags/${tagKind}/${r.id}`, { tags: Array.from(new Set([...(r.tags || []), t])) }); }, onSuccess: () => qc.invalidateQueries() });
  const tags = useMemo(() => Array.from(new Set(rows.flatMap(r => r.tags || []))).sort(), [rows]);
  const owners = useMemo(() => Array.from(new Set(rows.map(r => r.owner).filter(Boolean) as string[])).sort(), [rows]);

  const exportCsv = () => {
    const head = cols.filter(hasValue).map(c => c.header);
    const lines = [['Name', ...head].join(','), ...filtered.map(r => [r.name, ...cols.filter(hasValue).map(c => asText(valueOf(c, r)))].map(v => `"${String(v).replace(/"/g, '""')}"`).join(','))];
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([lines.join('\n')], { type: 'text/csv' })); a.download = `${listKey}.csv`; a.click();
  };

  // ---- column header menu
  const [colMenu, setColMenu] = useState<string | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  useEffect(() => { if (!colMenu) return; const off = (e: MouseEvent) => { if (!menuRef.current?.contains(e.target as Node)) setColMenu(null); }; const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); setColMenu(null); } }; document.addEventListener('mousedown', off); document.addEventListener('keydown', esc, true); return () => { document.removeEventListener('mousedown', off); document.removeEventListener('keydown', esc, true); }; }, [colMenu]);
  const filterOf = (h: string) => filters.find(f => f.col === h);
  const setColFilter = (h: string, f: Partial<Filter> | null) => setFilters([...filters.filter(x => x.col !== h), ...(f && (f.values?.length || f.min || f.max) ? [{ col: h, ...f }] : [])]);
  const [listQ, setListQ] = useState('');
  const [srvDistinct, setSrvDistinct] = useState<Record<string, string[]>>({});
  useEffect(() => {
    const c = colMenu ? byHeader(colMenu) : null;
    if (!c?.serverKey || !server?.distinct) return;
    server.distinct(c.serverKey).then(v => setSrvDistinct(d => ({ ...d, [c.header]: v }))).catch(() => {});
  }, [colMenu, url.get('f'), q]);
  // the server gives kinds in lower case, the rows in capitals: one spelling, so a chosen kind is not listed twice
  const distinct = (c: GLColumn<T>) => (c.serverKey === 'type' ? srvDistinct[c.header]?.map(v => v.toUpperCase()) : srvDistinct[c.header]) || Array.from(new Set(rows.flatMap(r => { const v = valueOf(c, r); return Array.isArray(v) ? v.map(String) : [asText(v)]; }))).sort();

  const rich = rows.length > 10 || !!server || savedViews.length > 0 || collections.length > 0;
  const active = [...filters.map(f => ({ k: f.col, v: f.values?.length ? f.values.map(valueWord).join(', ') : `${f.min || '…'} – ${f.max || '…'}`, x: () => setFilters(filters.filter(y => y !== f)) })),
    ...(coll ? [{ k: 'Collection', v: collections.find(c => c.id === coll)?.name || '', x: () => url.set({ coll: null }) }] : [])];
  const clearAll = () => { setSearch(''); url.set({ q: null, f: null, coll: null, page: null }); };

  // every column with values can be narrowed from the one Filter button; the column's own menu does the same for one
  // (not the name: the search box beside it is for that)
  const filterable = rich ? columns.slice(1).filter(hasValue) : [];
  const [filterOpen, setFilterOpen] = useState(false); const filterBtn = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!filterOpen || !server?.distinct) return;
    columns.filter(c => c.serverKey && hasValue(c) && typeOf(c) === 'text').forEach(c => server.distinct!(c.serverKey!).then(v => setSrvDistinct(d => ({ ...d, [c.header]: v }))).catch(() => {}));
  }, [filterOpen, url.get('f'), q]); // eslint-disable-line react-hooks/exhaustive-deps
  const toolbar = (
    <div className="relative flex flex-wrap items-center justify-between gap-x-3 gap-y-2 mb-4">
      <SearchBox value={search} onChange={setSearch} className="flex-1 basis-[280px]" />
      <div className="flex flex-wrap items-center gap-2">
      {primary}
      {filterable.length > 0 && <button type="button" ref={filterBtn} aria-haspopup="dialog" aria-expanded={filterOpen} onClick={() => setFilterOpen(o => !o)}
        className={`h-9 px-3.5 flex items-center gap-2 rounded border text-[13px] ${active.length ? 'border-[#0f62fe] bg-[#edf5ff] text-[#0043ce]' : 'border-[#c6c6c6] bg-white text-[#161616] hover:bg-[#f4f4f4]'}`}>
        <FilterIcon aria-hidden className="h-4 w-4 text-[#0f62fe]" />Filter{active.length > 0 && <span className="tabular-nums">({active.length})</span>}</button>}
      {rich && <OverflowMenu label="List options" items={[
        { label: 'Save view…', onClick: () => { setName(''); setShared(false); setPinned(true); setDialog('view'); } },
        { label: 'New collection…', onClick: () => { setName(''); setShared(false); setTarget(''); setDialog('collection'); } },
        ...collections.map(c => ({ label: `Show collection: ${c.name}`, onClick: () => url.set({ coll: c.id, page: null }) })),
        ...(tags.length ? [{ label: 'Filter by tag…', onClick: () => setColMenu('Tag') }] : []),
        ...(owners.length ? [{ label: 'Filter by owner…', onClick: () => setColMenu('Owner') }] : []),
        ...columns.slice(1).map(c => ({ label: `${hidden.includes(c.header) ? 'Show' : 'Hide'} column: ${c.header}${squeezed.includes(c.header) ? ' (no room)' : ''}`, onClick: () => url.set({ hide: (hidden.includes(c.header) ? hidden.filter(h => h !== c.header) : [...hidden, c.header]).join('|') || null }) })),
        { label: `Group: ${groupBy === 'none' ? 'off' : groupBy.replace(/^col:/, '')} → off`, hidden: groupBy === 'none', onClick: () => url.set({ group: 'none' }) },
        { label: 'Group by product', hidden: groupBy === 'product', onClick: () => url.set({ group: 'product' }) },
        { label: 'Export matching rows (CSV)', onClick: exportCsv },
      ]} />}
      </div>
      {filterOpen && <FilterPanel columns={filterable.map(c => ({ name: c.header, type: typeOf(c) }))} filterOf={filterOf} setFilter={setColFilter} any={active.length > 0 || !!q} clear={clearAll}
        valuesOf={name => { const c = byHeader(name); return c ? distinct(c) : []; }} close={() => { setFilterOpen(false); filterBtn.current?.focus(); }} button={filterBtn} />}
    </div>
  );

  const ExtraFilter = ({ name, values }: { name: string; values: string[] }) => { const f = filterOf(name); const [qq, setQq] = useState(''); return (
    <div ref={menuRef} className="pop absolute right-0 top-10 z-30 w-[300px] bg-white p-4 text-[14px]">
      <div className="text-[12px] text-[#525252] mb-1">{name}</div>
      <input value={qq} onChange={e => setQq(e.target.value)} placeholder="Search" className="input input-sm w-full mb-2" />
      <div className="max-h-[240px] overflow-auto">{values.filter(v => v.toLowerCase().includes(qq.toLowerCase())).map(v => (
        <label key={v} className="flex items-center gap-2 h-8"><input type="checkbox" checked={!!f?.values?.includes(v)} onChange={() => { const cur = f?.values || []; setColFilter(name, { values: cur.includes(v) ? cur.filter(x => x !== v) : [...cur, v] }); }} />{v}</label>))}</div>
    </div>); };

  const headerMenu = (c: GLColumn<T>) => {
    const f = filterOf(c.header); const t = typeOf(c); const vals = hasValue(c) ? distinct(c) : [];
    return (
      <div ref={menuRef} className="pop absolute left-0 top-10 z-30 w-[260px] bg-white py-1 text-[14px] font-normal text-left" onClick={e => e.stopPropagation()}>
        {hasValue(c) && <>
          <button type="button" className="w-full text-left px-4 h-9 hover:bg-[#e8e8e8]" onClick={() => { url.set({ sort: c.header, dir: 'asc', page: null }); setColMenu(null); }}>Sort ascending</button>
          <button type="button" className="w-full text-left px-4 h-9 hover:bg-[#e8e8e8]" onClick={() => { url.set({ sort: c.header, dir: 'desc', page: null }); setColMenu(null); }}>Sort descending</button>
          <div className="border-t border-[#e0e0e0] my-1" />
          {t === 'text' ? <div className="px-4 py-1">
            <input value={listQ} onChange={e => setListQ(e.target.value)} placeholder="Search values" aria-label={`Search ${c.header} values`} className="input input-sm w-full mb-1" />
            <div className="max-h-[200px] overflow-auto">{vals.filter(v => v.toLowerCase().includes(listQ.toLowerCase())).map(v => (
              <label key={v} className="flex items-center gap-2 h-8 truncate"><input type="checkbox" checked={!!f?.values?.includes(v)} onChange={() => { const cur = f?.values || []; setColFilter(c.header, { values: cur.includes(v) ? cur.filter(x => x !== v) : [...cur, v] }); }} /><span className="truncate">{valueWord(v)}</span></label>))}</div>
          </div> : <div className="px-4 py-2 grid grid-cols-2 gap-2">
            <input type={t === 'date' ? 'date' : 'number'} aria-label={`${c.header} from`} defaultValue={f?.min} onChange={e => setColFilter(c.header, { ...f, min: e.target.value })} className="input input-sm" />
            <input type={t === 'date' ? 'date' : 'number'} aria-label={`${c.header} to`} defaultValue={f?.max} onChange={e => setColFilter(c.header, { ...f, max: e.target.value })} className="input input-sm" />
          </div>}
          {f && <button type="button" className="w-full text-left px-4 h-9 text-[#0f62fe] hover:bg-[#e8e8e8]" onClick={() => setColFilter(c.header, null)}>Clear filter</button>}
          <div className="border-t border-[#e0e0e0] my-1" />
          <button type="button" className="w-full text-left px-4 h-9 hover:bg-[#e8e8e8]" onClick={() => { url.set({ group: `col:${c.header}` }); setColMenu(null); }}>Group by this column</button>
        </>}
        {c !== columns[0] && <button type="button" className="w-full text-left px-4 h-9 hover:bg-[#e8e8e8]" onClick={() => { url.set({ hide: [...hidden, c.header].join('|') }); setColMenu(null); }}>Hide column</button>}
      </div>
    );
  };

  const nCols = cols.length + 1 + (rowActions ? 1 : 0);
  const pages = Math.max(1, Math.ceil(total / size));
  return (
    <div ref={boxRef}>
      <div className="relative">
        {pick.size || allMatching ? null : toolbar}
        {(colMenu === 'Tag' || colMenu === 'Owner') && <ExtraFilter name={colMenu} values={colMenu === 'Tag' ? tags : owners} />}
      </div>
      {!(pick.size || allMatching) && (active.length > 0 || q) && <div className="flex flex-wrap items-center gap-2 mb-3 text-[13px]">
        {active.map(a => <span key={a.k} className="inline-flex items-center gap-1 h-7 pl-2.5 pr-1 rounded border border-[#a6c8ff] bg-[#edf5ff] text-[#0043ce] max-w-[320px]"><span className="truncate">{a.k}: {a.v}</span><button type="button" aria-label={`Remove ${a.k} filter`} className="h-5 w-5 rounded hover:bg-[#d0e2ff]" onClick={a.x}>×</button></span>)}
        {(active.length > 0 || q) && <button type="button" className="h-7 px-2 rounded text-[#0f62fe] hover:bg-[#e8e8e8]" onClick={clearAll}>Clear all</button>}
        <span className="ml-auto text-[#525252] tabular-nums">{total.toLocaleString()} of {(server ? server.total : rows.length).toLocaleString()}</span>
      </div>}
      <BulkBar count={allMatching ? total : pick.size} actions={[
        ...bulkActions.map(b => ({ label: b.label, onClick: () => { b.onClick(selectedRows()); clearPick(); } })),
        ...(collections.length ? [{ label: 'Add to collection', onClick: () => { setTarget(collections[0].id); setDialog('collection'); } }] : []),
        ...(tagKind ? [{ label: 'Add tag', onClick: () => { setName(''); setDialog('tag'); } }] : []),
      ]} onCancel={clearPick} />
      {pick.size > 0 && !allMatching && pick.size === paged.length && total > paged.length && <div className="px-4 py-2 text-[13px] bg-[#edf5ff] border-b border-[#e0e0e0]">All {pick.size} on this page are selected · <button type="button" className="text-[#0f62fe] underline" onClick={() => setAllMatching(true)}>Select all {total.toLocaleString()} matching</button></div>}
      {/* while the bulk bar shows, the column names stay under it */}
      <div className="list-box" style={pick.size || allMatching ? { ['--bar-h' as any]: '48px' } : undefined}>
        <table className="w-full text-[14px] table-fixed">
          <thead><tr className="text-left">
            {rowActions && <th className="w-11 !px-2"><span className="sr-only">Actions</span></th>}
            <th className="w-10 px-4"><SelectBox checked={paged.length > 0 && paged.every(r => pick.has(r.id))} onChange={() => { const on = !paged.every(r => pick.has(r.id)); paged.forEach(r => { if (on !== pick.has(r.id)) pick.toggle(r.id); }); setAllMatching(false); }} label="Select this page" /></th>
            {cols.map(c => { const f = filterOf(c.header); const sorted = sortCol === c.header; return (
              <th key={c.header} className={`h-10 px-4 font-semibold text-[#161616] ${c.align === 'right' ? 'text-right' : ''}`} style={c.width ? { width: c.width } : undefined}>
                <button type="button" aria-haspopup="menu" aria-expanded={colMenu === c.header} onClick={() => { setListQ(''); setColMenu(m => m === c.header ? null : c.header); }} className="group inline-flex items-center gap-1 max-w-full hover:text-[#0f62fe]" style={c.align === 'right' ? { flexDirection: 'row-reverse' } : undefined}>
                  <span className="truncate">{c.header}</span>
                  {sorted ? (dir === 'desc' ? <ArrowDown className="h-3.5 w-3.5 shrink-0" /> : <ArrowUp className="h-3.5 w-3.5 shrink-0" />) : hasValue(c) && <ArrowUp className="h-3.5 w-3.5 shrink-0 opacity-0 group-hover:opacity-50" />}
                  {f ? <FilterIcon className="h-3.5 w-3.5 shrink-0 text-[#0f62fe]" aria-label="filtered" /> : hasValue(c) && <FilterIcon className="h-3.5 w-3.5 shrink-0 opacity-0 group-hover:opacity-50" />}
                </button>
                {colMenu === c.header && headerMenu(c)}
              </th>); })}
          </tr></thead>
          <tbody>
            {isLoading && [0, 1, 2].map(i => <tr key={i}><td colSpan={nCols} className="h-10 border-t border-[#e0e0e0]"><div className="h-3 w-1/3 bg-[#e0e0e0] ml-4" /></td></tr>)}
            {!isLoading && !paged.length && <tr><td colSpan={nCols} className="py-10 text-center"><div className="text-[16px] text-[#161616] mb-4">{rows.length || (server && server.total) || q || filters.length ? 'No items match these filters' : emptyText}</div>{rows.length || q || filters.length ? <button type="button" className="h-8 px-3 text-[14px] text-[#0f62fe] hover:bg-[#e8e8e8]" onClick={clearAll}>Clear filters</button> : emptyCta && <div className="flex justify-center">{emptyCta}</div>}</td></tr>}
            {!isLoading && groups.map(g => (
              <GroupRows key={g.key || '_'} g={g} cols={nCols} closed={!!closed[g.key]} toggle={() => setClosed(c => ({ ...c, [g.key]: !c[g.key] }))}>
                {g.items.map(r => { const href = hrefFor?.(r); const go = onRowClick ? () => onRowClick(r) : href ? () => router.push(href) : undefined; return (
                  <tr key={`${g.key}:${r.id}`} className={`border-t border-[#e0e0e0] hover:bg-[#e8e8e8] ${go ? 'cursor-pointer' : ''}`} aria-current={activeId === r.id ? 'true' : undefined} onClick={go}
                    tabIndex={go ? 0 : undefined} onKeyDown={go && (e => { if (e.key === 'Enter' && e.target === e.currentTarget) { e.preventDefault(); go(); } })}>
                    {rowActions && <td className="w-11 px-2" onClick={e => e.stopPropagation()}><OverflowMenu small left label={`More actions for ${r.name}`} items={rowActions(r)} /></td>}
                    <td className="px-4 w-10" onClick={e => e.stopPropagation()}><SelectBox checked={allMatching || pick.has(r.id)} onChange={() => { setAllMatching(false); pick.toggle(r.id); }} label={`Select ${r.name}`} /></td>
                    {cols.map(c => <td key={c.header} className={`h-11 px-4 truncate ${c.align === 'right' ? 'text-right' : ''}`}>{c.cell(r)}</td>)}
                  </tr>); })}
              </GroupRows>
            ))}
          </tbody>
        </table>
      </div>
      {server && server.nextCursor !== undefined && <div className="flex items-center gap-2 pt-4 text-[13px]">
        <span className="flex-1 tabular-nums text-[#6f6f6f]">{total.toLocaleString()} matching</span>
        <button type="button" disabled={!url.get('stack')} className="pg-btn" onClick={() => { const st = url.get('stack').split(',').filter(Boolean); const prev = st.pop() || ''; url.set({ cursor: prev === '-' ? null : prev || null, stack: st.join(',') || null }); }}>Newer</button>
        <button type="button" disabled={!server.nextCursor} className="pg-btn" onClick={() => url.set({ cursor: server.nextCursor!, stack: [...url.get('stack').split(',').filter(Boolean), url.get('cursor') || '-'].join(',') })}>Older</button>
      </div>}
      {total > 50 && !(server && server.nextCursor !== undefined) && <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 pt-4 text-[13px] text-[#6f6f6f]">
        <div className="flex flex-wrap items-center gap-2">
          <span className="tabular-nums">Showing {((page - 1) * size + 1).toLocaleString()}–{Math.min(page * size, total).toLocaleString()} of {total.toLocaleString()}</span>
          <div className="w-[76px] ml-2"><Dropdown label="Items per page" value={String(size)} onChange={v => url.set({ size: v, page: null })} options={[{ value: '50', label: '50' }, { value: '100', label: '100' }, { value: '200', label: '200' }]} /></div><span>per page</span>
        </div>
        <nav aria-label="Pages" className="flex flex-wrap items-center gap-1.5">
          <button type="button" aria-label="Previous page" disabled={page <= 1} className="pg-btn" onClick={() => url.set({ page: String(page - 1) })}>‹ Previous</button>
          {pageNumbers(page, pages).map((n, i) => n === null ? <span key={`gap${i}`} className="px-0.5">…</span>
            : <button key={n} type="button" aria-label={`Page ${n}`} aria-current={n === page ? 'page' : undefined} className="pg-btn tabular-nums" onClick={() => url.set({ page: String(n) })}>{n}</button>)}
          <button type="button" aria-label="Next page" disabled={page >= pages} className="pg-btn" onClick={() => url.set({ page: String(page + 1) })}>Next ›</button>
        </nav>
      </div>}
      {dialog === 'view' && <Modal title="Save view" onClose={() => setDialog(null)} submitLabel="Save view" submitDisabled={!name.trim() || create.isPending}
        onSubmit={() => create.mutate({ kind: 'view', list: listKey, name, shared, pinned, config: { q, sort: sortCol, dir, groupBy, f: url.get('f'), hide: url.get('hide'), coll } }, { onSuccess: (v: any) => { setDialog(null); toastChanged(`Saved view ${v.name}${pinned ? ' · pinned in the side menu' : ''}`); } })}>
        <Field label="Name" value={name} onChange={setName} />
        <Toggle label="Share with the team" on={shared} set={setShared} /><Toggle label="Pin in the side menu" on={pinned} set={setPinned} />
      </Modal>}
      {dialog === 'collection' && <Modal title={pick.size ? `Add ${pick.size} to a collection` : 'New collection'} onClose={() => setDialog(null)} submitLabel={pick.size && target ? 'Add' : 'Create'} submitDisabled={(!target && !name.trim()) || create.isPending || addTo.isPending}
        onSubmit={() => {
          const items = selectedRows().map(r => r.id);
          const done = (n: string) => { setDialog(null); clearPick(); toastChanged(items.length ? `Added ${items.length} to ${n}` : `Made collection ${n}`); };
          if (target) addTo.mutate({ id: target, add: items }, { onSuccess: () => done(collections.find(c => c.id === target)?.name || '') });
          else create.mutate({ kind: 'collection', list: listKey, name, shared, items }, { onSuccess: () => done(name) });
        }}>
        {pick.size > 0 && collections.length > 0 && <div className="mb-3"><div className="text-[12px] text-[#525252] mb-1.5">Collection</div><Dropdown value={target} onChange={setTarget} options={[...collections.map(c => ({ value: c.id, label: c.name })), { value: '', label: 'A new collection' }]} /></div>}
        {!target && <><Field label="Name" value={name} onChange={setName} /><Toggle label="Share with the team" on={shared} set={setShared} /></>}
      </Modal>}
      {dialog === 'tag' && <Modal title={`Tag ${selectedRows().length} item${selectedRows().length === 1 ? '' : 's'}`} onClose={() => setDialog(null)} submitLabel="Add tag" submitDisabled={!name.trim() || tagRows.isPending}
        onSubmit={() => tagRows.mutate(name.trim(), { onSuccess: () => { setDialog(null); toastChanged(`Tagged with ${name.trim()}`); clearPick(); } })}>
        <Field label="Tag" value={name} onChange={setName} />
        {tags.length > 0 && <div className="flex flex-wrap gap-2 mt-3">{tags.slice(0, 12).map(t => <button key={t} type="button" className="h-8 px-3 border border-[#8d8d8d] text-[13px] hover:bg-[#e8e8e8]" onClick={() => setName(t)}>{t}</button>)}</div>}
      </Modal>}
    </div>
  );
}

function GroupRows({ g, cols, closed, toggle, children }: { g: { key: string; items: any[] }; cols: number; closed: boolean; toggle: () => void; children: React.ReactNode }) {
  if (!g.key) return <>{children}</>;
  return (
    <>
      <tr className="border-t border-[#e0e0e0] bg-[#f4f4f4]">
        <td colSpan={cols} className="h-8 px-4">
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
  <label className="block"><span className="block text-[12px] text-[#525252] mb-1.5">{label}</span><input value={value} onChange={e => onChange(e.target.value)} className="input w-full" /></label>
);
const Toggle = ({ label, on, set }: { label: string; on: boolean; set: (v: boolean) => void }) => (
  <button type="button" role="switch" aria-checked={on} onClick={() => set(!on)} className="mt-3 h-8 flex items-center gap-2 text-[14px] text-[#161616]">
    <span aria-hidden className={`w-8 h-4 rounded-full relative ${on ? 'bg-[#0f62fe]' : 'bg-[#8d8d8d]'}`}><span className={`absolute top-0.5 h-3 w-3 rounded-full bg-white ${on ? 'left-[18px]' : 'left-0.5'}`} /></span>{label}
  </button>
);

/** The table state as server query parameters (server mode): q, sort, dir, page, size, filters. */
export function useServerTableQuery(listKey: string) {
  const sp = useSearchParams();
  const g = (k: string) => sp?.get(`${listKey}.${k}`) || '';
  return { q: g('q'), sort: g('sort'), dir: g('dir') || 'asc', page: Math.max(1, Number(g('page')) || 1), size: Number(g('size')) || 50, f: g('f') };
}

/** The table's URL state as /platform list params (q, sort, f.<col>, page/size or cursor/size) for server mode. */
/** Distinct values of a column over the whole filtered list: the server's group-by counts. */
export const distinctFrom = (url: string) => (key: string) => import('@/lib/api').then(m => m.api.get<any>(`${url}${url.includes('?') ? '&' : '?'}groupBy=${encodeURIComponent(key)}&size=1`)).then((r: any) => ((r?.groups || []) as any[]).map(g => String(g.value ?? g[key] ?? '')).filter(Boolean).sort());
export function useListParams(listKey: string, columns: { header: string; serverKey?: string; type?: string }[]) {
  const sp = useSearchParams();
  const g = (k: string) => sp?.get(`${listKey}.${k}`) || '';
  const key = (h: string) => columns.find(c => c.header === h)?.serverKey;
  const p = new URLSearchParams();
  p.set('size', g('size') || '50');
  if (g('cursor')) p.set('cursor', g('cursor')); else p.set('page', g('page') || '1');
  if (g('q')) p.set('q', g('q'));
  if (g('sort') && key(g('sort'))) p.set('sort', `${g('dir') === 'desc' ? '-' : ''}${key(g('sort'))}`);
  let fl: any[] = []; try { fl = JSON.parse(g('f') || '[]'); } catch {}
  for (const f of fl) { const k = key(f.col); if (!k) continue; if (f.values?.length) p.set(`f.${k}`, f.values.join(',')); if (f.min) p.set(`f.${k}.from`, f.min); if (f.max) p.set(`f.${k}.to`, f.max); }
  return p.toString();
}
