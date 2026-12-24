'use client';
// Segments of a project: the list on the Data page, their figures in a simulation and in the live decisions, and a data set as a sample of one.
import { useMemo, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { appLocale } from '@/lib/locale';
import { toastChanged } from '@/lib/listRemove';
import { useCan } from '@/lib/perms';
import { conditionWords, draftOf, OPS, rulesOf, sampleSaid, takes, useSegments, withOp, type Draft, type Segment } from '@/lib/segments';
import { useTerms } from '@/lib/terms';
import { Dropdown } from '@/components/pipeline/Dropdown';
import { Btn, fmtTime, Input, Modal, Notice, Panel, Table, Td, TextArea } from '@/components/pipeline/ui';
import { ValueCombo } from '@/components/rule/ValueCombo';
import { n0, pc } from '@/components/simulation/figures';
import { Empty, OverflowMenu, type FrameHeadProps } from '@/components/ui/frame';

const lbl = 'block text-[12px] text-[#525252] mb-1.5';
const words = (e: unknown) => (e ? String((e as Error).message || e) : null);

// ---------------------------------------------------------------- the list
export function SegmentList({ projectId, head }: { projectId: string; head: (h: Pick<FrameHeadProps, 'primary'>) => React.ReactNode }) {
  const qc = useQueryClient(); const mayEdit = useCan({ projectId })('data'); const { data: rows = [], isSuccess, error } = useSegments(projectId); const { label } = useTerms(projectId);
  const [open, setOpen] = useState<{ edit?: Segment; remove?: Segment } | null>(null); const again = () => { qc.invalidateQueries({ queryKey: ['segments', projectId] }); setOpen(null); };
  const remove = useMutation({ meta: { silent: true }, mutationFn: (s: Segment) => api.del(`/platform/segments/${s.id}`), onSuccess: (_, s) => { toastChanged(`Deleted ${s.name}`); again(); } });
  return (
    <div className="space-y-4">
      {head({ primary: mayEdit && <Btn onClick={() => setOpen({})}>Add segment</Btn> })}
      {error && <Notice kind="error">{words(error)}</Notice>}
      <Table head={[{ label: 'Name', width: '30%' }, 'Condition', { label: 'Changed', width: '170px' }, ...(mayEdit ? [{ label: '', width: '56px' }] : [])]} empty={rows.length ? undefined : isSuccess ? <Empty>No segments yet</Empty> : null}>
        {rows.map(s => (
          <tr key={s.id}>
            <Td className="!whitespace-normal break-words">{mayEdit ? <button type="button" className="text-left text-[#0f62fe] hover:underline" onClick={() => setOpen({ edit: s })}>{s.name}</button> : s.name}</Td>
            <Td className="!whitespace-normal break-words">{conditionWords(s.rules, label)}</Td><Td>{s.updatedAt ? fmtTime(s.updatedAt) : ''}</Td>
            {mayEdit && <Td className="!px-2"><OverflowMenu small label={`More for ${s.name}`} items={[{ label: 'Edit', onClick: () => setOpen({ edit: s }) }, { label: 'Delete', danger: true, onClick: () => { remove.reset(); setOpen({ remove: s }); } }]} /></Td>}
          </tr>))}
      </Table>
      {open && !open.remove && <SegmentForm projectId={projectId} segment={open.edit} onClose={() => setOpen(null)} onSaved={again} />}
      {open?.remove && <Modal title={`Delete ${open.remove.name}?`} danger submitLabel="Delete" submitDisabled={remove.isPending} error={words(remove.error)} onClose={() => setOpen(null)} onSubmit={() => remove.mutate(open.remove!)} />}
    </div>
  );
}

function SegmentForm({ projectId, segment, onClose, onSaved }: { projectId: string; segment?: Segment; onClose: () => void; onSaved: () => void }) {
  const { terms, label } = useTerms(projectId); const [name, setName] = useState(segment?.name ?? ''); const [drafts, setDrafts] = useState<Draft[]>(() => (segment ? segment.rules.map(draftOf) : [draftOf()]));
  // a field is picked by its name; two of one name say which field they are, and a field without a name can be typed
  const names = useMemo(() => {
    const paths = terms.filter(t => !t.derived && !t.aggregate && !/[[\]@]/.test(t.path)).map(t => t.path); const times = new Map<string, number>(); for (const p of paths) times.set(label(p), (times.get(label(p)) || 0) + 1);
    return new Map(paths.map(p => [p, times.get(label(p))! > 1 ? `${label(p)} (${p})` : label(p)]));
  }, [terms]); // eslint-disable-line react-hooks/exhaustive-deps
  const pathOf = (shown: string) => Array.from(names.entries()).find(([, n]) => n === shown)?.[0] ?? shown; const rules = rulesOf(drafts, segment?.rules);
  const save = useMutation({ meta: { silent: true }, mutationFn: () => (segment ? api.patch(`/platform/segments/${segment.id}`, { name: name.trim(), rules }) : api.post('/platform/segments', { projectId, name: name.trim(), rules })), onSuccess: () => { toastChanged(`Saved ${name.trim()}`); onSaved(); } });
  const set = (i: number, x: Partial<Draft>) => setDrafts(ds => ds.map((d, k) => (k === i ? { ...d, ...x } : d)));
  return (
    <Modal title={segment ? segment.name : 'Add segment'} wide submitLabel="Save" submitDisabled={!name.trim() || !rules || save.isPending} error={words(save.error)} onClose={onClose} onSubmit={() => save.mutate()}>
      <Input id="sg-name" label="Name" value={name} onChange={setName} autoFocus />
      {drafts.map((d, i) => { const kind = takes(d.op); const box = (at: 'a' | 'b', says: string) => <Input id={`sg-${at}-${i}`} label={says} value={d[at]} onChange={(v: string) => set(i, at === 'a' ? { a: v } : { b: v })} />; return (
        <fieldset key={i} className="m-0 p-0 border-0"><legend className="sr-only">Condition {i + 1}</legend>
          <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_170px_minmax(0,1fr)_auto] items-end">
            <div><label htmlFor={`sg-field-${i}`} className={lbl}>Field</label><ValueCombo id={`sg-field-${i}`} block className="input w-full" placeholder="Choose a field" value={names.get(d.field) ?? d.field} values={Array.from(names.values())} onChange={v => set(i, { field: pathOf(v) })} /></div>
            <div><label htmlFor={`sg-op-${i}`} className={lbl}>Condition</label><Dropdown id={`sg-op-${i}`} value={d.op} options={OPS} onChange={op => set(i, withOp(d, op))} /></div>
            {kind === 'none' ? <span /> : kind === 'two' ? <div className="grid grid-cols-2 gap-2">{box('a', 'From')}{box('b', 'Up to')}</div> : kind === 'list' ? <TextArea id={`sg-a-${i}`} label="Values, one on each line" mono={false} rows={3} value={d.a} onChange={(a: string) => set(i, { a })} /> : box('a', 'Value')}
            <Btn kind="ghost" type="button" disabled={drafts.length < 2} onClick={() => setDrafts(ds => ds.filter((_, k) => k !== i))}>Remove</Btn>
          </div></fieldset>); })}
      {drafts.length < 20 && <Btn kind="tertiary" type="button" onClick={() => setDrafts(ds => [...ds, draftOf()])}>Add condition</Btn>}
    </Modal>
  );
}

