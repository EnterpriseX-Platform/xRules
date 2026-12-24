'use client';
// Settings: rows are settings (max DSR (bureau hit), min RI, min credit line), columns are products.
// Edited like a sheet; paste a block from Excel, drop an .xlsx or .csv, or export. A line reads "<setting> of this product".
import { useState } from 'react';
import Link from 'next/link';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { PageHead, Btn, DropZone, Input, Modal, TableBox } from '@/components/pipeline/ui';
import { Empty } from '@/components/ui/frame';
import { EnvLine } from '@/components/DraftLine';
import { LeaveGuard } from '@/components/layout/LeaveGuard';
import { useCan } from '@/lib/perms';
import { readTable } from '@/lib/termImport';
import { useListRemove, RemovedCell } from '@/lib/listRemove';
import { afterSharedSave } from '@/lib/saved-note';
import { mayCell } from '@/lib/settings-cells';
import { moreHidden } from '@/lib/pick';
import { useAddress } from '@/lib/address';
import { Limits } from './Limits';

type Row = { id?: string; key: string; name: string; values: Record<string, any>; hidden?: number; /** a live setting: where approval is needed, its value changes on Live settings */ tunable?: boolean; _removed?: boolean };
const nk = () => `n${Math.random().toString(36).slice(2, 9)}`;

