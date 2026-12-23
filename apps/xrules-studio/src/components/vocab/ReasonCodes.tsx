'use client';
import { BulkBar, Empty, SelectBox, useSelection, type FrameHeadProps } from '@/components/ui/frame';
import { useSearchParams } from 'next/navigation';
// The project's reason codes: code, text, outcome and priority (1 = most important). Decision lines add them
// with "then add reason"; the decision returns every code raised, the top one and its outcome.
import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { Btn, DropZone, Input, Modal, Table, Td, TextArea } from '@/components/pipeline/ui';
import { ValueCombo } from '@/components/rule/ValueCombo';
import { readTable } from '@/lib/termImport';
import { useCan } from '@/lib/perms';
import { useListRemove, RemovedCell } from '@/lib/listRemove';
import { afterSharedSave } from '@/lib/saved-note';
import { useSentAgain } from './SentAgain';

export type Reason = { id: string; code: string; text: string; outcome: string; result?: string | null; priority: number };
const SUGGESTED = ['Decline', 'Refer', 'Approve', 'Reject', 'Cancel', 'Pending'];
export const useReasons = (projectId?: string) => useQuery({ queryKey: ['reasons', projectId], queryFn: () => api.get<Reason[]>(`/platform/reasons?project_id=${projectId}`), enabled: !!projectId && !projectId.startsWith('_') });

type Row = { code: string; text: string; outcome: string; result: string; priority: string };
/** Columns code, text, outcome (final decision), result, priority: by header name when the first row has one, else in that order. */
function toRows(table: any[][]): Row[] {
  const cell = (v: any) => (v instanceof Date ? v.toISOString().slice(0, 10) : String(v ?? '').trim());
  const head = (table[0] || []).map(h => cell(h).toLowerCase());
  const find = (re: RegExp) => head.findIndex(h => re.test(h));
  const hasHead = find(/code/) >= 0;
  const res = find(/mcp|result|sent/);
  const out = head.findIndex((h, i) => i !== res && /outcome|final|decision/.test(h));
  const ix = hasHead ? { code: find(/code/), text: find(/text|description|reason|message/), outcome: out, result: res, priority: find(/priority|order|rank/) } : { code: 0, text: 1, outcome: 2, result: 4, priority: 3 };
  return (hasHead ? table.slice(1) : table).map(r => ({ code: cell(r[ix.code]), text: ix.text >= 0 ? cell(r[ix.text]) : '', outcome: ix.outcome >= 0 ? cell(r[ix.outcome]) : '', result: ix.result >= 0 ? cell(r[ix.result]) : '', priority: ix.priority >= 0 ? cell(r[ix.priority]) : '' }))
    .filter(r => r.code || r.text);
}

