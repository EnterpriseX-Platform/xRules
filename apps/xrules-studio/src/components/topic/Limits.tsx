'use client';
// Limits: what every decision of a product, or of all products of the project, must keep. A change counts once somebody approved it.
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, tenantApi } from '@/lib/api';
import { Btn, Input, Modal, Notice, Table, Td, TextArea } from '@/components/pipeline/ui';
import { Dropdown } from '@/components/pipeline/Dropdown';
import { DateTimeField } from '@/components/ui/DateTimeField';
import { Empty, OverflowMenu, Status } from '@/components/ui/frame';
import { afterGoLive } from '@/lib/after-live';
import { contentOf, effectWords, limitActs, limitName, limitTone, localTime, triedWords, type LimitRow, type Tried } from '@/lib/limits';
import { toastChanged } from '@/lib/listRemove';
import { useCan } from '@/lib/perms';

type Open = { kind: 'form'; limit?: LimitRow } | { kind: 'send' | 'end'; limit: LimitRow };
const EFFECTS = [{ value: 'record', label: 'Record it' }, { value: 'enforce', label: 'Change the decision' }];

export function Limits({ projectId }: { projectId: string }) {
  const qc = useQueryClient(); const can = useCan({ projectId }); const [open, setOpen] = useState<Open | null>(null); const [err, setErr] = useState<string | null>(null);
  const { data, error } = useQuery({ queryKey: ['limits', projectId], queryFn: () => api.get<{ rows: LimitRow[] }>(`/limits?project_id=${projectId}`) });
  const { data: topics = [] } = useQuery({ queryKey: ['topics', projectId], queryFn: () => api.get<any[]>(`/platform/topics?project_id=${projectId}`) });
  const { data: tenant } = useQuery({ queryKey: ['tenant'], queryFn: tenantApi.current, staleTime: 60_000 }); const asks = (tenant as any)?.requireApproval !== false;
  const mine = (topics as any[]).filter(t => can('products', 'edit', { product: t.product, topicId: t.id })); const everywhere = can('products') && mine.length === (topics as any[]).length;
  const places = [...(everywhere ? [{ value: '', label: 'All products' }] : []), ...mine.map(t => ({ value: String(t.id), label: String(t.product || t.name) }))];
  const again = () => { setOpen(null); setErr(null); afterGoLive(qc, projectId); };
  const act = useMutation({ meta: { silent: true }, mutationFn: (x: { run: () => Promise<any>; said: (r: any) => string }) => x.run().then(r => toastChanged(x.said(r), r?.reviewId ? { href: `/p/${projectId}/approvals?review=${r.reviewId}`, label: 'Open' } : undefined)), onSuccess: again, onError: (e: any) => setErr(e?.message || "Couldn't save") });
  const send = (l: LimitRow, note?: string) => act.mutate({ run: () => api.post(`/limits/${l.id}/submit`, note ? { note } : {}), said: r => (r?.reviewId ? `Sent ${limitName(l)} for approval` : `${limitName(l)} is live`) });
  const end = (l: LimitRow) => act.mutate({ run: () => api.del(`/limits/${l.id}`), said: r => (r?.removed ? `Removed ${limitName(l)}` : r?.reviewId ? `Sent the end of ${limitName(l)} for approval` : `Ended ${limitName(l)}`) });
  const discard = (l: LimitRow) => act.mutate({ run: () => api.post(`/limits/${l.id}/discard`), said: () => `Took back the change of ${limitName(l)}` });
  const show = (x: Open) => { setErr(null); setOpen(x); }; const add = places.length > 0 && <Btn onClick={() => show({ kind: 'form' })}>Add a limit</Btn>;
  if (error) return <Notice kind="error">{(error as Error).message}</Notice>;
  if (!data) return <div className="h-40 bg-white" aria-busy="true" />;
  return (
    <>
      {data.rows.length > 0 && add && <div className="mb-3 flex justify-end">{add}</div>}
      {err && !open && <div role="alert" className="mb-3 text-[14px] text-[#da1e28]">{err}</div>}
      <Table search={false} head={['Limit', 'Product', 'When it is broken', 'State', { label: '', width: '48px' }]} empty={data.rows.length ? null : <Empty action={add || undefined}>No limits yet</Empty>}>
        {data.rows.map(l => { const c = contentOf(l), may = limitActs(l); return (
          <tr key={l.id}>
            <Td className="!whitespace-normal py-2 leading-5">{may.edit ? <button type="button" className="text-left text-[#0f62fe] hover:underline break-words" onClick={() => show({ kind: 'form', limit: l })}>{c.name}</button> : c.name}
              <div className="font-mono text-[13px] text-[#525252] break-words">{c.when}</div></Td>
            <Td className="!whitespace-normal">{l.product || 'All products'}</Td>
            <Td className="!whitespace-normal">{effectWords(c)}</Td>
            <Td><Status tone={limitTone(l.state)}>{l.state}</Status></Td>
            <Td className="!px-2"><OverflowMenu small label={`More for ${c.name}`} items={[
              { label: 'Edit', hidden: !may.edit, onClick: () => show({ kind: 'form', limit: l }) }, { label: asks ? 'Send for approval' : 'Put live', hidden: !may.send, disabled: act.isPending, onClick: () => (asks ? show({ kind: 'send', limit: l }) : send(l)) },
              { label: 'Take back the change', hidden: !may.discard, disabled: act.isPending, onClick: () => discard(l) }, { label: 'Open the request', hidden: !l.reviewId, href: `/p/${projectId}/approvals?review=${l.reviewId}` },
              { label: may.end || '', hidden: !may.end, danger: true, onClick: () => show({ kind: 'end', limit: l }) }]} /></Td>
          </tr>); })}
      </Table>
      {open?.kind === 'form' && <LimitForm key={open.limit?.id || 'new'} projectId={projectId} limit={open.limit} places={places} onClose={() => setOpen(null)} onSaved={again} />}
      {open?.kind === 'send' && <SendLimit limit={open.limit} busy={act.isPending} error={err} onClose={() => setOpen(null)} onSend={note => send(open.limit, note)} />}
      {open?.kind === 'end' && <Modal title={`${limitActs(open.limit).end || 'End'} ${limitName(open.limit)}?`} danger submitLabel={limitActs(open.limit).end || 'End'} submitDisabled={act.isPending} error={err} onClose={() => setOpen(null)} onSubmit={() => end(open.limit)} />}
    </>
  );
}