export function ProductSettings({ projectId }: { projectId: string }) {
  const can = useCan({ projectId }); const qc = useQueryClient();
  const qk = ['product-settings', projectId];
  const { data } = useQuery({ queryKey: qk, queryFn: () => api.get<any>(`/platform/settings-table?project_id=${projectId}`) });
  const rk = ['product-settings-rows', projectId];
  const { data: saved = [], isSuccess } = useQuery({ queryKey: rk, queryFn: async () => ((await api.get<any>(`/platform/settings-table?project_id=${projectId}`)).rows || []) as any[] });
  const [draft, setDraft] = useState<Record<string, Row>>({}); const [added, setAdded] = useState<Row[]>([]); const [extraCols, setExtraCols] = useState<string[]>([]);
  const [newCol, setNewCol] = useState<string | null>(null); const [err, setErr] = useState<string | null>(null); const [busy, setBusy] = useState(false);
  const del = useListRemove<any>({ queryKey: rk, also: [qk], noun: 'setting', name: r => `"${r.name}"`, remove: r => api.post('/platform/settings-table/remove', { ids: [r.id] }), restore: r => api.post('/platform/settings-table/restore', { ids: [r.id] }) });
  // what is typed in the sheet stays while the limits are open: it is kept here
  const at = useAddress(); const tab = at.get('tab') === 'limits' ? 'limits' : 'settings'; const top = { title: 'Settings', sub: <EnvLine projectId={projectId} />, tab, onTab: (k: string) => at.set({ tab: k === 'limits' ? k : null }), tabs: [{ key: 'settings', label: 'Settings' }, { key: 'limits', label: 'Limits' }] };
  const dirty = Object.keys(draft).length > 0 || added.length > 0;
  if (tab === 'limits') return <div className="page-pad"><PageHead {...top} /><LeaveGuard when={dirty} /><Limits projectId={projectId} /></div>;
  if (!data) return <div className="page-pad"><PageHead {...top} /><div className="space-y-px" aria-busy="true">{[0, 1, 2, 3, 4].map(i => <div key={i} className="h-10 bg-[#f4f4f4]" />)}</div></div>;
  const products: string[] = Array.from(new Set([...(data.products || []), ...extraCols]));
  const rows: Row[] = [...(saved as any[]).map(r => draft[r.id] || { id: r.id, key: r.id, name: r.name, values: r.values || {}, hidden: r.hidden, tunable: r.tunable, _removed: r._removed }), ...added];
  const may = (product: string) => can('products', 'edit', { product });
  // the name is judged by what is saved: a value typed or cleared here does not change who reads it
  const mayAt = (r: Row, ci: number) => mayCell(may, products, ci || !r.id ? r : { ...r, values: (saved as any[]).find(x => x.id === r.id)?.values || {} }, ci);
  const addCol = () => { const p = (newCol || '').trim(); if (!p || !may(p)) return; setExtraCols(c => (c.includes(p) ? c : [...c, p])); setNewCol(null); };
  const edit = (r: Row, next: Row) => { if (r.id) setDraft(d => ({ ...d, [r.id!]: next })); else setAdded(a => a.map(x => (x.key === r.key ? next : x))); };
  const cell = (r: Row, ci: number) => (ci === 0 ? r.name : String(r.values[products[ci - 1]] ?? ''));
  const withCell = (r: Row, ci: number, v: string): Row => (ci === 0 ? { ...r, name: v } : { ...r, values: { ...r.values, [products[ci - 1]]: v } });

  /** Rows from a table whose first row names the products (first column = setting). */
  const takeTable = (t: any[][]) => {
    const head = (t[0] || []).map(h => String(h ?? '').trim()); const cols = head.slice(1).filter(h => h && may(h));
    setExtraCols(c => Array.from(new Set([...c, ...cols])));
    const byName = new Map(rows.map(r => [r.name.trim().toLowerCase(), r]));
    const fresh: Row[] = [];
    for (const line of t.slice(1)) {
      const name = String(line[0] ?? '').trim(); if (!name) continue;
      const values: Record<string, any> = {}; head.slice(1).forEach((h, i) => { if (h && may(h) && line[i + 1] !== undefined && line[i + 1] !== null && String(line[i + 1]).trim() !== '') values[h] = line[i + 1]; });
      const hit = byName.get(name.toLowerCase());
      if (hit) edit(hit, { ...hit, values: { ...hit.values, ...values } }); else fresh.push({ key: nk(), name, values });
    }
    if (fresh.length) setAdded(a => [...a, ...fresh]);
  };
  function onPaste(e: React.ClipboardEvent, ri: number, ci: number) {
    const t = e.clipboardData.getData('text/plain'); if (!/[\t\n]/.test(t.replace(/\r?\n$/, ''))) return;
    e.preventDefault();
    const block = t.replace(/\r/g, '').replace(/\n$/, '').split('\n').map(l => l.split('\t'));
    // a pasted block with a header row naming the products is a whole table
    if (ri === 0 && ci === 0 && block[0].length > 1 && block[0].slice(1).every(h => products.includes(h.trim()) || isNaN(Number(h)))) { takeTable(block); return; }
    const all = [...rows]; const fresh: Row[] = [];
    block.forEach((line, dr) => { let r = all[ri + dr]; const isNew = !r; if (!r) r = { key: nk(), name: '', values: {} };
      line.forEach((v, dc) => { if (ci + dc <= products.length && mayAt(r, ci + dc)) r = withCell(r, ci + dc, v.trim()); });
      if (isNew) fresh.push(r); else edit(all[ri + dr], r); });
    if (fresh.length) setAdded(a => [...a, ...fresh]);
  }
  async function save() {
    setBusy(true); setErr(null);
    try {
      const out = await api.post<any>('/platform/settings-table', { projectId, rows: rows.filter(r => !r._removed && (r.name.trim() || Object.values(r.values).some(v => String(v ?? '').trim()))).map(r => ({ id: r.id, name: r.name, values: r.values })) });
      setDraft({}); setAdded([]); afterSharedSave(qc, out); await qc.invalidateQueries({ queryKey: rk }); await qc.invalidateQueries({ queryKey: qk });
    } catch (e: any) { setErr(e?.message || "Couldn't save"); } finally { setBusy(false); }
  }
  async function exportXlsx() {
    const ExcelJS = (await import('exceljs')).default;
    const wb = new ExcelJS.Workbook(); const ws = wb.addWorksheet('Product settings');
    ws.addRow(['Setting', ...products]);
    rows.filter(r => !r._removed).forEach(r => ws.addRow([r.name, ...products.map(p => { const v = r.values[p]; return v !== '' && v !== undefined && !isNaN(Number(v)) ? Number(v) : v ?? ''; })]));
    ws.getRow(1).font = { bold: true }; ws.getColumn(1).width = 32; products.forEach((_, i) => { ws.getColumn(i + 2).width = 18; });
    const buf = await wb.xlsx.writeBuffer();
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })); a.download = 'product-settings.xlsx'; a.click(); URL.revokeObjectURL(a.href);
  }
  const box = 'w-full h-10 px-3 bg-transparent text-[14px] text-[#161616] outline-none focus:outline focus:outline-2 focus:outline-[#0f62fe] focus:-outline-offset-2';
  const ro = !can('products');
  const addRow = () => setAdded(a => [...a, { key: nk(), name: '', values: {} }]);
  const colAsked = (newCol || '').trim(); const more = [{ label: 'Add a product', onClick: () => setNewCol(''), hidden: ro }, { label: 'Export to Excel', onClick: exportXlsx, hidden: !rows.length }];
  const saveBtn = !ro && <Btn disabled={!dirty || busy} onClick={save}>{busy ? 'Saving' : 'Save'}</Btn>;

  return (
    <div className="page-pad">
      <PageHead {...top} more={ro && !rows.length ? undefined : more} primary={saveBtn}
        actions={!ro && <span className="text-[13px] text-[#525252]">{dirty ? 'Changed, not saved' : 'No changes to save'}</span>} />
      <LeaveGuard when={dirty} />
      {err && <div role="alert" className="mb-3 text-[14px] text-[#da1e28]">{err}</div>}
      <div className="list-box">
        <TableBox label="Settings"><table className="w-full border-collapse text-[14px]">
          <thead><tr className="text-left">
            <th className="font-semibold px-3 border-r min-w-[220px]">Setting</th>
            {products.map(p => <th key={p} className="font-semibold px-3 border-r min-w-[120px]">{p}</th>)}
            {!ro && <th className="px-2 w-[110px]" />}
          </tr></thead>
          <tbody>
            {rows.map((r, ri) => (
              <tr key={r.key} className={r._removed ? 'text-[#8d8d8d]' : ''}>
                {[0, ...products.map((_, i) => i + 1)].map(ci => (
                  <td key={ci} className={`border-b border-r border-[#e0e0e0] p-0 ${ci > 0 ? 'tabular-nums' : ''}`}>
                    {ro || r._removed || !mayAt(r, ci) ? <span className="block px-3 h-10 leading-10">{cell(r, ci)}{ci === 0 && !!r.hidden && <span className="ml-2 text-[13px] text-[#525252]">{moreHidden(r.hidden, 0)}</span>}</span>
                      : <input aria-label={ci === 0 ? 'Setting name' : `${products[ci - 1]} value`} className={box} value={cell(r, ci)} onChange={e => edit(r, withCell(r, ci, e.target.value))} onPaste={e => onPaste(e, ri, ci)} />}
                    {ci === 0 && r.tunable && !r._removed && <Link href={`/p/${projectId}/live-parameters`} className="block px-3 pb-1 -mt-1 text-[13px] text-[#525252] hover:underline">Live setting</Link>}
                  </td>))}
                {!ro && <td className="border-b border-[#e0e0e0] px-2 whitespace-nowrap">
                  {r._removed ? <RemovedCell onUndo={() => del.undo(r as any)} /> : r.id ? mayAt(r, 0) && <button type="button" disabled={del.isBusy(r as any)} className="h-8 px-3 text-[14px] text-[#0f62fe] hover:bg-[#e8e8e8]" onClick={() => del.request(r as any)}>Remove</button>
                    : <button type="button" className="h-8 px-3 text-[14px] text-[#0f62fe] hover:bg-[#e8e8e8]" onClick={() => setAdded(a => a.filter(x => x.key !== r.key))}>Remove</button>}
                </td>}
              </tr>))}
          </tbody>
        </table></TableBox>
        {!rows.length ? isSuccess && <Empty action={!ro && <Btn kind="tertiary" onClick={addRow}>Add a setting</Btn>}>No settings yet</Empty>
          : !ro && <div className="px-3 py-2 border-t border-[#e0e0e0]"><button type="button" className="h-8 px-2 text-[14px] text-[#0f62fe] hover:bg-[#e8e8e8]" onClick={addRow}>Add a setting</button></div>}
      </div>
      {!ro && <details className="mt-4" open={isSuccess && !rows.length}><summary className="h-8 leading-8 cursor-pointer text-[14px] text-[#0f62fe]">Fill in from Excel</summary><div className="mt-2 max-w-[760px]"><DropZone accept=".xlsx,.csv" label="Drop an .xlsx or .csv file here or click to choose" onFile={async f => { setErr(null); try { takeTable(await readTable(f)); } catch (e: any) { setErr(e?.message || "Couldn't read the file"); } }} /></div></details>}
      {del.confirm}
      {newCol !== null && <Modal title="Add a product" onClose={() => setNewCol(null)} onSubmit={addCol} submitLabel="Add column" submitDisabled={!colAsked || products.includes(colAsked) || !may(colAsked)}
        error={colAsked && products.includes(colAsked) ? `${colAsked} is there already` : colAsked && !may(colAsked) ? `Your team cannot change the settings of ${colAsked}` : null}>
        <Input id="ps-col" label="Product" value={newCol} onChange={setNewCol} />
      </Modal>}
    </div>
  );
}