function ImportReasons({ projectId, have, onClose }: { projectId: string; have: Reason[]; onClose: () => void }) {
  const qc = useQueryClient();
  const [paste, setPaste] = useState('');
  const [rows, setRows] = useState<Row[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const read = async (src: File | string) => { setErr(null); try { const r = toRows(await readTable(src, /code/i)); if (!r.length) throw new Error('No rows found'); setRows(r); } catch (e: any) { setErr(String(e?.message || e)); } };
  const bad = (r: Row) => !r.code ? 'No code' : !r.text ? 'No text' : r.priority && !/^-?\d+$/.test(r.priority) ? 'Priority is not a whole number' : rows!.filter(x => x.code === r.code).length > 1 ? 'Code twice' : '';
  const ok = rows?.filter(r => !bad(r)) || [];
  const again = useSentAgain(projectId); const send = () => ok.map(r => ({ ...r, priority: r.priority === '' ? undefined : Number(r.priority) }));
  const go = useMutation({ meta: { silent: true }, mutationFn: () => api.post<{ created: number; updated: number; note?: string }>('/platform/reasons/bulk', { projectId, rows: send() }),
    onSuccess: r => { qc.invalidateQueries({ queryKey: ['reasons', projectId] }); afterSharedSave(qc, r); onClose(); } });
  const neu = ok.filter(r => !have.some(h => h.code === r.code)).length;
  return (
    <><Modal title="Import reasons" wide="xl" onClose={onClose} onSubmit={rows ? () => again.ask({ import: true, reasons: send() }, () => go.mutate(), 'Import anyway') : () => read(paste)}
      submitLabel={rows ? [neu ? `Add ${neu}` : '', ok.length - neu ? `update ${ok.length - neu}` : ''].filter(Boolean).join(', ').replace(/^u/, 'U') || 'Import' : 'Read rows'}
      submitDisabled={rows ? !ok.length || go.isPending || again.busy : !paste.trim()} error={err || (go.error ? String((go.error as any).message) : null)}>
      {!rows ? (
        <div className="grid gap-4">
          <DropZone accept=".xlsx,.csv,.tsv,.txt" onFile={read} label="Drop an .xlsx or .csv file with columns code, text, outcome, order, sent as" />
          <TextArea id="rc-paste" label="Or paste rows from Excel" rows={6} value={paste} onChange={setPaste} />
        </div>
      ) : (
        <div>
          <div className="text-[14px] text-[#525252] mb-2">{rows.length} row{rows.length === 1 ? '' : 's'} · {neu} new · {ok.length - neu} already in the list (updated){rows.length - ok.length ? ` · ${rows.length - ok.length} skipped` : ''} · <button className="text-[#0f62fe] hover:underline" onClick={() => setRows(null)}>Read again</button></div>
          <div className="max-h-[420px] overflow-auto border border-[#e0e0e0]">
            <Table head={['Code', 'Reason', 'Outcome', 'Sent as', 'Order', '']}>
              {rows.map((r, i) => <tr key={i}><Td mono>{r.code}</Td><Td className="!whitespace-normal">{r.text}</Td><Td>{r.outcome || 'Decline'}</Td><Td>{r.result || r.outcome || 'Decline'}</Td><Td>{r.priority || '100'}</Td>
                <Td className={bad(r) ? 'text-[#da1e28]' : 'text-[#525252]'}>{bad(r) || (have.some(h => h.code === r.code) ? 'Update' : 'New')}</Td></tr>)}
            </Table>
          </div>
        </div>
      )}
    </Modal>{again.dialog}</>
  );
}

/** Outcome: any text, with the usual ones offered. */
function OutcomeInput({ value, onChange, label = 'Outcome', placeholder = 'Decline' }: { value: string; onChange: (v: string) => void; label?: string; placeholder?: string }) {
  return (
    <div>
      <label className="block text-[12px] text-[#525252] mb-1.5">{label}</label>
      <ValueCombo className="w-full h-10 px-4 bg-[#f4f4f4] border-b border-[#8d8d8d] text-[14px] outline-none focus:outline focus:outline-2 focus:outline-[#0f62fe] focus:-outline-offset-2" placeholder={placeholder}
        block ariaLabel={label} value={value} values={SUGGESTED} onChange={onChange} />
    </div>
  );
}

export function ReasonCodes({ projectId, head }: { projectId: string; head?: (h: Pick<FrameHeadProps, 'primary' | 'actions' | 'more'>) => React.ReactNode }) {
  const qc = useQueryClient(); const mayEdit = useCan({ projectId })('data');
  const pickR = useSelection<string>();
  const { data: rows = [], isSuccess } = useReasons(projectId);
  const blank = { id: '', code: '', text: '', outcome: '', result: '', priority: '' };
  const [f, setF] = useState<any>(null);
  const [importing, setImporting] = useState(false);
  const askImport = useSearchParams()?.get('import') === '1';
  useEffect(() => { if (askImport) setImporting(true); }, [askImport]);
  const done = () => qc.invalidateQueries({ queryKey: ['reasons', projectId] });
  const again = useSentAgain(projectId); const sent = () => ({ id: f.id || undefined, code: f.code, text: f.text, outcome: f.outcome, result: f.result || null, priority: String(f.priority).trim() === '' ? undefined : Number(f.priority) });
  const save = useMutation({ meta: { silent: true }, mutationFn: () => api.post('/platform/reasons', { projectId, ...sent() }), onSuccess: r => { done(); afterSharedSave(qc, r); setF(null); } });
  const remove = useListRemove<Reason>({ queryKey: ['reasons', projectId], noun: 'reason code', name: r => r.code,
    remove: r => api.post(`/platform/reasons/${r.id}/remove`),
    restore: r => api.post('/platform/reasons', { projectId, code: r.code, text: r.text, outcome: r.outcome, result: r.result, priority: r.priority }) });
  const removeAll = (rs: Reason[], done?: () => void) => again.ask({ reasons: rs.map(r => ({ id: r.id, removed: true })) }, () => { rs.forEach(r => remove.request(r)); done?.(); }, 'Remove anyway');
  const edit = (r: Reason) => { save.reset(); setF({ ...r, result: r.result || '', priority: String(r.priority) }); };
  return (
    <div className="space-y-4">
      {head?.({ primary: mayEdit && <Btn onClick={() => { save.reset(); setF(blank); }}>Add reason</Btn>, actions: mayEdit && <Btn kind="tertiary" onClick={() => setImporting(true)}>Import Excel</Btn> })}
      {importing && mayEdit && <ImportReasons projectId={projectId} have={rows} onClose={() => setImporting(false)} />}
      {mayEdit && <BulkBar count={pickR.size} actions={[{ label: 'Remove selected', disabled: again.busy, onClick: () => removeAll(rows.filter(r => pickR.has(r.id)), pickR.clear) }]} onCancel={pickR.clear} />}
      <Table head={[...(mayEdit ? [''] : []), 'Reason', 'Outcome', { label: 'Order', right: true }, ...(mayEdit ? [''] : [])]} empty={rows.length ? undefined : isSuccess ? <Empty>No reasons yet</Empty> : null}>
        {rows.map(r => (
          <tr key={r.id} className={remove.isRemoved(r) ? 'text-[#8d8d8d] [&>td:not(:last-child)]:line-through' : mayEdit ? 'cursor-pointer hover:bg-[#f4f4f4]' : ''} onClick={() => mayEdit && !remove.isBusy(r) && edit(r)}>
            {mayEdit && <td data-cell="pick" className="w-10 px-4 h-11 border-b border-[#e0e0e0]"><SelectBox checked={pickR.has(r.id)} onChange={() => pickR.toggle(r.id)} label={`Select ${r.code}`} /></td>}
            <td data-cell="title" className="px-4 h-11 py-2 border-b border-[#e0e0e0] break-words">{r.text}<span className="block font-mono text-[12px] text-[#525252]">{r.code}</span></td>
            <Td className="!whitespace-normal">{r.outcome}{r.result && r.result !== r.outcome && <span className="block text-[13px] text-[#525252]">Sent as {r.result}</span>}</Td><Td className="text-right">{r.priority}</Td>
            {mayEdit && <Td className="whitespace-nowrap">{remove.isRemoved(r) ? <RemovedCell onUndo={() => remove.undo(r)} /> : <><button aria-label={`Edit ${((r as any).label || (r as any).name || (r as any).code || '')}`} className="h-8 px-3 text-[#0f62fe] hover:bg-[#e8e8e8] disabled:text-[#8d8d8d]" disabled={remove.isBusy(r)} onClick={e => { e.stopPropagation(); edit(r); }}>Edit</button><button aria-label={`Remove ${((r as any).label || (r as any).name || (r as any).code || '')}`} className="h-8 px-3 text-[#da1e28] hover:bg-[#fff1f1] disabled:text-[#8d8d8d]" disabled={remove.isBusy(r) || again.busy} onClick={e => { e.stopPropagation(); removeAll([r]); }}>Remove</button></>}</Td>}
          </tr>
        ))}
      </Table>
      {f && (
        <Modal title={f.id ? 'Edit reason' : 'Add reason'} onClose={() => setF(null)} onSubmit={() => again.ask({ reasons: [sent()] }, () => save.mutate())} submitLabel={f.id ? 'Save' : 'Add'}
          submitDisabled={!f.code.trim() || !f.text.trim() || save.isPending || again.busy || (String(f.priority).trim() !== '' && !/^-?\d+$/.test(String(f.priority).trim()))} error={save.error ? String((save.error as any).message) : null}>
          <div className="grid gap-4">
            <Input id="rc-code" label="Code" mono value={f.code} onChange={(v: string) => setF({ ...f, code: v })} placeholder="B001" />
            <Input id="rc-text" label="Reason text" value={f.text} onChange={(v: string) => setF({ ...f, text: v })} placeholder="Bankruptcy flag" />
            <OutcomeInput value={f.outcome} onChange={v => setF({ ...f, outcome: v })} />
            <details open={!!f.id}><summary className="h-8 leading-8 cursor-pointer text-[14px] text-[#0f62fe]">More options</summary><div className="grid gap-4 mt-2">
            <OutcomeInput label="Sent as (blank = as the outcome table says)" placeholder={f.outcome || 'Decline'} value={f.result} onChange={v => setF({ ...f, result: v })} />
            <div>
              <label htmlFor="rc-prio" className="block text-[12px] text-[#525252] mb-1.5">Order (1 = most important)</label>
              <input id="rc-prio" className="input w-full" inputMode="numeric" value={f.priority} placeholder="100" onFocus={e => e.currentTarget.select()} onChange={e => setF({ ...f, priority: e.target.value })} />
              {String(f.priority).trim() !== '' && !/^-?\d+$/.test(String(f.priority).trim()) && <div role="alert" className="mt-1 text-[13px] text-[#da1e28]">A whole number</div>}
            </div>
            </div></details>
          </div>
        </Modal>
      )}
      {remove.confirm}{again.dialog}
    </div>
  );
}