function SendLimit({ limit, busy, error, onClose, onSend }: { limit: LimitRow; busy: boolean; error: string | null; onClose: () => void; onSend: (note: string) => void }) {
  const [why, setWhy] = useState('');
  return <Modal title={`Send ${limitName(limit)} for approval`} submitLabel="Send for approval" submitDisabled={busy} error={error} onClose={onClose} onSubmit={() => onSend(why.trim())}><TextArea id="lim-why" label="Why" mono={false} rows={4} value={why} onChange={setWhy} /></Modal>;
}

function LimitForm({ projectId, limit, places, onClose, onSaved }: { projectId: string; limit?: LimitRow; places: { value: string; label: string }[]; onClose: () => void; onSaved: () => void }) {
  const was = limit ? contentOf(limit) : null; const [place, setPlace] = useState(limit ? limit.topicId || '' : places[0]?.value || '');
  const [f, setF] = useState({ name: was?.name || '', when: was?.when || '', effect: (was?.effect || 'record') as 'record' | 'enforce', reasonCode: was?.reason?.code || '', startsAt: localTime(was?.startsAt) }); const [noStart, setNoStart] = useState(false); const [err, setErr] = useState<string | null>(null);
  const { data: reasons = [] } = useQuery({ queryKey: ['reasons', projectId], queryFn: () => api.get<any[]>(`/platform/reasons?project_id=${projectId}`) });
  const failed = (e: any) => setErr(e?.message || "Couldn't save");
  // a start nobody touched goes back as it was, to the second
  const start = f.startsAt === localTime(was?.startsAt) ? was?.startsAt ?? null : f.startsAt ? new Date(f.startsAt).toISOString() : null;
  const body = { when: f.when, effect: f.effect, reasonCode: f.effect === 'enforce' ? f.reasonCode : null };
  const save = useMutation({ meta: { silent: true }, mutationFn: () => (limit ? api.patch<any>(`/limits/${limit.id}`, { ...body, name: f.name, startsAt: start }) : api.post<any>('/limits', { ...body, projectId, topicId: place || null, name: f.name, startsAt: start })),
    onSuccess: r => { toastChanged([`Saved ${f.name.trim()}`, ...(r?.warnings || [])].join(' · ')); onSaved(); }, onError: failed });
  const tried = useMutation({ meta: { silent: true }, mutationFn: () => api.post<Tried>('/limits/try', { ...body, projectId: limit?.projectId || projectId, topicId: place || null }), onMutate: () => setErr(null), onError: failed });
  const set = (x: Partial<typeof f>) => { setF(o => ({ ...o, ...x })); tried.reset(); };
  const field = (id: string, label: string, box: React.ReactNode) => <div><label htmlFor={id} className="block text-[12px] text-[#525252] mb-1.5">{label}</label>{box}</div>;
  return (
    <Modal title={limit ? limitName(limit) : 'Add a limit'} submitLabel="Save" submitDisabled={!f.name.trim() || !f.when.trim() || noStart || save.isPending} error={err} onClose={onClose} onSubmit={() => { setErr(null); save.mutate(); }}>
      <Input id="lim-name" label="Name" value={f.name} onChange={(name: string) => set({ name })} />
      {field('lim-place', 'Product', limit ? <div id="lim-place">{limit.product || 'All products'}</div> : <Dropdown id="lim-place" value={place} onChange={v => { setPlace(v); tried.reset(); }} options={places} />)}
      <TextArea id="lim-when" label="Broken when" rows={3} value={f.when} onChange={(when: string) => set({ when })} />
      {field('lim-effect', 'When it is broken', <Dropdown id="lim-effect" value={f.effect} onChange={v => set({ effect: v as 'record' | 'enforce' })} options={EFFECTS} />)}
      {f.effect === 'enforce' && field('lim-reason', 'Reason', <Dropdown id="lim-reason" value={f.reasonCode} onChange={reasonCode => set({ reasonCode })} placeholder="Choose a reason" options={(reasons as any[]).map(r => ({ value: r.code, label: `${r.code} · ${r.text}`, hint: r.outcome }))} />)}
      {field('lim-start', 'Starts', <DateTimeField id="lim-start" value={f.startsAt} onChange={startsAt => set({ startsAt })} onBad={setNoStart} />)}
      <Btn kind="tertiary" type="button" disabled={!f.when.trim() || tried.isPending} onClick={() => tried.mutate()}>Try on live decisions</Btn>
      {tried.data && <div role="status" className="space-y-1"><div>{triedWords(tried.data, f.effect)}</div>{(tried.data.warnings || []).map(w => <div key={w} className="text-[#8a3800] break-words">{w}</div>)}</div>}
    </Modal>
  );
}
