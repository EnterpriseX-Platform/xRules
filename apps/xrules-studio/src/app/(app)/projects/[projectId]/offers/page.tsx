'use client';
// Next best offer: an offer set filters offers by eligibility, scores each (propensity × value − cost + lever) and
// keeps the top N within the contact limits. Try it on a customer, see every offer with its reasons, and report outcomes.
import { useState } from 'react';
import Link from 'next/link';
import { useParams, useSearchParams } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { Btn, Notice, PageHead, Table, Td, TextArea, fmtTime } from '@/components/pipeline/ui';
import { LifecycleBar } from '@/components/ui/Lifecycle';

const pc = (x?: number | null) => (x == null ? '—' : `${(x * 100).toFixed(1)}%`);
const n2 = (x?: number | null) => (x == null ? '—' : (Math.round(x * 100) / 100).toLocaleString('en-US'));

export default function OffersPage() {
  const { projectId } = useParams<{ projectId: string }>();
  const search = useSearchParams(); const qc = useQueryClient();
  const { data: list = [] } = useQuery({ queryKey: ['offer-sets', projectId], queryFn: () => api.get<any[]>(`/adaptive/offer-sets?project_id=${projectId}`) });
  const [sel, setSel] = useState(search.get('id') || '');
  const id = sel || (list as any[])[0]?.id || '';
  const { data: set, error: loadErr } = useQuery({ queryKey: ['offer-set', id], queryFn: () => api.get<any>(`/adaptive/offer-sets/${id}`), enabled: !!id });
  const [input, setInput] = useState('{\n  "customerId": "C-000123"\n}');
  const run = useMutation({ mutationFn: (record: boolean) => api.post<any>(`/adaptive/offer-sets/${id}/decide`, { input: JSON.parse(input), record }), onSuccess: () => qc.invalidateQueries({ queryKey: ['offer-set', id] }) });
  const report = useMutation({ mutationFn: (b: { decisionId: string; outcome: string; offer?: string }) => api.post<any>(`/adaptive/outcomes`, b), onSuccess: () => { qc.invalidateQueries({ queryKey: ['offer-set', id] }); qc.invalidateQueries({ queryKey: ['adaptive'] }); } });
  const err = (loadErr || run.error || report.error) as any;
  const d = run.data;

  return (
    <div className="page-pad max-w-[1280px]">
      <PageHead title={set ? `Next best offer · ${set.name}` : 'Next best offer'}
        primary={set ? <Btn disabled={run.isPending} onClick={() => run.mutate(true)}>Test</Btn> : undefined}
        lifecycle={set ? <LifecycleBar stage={set.offers.every((o: any) => !o.modelId || o.live) ? 'Live' : 'Waiting approval'} waitingOn={set.offers.every((o: any) => !o.modelId || o.live) ? undefined : 'Model Validation'} /> : undefined} />
      {err && <div className="mb-4"><Notice kind="error">{String(err.message || err)}</Notice></div>}
      {!(list as any[]).length && <div className="bg-white px-4 py-6 text-[14px] text-[#525252]">No offer sets in this project yet</div>}
      <div className="grid gap-4 lg:grid-cols-[280px_1fr] items-start">
        <div className="bg-white">
          {(list as any[]).map((x: any) => (
            <button key={x.id} type="button" onClick={() => { setSel(x.id); run.reset(); }} className={`block w-full text-left px-4 py-3 border-l-2 ${x.id === id ? 'border-[#0f62fe] bg-[#e8e8e8]' : 'border-transparent hover:bg-[#f4f4f4]'}`}>
              <div className="text-[14px]">{x.name}</div>
              <div className="text-[12px] text-[#525252]">{x.offers} offers · top {x.topN}</div>
            </button>
          ))}
        </div>

        {set && <div className="space-y-4 min-w-0">
          <div className="bg-white">
            <div className="h-12 px-4 flex items-center justify-between border-b border-[#e0e0e0]">
              <div className="text-[16px]">{set.name}</div>
              <div className="text-[13px] text-[#525252]">Top {set.topN} · at most {set.contact.maxOffers ?? '—'} contacts in {set.contact.days ?? 30} days · same offer again after {set.contact.cooldownDays ?? '—'} days · customer key <span className="font-mono">{set.keyPath}</span></div>
            </div>
            <Table head={['Offer', 'Eligible when', 'Value', 'Cost', 'Lever', 'Propensity from']}>
              {set.offers.map((o: any) => (
                <tr key={o.code}>
                  <Td>{o.name || o.code}</Td><Td mono className="whitespace-normal">{o.eligibility || '—'}</Td><Td mono>{String(o.value ?? 0)}</Td><Td mono>{String(o.cost ?? 0)}</Td><Td mono>{String(o.lever ?? 0)}</Td>
                  <Td>{o.modelId ? <Link className="text-[#0f62fe] hover:underline" href={`/p/${projectId}/adaptive?id=${o.modelId}`}>{o.model}</Link> : '—'}</Td>
                </tr>
              ))}
            </Table>
          </div>

          <div className="bg-white p-4">
            <div className="text-[16px] mb-3">Test on a customer</div>
            <div className="grid md:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)] gap-4">
              <div>
                <TextArea id="nbo-in" label="Customer data" value={input} onChange={setInput} rows={14} />
                <div className="flex gap-2 mt-2">
                  <Btn kind="tertiary" disabled={run.isPending} onClick={() => run.mutate(true)}>Test</Btn>
                  <Btn kind="ghost" disabled={run.isPending} onClick={() => run.mutate(false)}>Test without counting a contact</Btn>
                </div>
              </div>
              <div className="min-w-0">
                {d && <>
                  <div className="text-[14px] mb-2">{d.decisionId ? <>Decision <span className="font-mono">{d.decisionId}</span></> : 'Not counted as a contact'} · {d.offers.length} offered</div>
                  <div className="border border-[#e0e0e0]">
                    {d.ranked.map((o: any) => (
                      <div key={o.offer} className={`px-4 py-3 border-b border-[#e0e0e0] ${o.presented ? 'border-l-[3px] border-l-[#0f62fe]' : ''}`}>
                        <div className="flex items-baseline justify-between gap-2">
                          <div className="text-[14px]">{o.rank ? `${o.rank}. ` : ''}{o.name}{o.presented ? ' · offered' : o.eligible ? ' · not offered' : ' · not eligible'}</div>
                          <div className="text-[13px] tabular-nums text-[#525252]">{o.eligible ? `priority ${n2(o.priority)} · propensity ${pc(o.propensity)}` : ''}</div>
                        </div>
                        <ul className="mt-1 text-[13px] text-[#525252]">{o.reasons.map((r: string, i: number) => <li key={i}>{r}</li>)}</ul>
                        {o.presented && d.decisionId && <div className="flex gap-1 mt-2">
                          {['accepted', 'rejected'].map(x => <Btn key={x} kind="ghost" disabled={report.isPending || report.data?.decisionId === d.decisionId} onClick={() => report.mutate({ decisionId: d.decisionId, outcome: x, offer: o.offer })}>{x === 'accepted' ? 'Accepted' : 'Rejected'}</Btn>)}
                        </div>}
                      </div>
                    ))}
                  </div>
                  {report.data && report.data.decisionId === d.decisionId && <div className="mt-3"><Notice kind="success">Outcome {report.data.outcome} for {report.data.offer} learnt{report.data.model ? ` · ${report.data.model.outcomes.toLocaleString()} outcomes, AUC ${report.data.model.auc ?? '—'}` : ''}</Notice></div>}
                </>}
              </div>
            </div>
          </div>

          <div className="bg-white">
            <div className="h-12 px-4 flex items-center border-b border-[#e0e0e0] text-[16px]">Recent decisions</div>
            <Table head={['When', 'Customer', 'Offered', 'Outcome']}>
              {set.recent.map((r: any) => (
                <tr key={r.id}><Td>{fmtTime(r.at)}</Td><Td mono>{r.key || '—'}</Td><Td>{r.presented.join(', ') || '—'}</Td><Td>{r.outcome ? `${r.outcome} · ${r.offer}` : '—'}</Td></tr>
              ))}
            </Table>
          </div>
        </div>}
      </div>
    </div>
  );
}
