'use client';
// Live settings: settings marked tunable can be changed on a live system by people who may tune them:
// change → impact (topic tests now and with the new values) → approval → effective at a date and time → audit.
import { NotPerformed } from '@/components/simulation/NotPerformed';
import { useState } from 'react';
import Link from 'next/link';
import { useParams, useRouter, useSearchParams } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { PageHead, Btn, Input, Modal, Table, TableBox, Td, fmtTime } from '@/components/pipeline/ui';
import { Empty, WorkArea } from '@/components/ui/frame';
import { settingSource, sourceText } from '@/lib/setting-source';
import { showValue } from '@/lib/product-test';
import { usePerms, useCan } from '@/lib/perms';
import { DateTimeField } from '@/components/ui/DateTimeField';

const key = (id: string, p: string) => `${id}|${p}`;
const stateOf = (r: any) => r.status === 'APPROVED' ? (r.snapshot?.applied ? `Live since ${fmtTime(r.snapshot.appliedAt)}` : `Approved · live at ${fmtTime(r.snapshot?.effectiveAt)}`) : r.status === 'PENDING' ? 'Waiting for approval' : r.status === 'REJECTED' ? 'Rejected' : 'Withdrawn';

const changesOf = (cs: any): string[] => (cs || []).map((c: any) => `${c.name}, ${c.product}: ${String(c.from ?? '—')} to ${String(c.to)}`);