// ---------------------------------------------------------------- figures
/** A run by the segments it was started with: for each version how many are approved and the average limit. */
export function RunSegments({ run }: { run: any }) {
  const named: any[] = (run.summary?.segments || []).filter((s: any) => s.name && s.field.startsWith('segment:')); if (!named.length) return null;
  const vs: string[] = (run.summary.versions || []).map((v: any) => String(v.label)), limit = !!run.lineField;
  return (
    <Panel title="Segments">
      <Table search={false} head={['Segment', { label: 'Rows', right: true }, ...vs.flatMap(v => [{ label: `${v}: approval rate`, right: true }, ...(limit ? [{ label: `${v}: average limit`, right: true }] : [])])]}>
        {named.flatMap(s => (s.few ? [<tr key={s.field}><Td>{s.name}</Td><Td className="text-right">Too few to show</Td>{vs.flatMap((_, i) => [<Td key={`r${i}`} />, ...(limit ? [<Td key={`l${i}`} />] : [])])}</tr>]
          : s.rows.map((r: any) => <tr key={`${s.field}|${r.value}`}><Td className="!whitespace-normal break-words">{r.value === s.name ? s.name : `Not in ${s.name}`}</Td><Td className="text-right">{n0(r.n)}</Td>
            {vs.flatMap((_, i) => [<Td key={`r${i}`} className="text-right">{pc(r.rates?.[i])}</Td>, ...(limit ? [<Td key={`l${i}`} className="text-right">{n0(r.avgLines?.[i])}</Td>] : [])])}</tr>)))}
      </Table>
    </Panel>
  );
}
/** The live decisions of a period by the segments of the project, beside the period before. */
export function LiveSegments({ rows }: { rows?: any[] }) {
  if (!rows?.length) return null; const since = (s: string) => new Date(s).toLocaleString(appLocale(), { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  return (
    <div className="mt-6"><h2 className="text-[16px] mb-2">Segments</h2>
      <Table search={false} head={['Segment', ...['Decisions', 'Share', 'Share before', 'Approval rate', 'Approval rate before', 'Average limit'].map(label => ({ label, right: true }))]}>
        {rows.map(s => { const note = s.few ? 'Too few to show' : s.n === null ? 'Not counted yet' : s.since ? `Since ${since(s.since)}` : ''; return (
          <tr key={s.id}><Td className="!whitespace-normal py-2 leading-5 break-words">{s.name}{note && <div className="text-[12.5px] leading-[18px] text-[#525252]">{note}</div>}</Td>
            {[n0(s.n), pc(s.share), pc(s.base?.share), pc(s.approvalRate), pc(s.base?.approvalRate), n0(s.avgLimit)].map((x, i) => <Td key={i} className="text-right">{x}</Td>)}</tr>); })}
      </Table></div>
  );
}

// ---------------------------------------------------------------- a sample
/** A data set of its own with rows of this one, or of a file that was uploaded for a run. */
export function TakeSample({ projectId, from, onClose }: { projectId: string; from: { dataset: string } | { fileId: string }; onClose: () => void }) {
  const qc = useQueryClient(); const { data: segments = [] } = useSegments(projectId); const [f, setF] = useState({ name: '', segment: '', rows: '5000', pick: 'random' }); const set = (x: Partial<typeof f>) => setF(o => ({ ...o, ...x }));
  const save = useMutation({ meta: { silent: true }, mutationFn: () => api.post<any>('/platform/segments/sample', { projectId, ...from, name: f.name.trim(), segment: f.segment || undefined, rows: f.rows.replace(/[,\s]/g, ''), pick: f.pick }),
    onSuccess: r => { qc.invalidateQueries({ queryKey: ['data-sets', projectId] }); qc.invalidateQueries({ queryKey: ['sim-options'] }); toastChanged(sampleSaid(r), { href: `/p/${projectId}/data-sets/${r.id}`, label: 'Open' }); onClose(); } });
  return (
    <Modal title="Take a sample" onClose={onClose} onSubmit={() => save.mutate()} submitDisabled={save.isPending || !f.name.trim()} error={words(save.error)}>
      <Input id="ts-name" label="Name" value={f.name} onChange={(name: string) => set({ name })} autoFocus />
      <div><label htmlFor="ts-segment" className={lbl}>Segment</label><Dropdown id="ts-segment" value={f.segment} options={[{ value: '', label: 'All rows' }, ...segments.map(s => ({ value: s.id, label: s.name }))]} onChange={segment => set({ segment })} /></div>
      <div className="grid grid-cols-2 gap-4">
        <Input id="ts-rows" label="Most rows" value={f.rows} onChange={(rows: string) => set({ rows })} />
        <div><label htmlFor="ts-pick" className={lbl}>Which</label><Dropdown id="ts-pick" value={f.pick} options={[{ value: 'random', label: 'Random' }, { value: 'first', label: 'First' }]} onChange={pick => set({ pick })} /></div>
      </div>
    </Modal>
  );
}