export default function LiveParametersPage() {
  const { projectId } = useParams<{ projectId: string }>();
  const perms = usePerms(); const can = useCan({ projectId }); const mayPropose = (product: string) => can('live_params', 'propose', { product }); const qc = useQueryClient();
  const { data } = useQuery({ queryKey: ['live-params', projectId], queryFn: () => api.get<any>(`/platform/live-params?project_id=${projectId}`) });
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [when, setWhen] = useState('');
  const [note, setNote] = useState('');
  const [marking, setMarking] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const inv = () => qc.invalidateQueries({ queryKey: ['live-params', projectId] });

  const products: string[] = data?.products || [];
  const rows: any[] = data?.rows || [];
  const tunable = rows.filter(r => r.tunable);
  const changes = Object.entries(edits).map(([k, to]) => { const [settingId, product] = k.split('|'); return { settingId, product, to }; })
    .filter(c => { const r = rows.find(x => x.id === c.settingId); return r && String(r.values?.[c.product] ?? '') !== String(c.to).trim() && String(c.to).trim() !== ''; });

  const impact = useMutation({ meta: { silent: true }, mutationFn: () => api.post<any>('/platform/live-params/impact', { projectId, changes }) });
  const request = useMutation({ meta: { silent: true }, mutationFn: () => api.post('/platform/live-params/request', { projectId, changes, note, effectiveAt: when ? new Date(when).toISOString() : undefined }),
    onSuccess: () => { setMsg('Sent for approval'); setEdits({}); setNote(''); setWhen(''); impact.reset(); inv(); } });
  const mark = useMutation({ meta: { silent: true }, mutationFn: (v: { id: string; tunable: boolean }) => api.post('/platform/live-params/tunable', { projectId, ids: [v.id], tunable: v.tunable }), onSuccess: inv });

  const box = 'w-full h-10 px-3 bg-transparent text-[14px] text-right outline-none focus:outline focus:outline-2 focus:outline-[#0f62fe] focus:-outline-offset-2';
  const im = impact.data;

  const at = useSearchParams(); const router = useRouter(); const tab = ['requests', 'history'].includes(at?.get('tab') || '') ? at!.get('tab')! : 'values';
  const waiting = (data?.requests || []).filter((r: any) => r.status === 'PENDING').length;
  const proposes = tunable.length > 0 && products.some(p => mayPropose(p));
  const cell = 'px-4 h-10 text-left text-[14px] font-semibold whitespace-nowrap';
  const whatOf = (a: any): string => changesOf(a.details?.changes).join('; ') || (a.details?.ids || []).map((x: string) => rows.find(r => r.id === x)?.name).filter(Boolean).join(', ');
  /** who, when and through what the value came; the approval opens from it */
  const source = (r: any, p: string) => { const x = settingSource(r, p, { requests: data?.requests, history: data?.history }); if (!x) return null;
    const text = <><span className="block truncate">{sourceText(x)}</span><span className="block">{fmtTime(x.at)}</span></>; const full = `${sourceText(x)}${x.by && x.kind !== 'typed' ? `, asked by ${x.by}` : ''}, ${fmtTime(x.at)}`;
    return x.requestId ? <Link title={full} className="block text-[#0f62fe] hover:underline" href={`/p/${projectId}/approvals?review=${x.requestId}`}>{text}</Link> : <span title={full}>{text}</span>; };

  return (
    <div className="page-pad">
      <PageHead title="Live settings" status={data?.environment && <span className="text-[14px] text-[#525252]">{data.environment}</span>}
        tab={tab} onTab={k => router.replace(`/p/${projectId}/live-parameters${k === 'values' ? '' : `?tab=${k}`}`, { scroll: false })}
        tabs={[{ key: 'values', label: 'Values' }, { key: 'requests', label: 'Requests', count: waiting || undefined }, { key: 'history', label: 'History' }]}
        more={perms.admin ? [{ label: 'Choose live settings', onClick: () => setMarking(true) }] : undefined}
        primary={proposes && tab === 'values' && <Btn onClick={() => request.mutate()} disabled={!changes.length || request.isPending}>{request.isPending ? 'Sending' : 'Submit for approval'}</Btn>} />
      {msg && <div role="status" className="mb-3 text-[14px] text-[#198038]">{msg}</div>}

      {marking && (
        <Modal title="Choose live settings" wide onClose={() => setMarking(false)} onSubmit={() => setMarking(false)} submitLabel="Done" error={mark.error ? String((mark.error as any).message) : null}>
          <div className="grid gap-2 sm:grid-cols-2">
            {rows.map(r => <label key={r.id} className="flex items-center gap-2 text-[14px] cursor-pointer"><input type="checkbox" className="h-4 w-4 accent-[#161616]" checked={!!r.tunable} onChange={e => mark.mutate({ id: r.id, tunable: e.target.checked })} />{r.name}</label>)}
            {!rows.length && <div className="text-[14px] text-[#525252]">No settings yet. <Link className="text-[#0f62fe] hover:underline" href={`/p/${projectId}/product-settings`}>Open product settings</Link></div>}
          </div>
        </Modal>
      )}

      {tab === 'values' && <WorkArea width={400} asideTitle={`${changes.length} change${changes.length === 1 ? '' : 's'}`} aside={changes.length > 0 && (
        <div className="space-y-4 text-[14px]">
          <ul className="m-0 p-0 list-none">{changes.map(c => { const r = rows.find(x => x.id === c.settingId); return <li key={key(c.settingId, c.product)} className="py-2 border-b border-[#e0e0e0]">{r?.name}, {c.product}<div className="tabular-nums"><span className="text-[#525252]">{String(r?.values?.[c.product] ?? '—')} to</span> {c.to}</div></li>; })}</ul>
          <div><label htmlFor="lp-when" className="block text-[12px] text-[#525252] mb-1.5">Live from (empty: as soon as it is approved)</label><DateTimeField id="lp-when" value={when} onChange={setWhen} /></div>
          <Input id="lp-note" label="Why" value={note} onChange={setNote} />
          <div className="flex gap-2"><Btn kind="tertiary" onClick={() => impact.mutate()} disabled={impact.isPending}>{impact.isPending ? 'Running the cases' : 'See the effect'}</Btn>
            <Btn kind="ghost" onClick={() => { setEdits({}); impact.reset(); }}>Discard</Btn></div>
          {(impact.error || request.error) && <div className="text-[#da1e28]">{String(((impact.error || request.error) as any).message)}</div>}
          {im && <div>
            <NotPerformed of={im.notPerformed} className="mb-2" />
            <div className="mb-2">{im.topics.length ? `${im.regressions} case${im.regressions === 1 ? '' : 's'} that pass${im.regressions === 1 ? 'es' : ''} now would fail` : 'No case of a product reads these values'}</div>
            {im.topics.map((t: any) => (
              <div key={t.topic} className="mb-3">
                <div className="font-semibold">{t.topic}{t.product && t.product !== t.topic ? ` · ${t.product}` : ''}: {t.passedBefore} to {t.passedAfter} of {t.total} pass</div>
                {t.changed.map((c: any) => <div key={c.name} className="text-[13px] break-words"><span className={c.before && !c.after ? 'text-[#da1e28]' : ''}>{c.name}</span> · {showValue(c.resultBefore)} to {showValue(c.resultAfter)}</div>)}
              </div>))}
          </div>}
        </div>)}>
        <div className="list-box">
          <TableBox label="Live settings"><table className="w-full border-collapse text-[14px]">
            <thead><tr><th className={`${cell} min-w-[200px]`}>Setting</th>{products.map(p => <th key={p} className={`${cell} !text-right min-w-[160px]`}>{p}</th>)}</tr></thead>
            <tbody>
              {tunable.map(r => (
                <tr key={r.id} className="border-b border-[#e0e0e0] align-top">
                  <td className="px-4 py-2.5">{r.name}</td>
                  {products.map(p => { const k = key(r.id, p); const now = r.values?.[p]; const v = edits[k] ?? (now ?? ''); const changed = k in edits && String(edits[k]) !== String(now ?? '');
                    return <td key={p} className={`p-0 text-right tabular-nums max-w-[220px] ${changed ? 'bg-[#edf5ff]' : ''}`}>{mayPropose(p)
                      ? <input aria-label={`${r.name} ${p}`} className={box} placeholder="—" value={String(v)} onChange={e => { setMsg(null); setEdits({ ...edits, [k]: e.target.value }); }} />
                      : <div className="px-3 h-10 flex items-center justify-end">{String(now ?? '—')}</div>}<div className="px-3 pb-2 -mt-1 text-[12px] leading-4 text-[#525252]">{source(r, p)}</div></td>; })}
                </tr>
              ))}
            </tbody>
          </table></TableBox>
          {data && !tunable.length && <Empty action={rows.length ? perms.admin && <Btn kind="tertiary" onClick={() => setMarking(true)}>Choose live settings</Btn> : <Link className="h-9 rounded px-3.5 inline-flex items-center text-[13px] whitespace-nowrap border border-[#c6c6c6] bg-white text-[#0f62fe] hover:bg-[#f4f4f4] hover:no-underline" href={`/p/${projectId}/product-settings`}>Open product settings</Link>}>{rows.length ? 'No live settings yet' : 'No settings yet'}</Empty>}
        </div>
      </WorkArea>}

      {tab === 'requests' && <Table head={['Change', 'Asked by', 'Approved by', 'State']} empty={data && !data.requests?.length ? <Empty>No requests yet</Empty> : null}>
        {(data?.requests || []).map((r: any) => (
          <tr key={r.id}>
            <Td className="max-w-[460px] py-2"><div className="truncate" title={changesOf(r.snapshot?.changes).join('\n')}>{changesOf(r.snapshot?.changes).join(' · ')}</div>{r.note && <div className="truncate text-[13px] text-[#525252]" title={r.note}>{r.note}</div>}</Td>
            <Td>{r.submittedBy}<div className="text-[12px] text-[#525252]">{fmtTime(r.createdAt)}</div></Td>
            <Td>{r.reviewedBy || '—'}</Td>
            <Td>{stateOf(r)}<div><Link className="text-[13px] text-[#0f62fe] hover:underline" href={`/p/${projectId}/approvals?review=${r.id}`}>{r.status === 'PENDING' && can('live_params', 'approve') ? 'Review' : 'Open request'}</Link></div></Td>
          </tr>))}
      </Table>}

      {tab === 'history' && <Table head={[{ label: 'When', width: '180px' }, { label: 'What', width: '160px' }, 'Change', 'By']} empty={data && !data.audit?.length ? <Empty>Nothing has changed yet</Empty> : null}>
        {(data?.audit || []).map((a: any, i: number) => <tr key={i}><Td>{fmtTime(a.at)}</Td><Td>{a.action === 'live_param.apply' ? 'Went live' : a.action === 'live_param.request' ? 'Asked for' : a.action === 'live_param.tunable' ? (a.details?.tunable ? 'Made a live setting' : 'No longer a live setting') : 'Changed'}</Td>
          <Td className="max-w-[460px]"><div className="truncate" title={whatOf(a)}>{whatOf(a)}</div></Td><Td>{a.by || a.details?.approvedBy || ''}</Td></tr>)}
      </Table>}
    </div>
  );
}
