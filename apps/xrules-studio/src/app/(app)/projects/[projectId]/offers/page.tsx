'use client';
// Next best offer: an offer set filters offers by eligibility, scores each (propensity × value − cost + lever) and
// keeps the top N within the contact limits. Try it on a customer, see every offer with its reasons, and report outcomes.
import { useRef, useState } from 'react';
import Link from 'next/link';
import { useParams, useSearchParams } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { Btn, Input, Modal, Notice, PageHead, Panel, Table, Td, TextArea, fmtTime } from '@/components/pipeline/ui';
import { Empty } from '@/components/ui/frame';
import { Dropdown } from '@/components/pipeline/Dropdown';
import { useCan } from '@/lib/perms';
import { LifecycleBar } from '@/components/ui/Lifecycle';

const pc = (x?: number | null) => (x == null ? '—' : `${(x * 100).toFixed(1)}%`);
const small = 'text-[12px] leading-4 text-[#6f6f6f]';
const n2 = (x?: number | null) => (x == null ? '—' : (Math.round(x * 100) / 100).toLocaleString('en-US'));

export default function OffersPage() {
  const { projectId } = useParams<{ projectId: string }>();
  const search = useSearchParams(); const qc = useQueryClient(); const mayEdit = useCan({ projectId })('models'); const [adding, setAdding] = useState(false);
  const { data: list = [], isSuccess: listed } = useQuery({ queryKey: ['offer-sets', projectId], queryFn: () => api.get<any[]>(`/adaptive/offer-sets?project_id=${projectId}`) });
  const [sel, setSel] = useState(search.get('id') || '');
  const id = sel || (list as any[])[0]?.id || '';
  const { data: set, error: loadErr } = useQuery({ queryKey: ['offer-set', id], queryFn: () => api.get<any>(`/adaptive/offer-sets/${id}`), enabled: !!id });
  const [input, setInput] = useState('{\n  "customerId": "C-000123"\n}');
  const panel = useRef<HTMLDivElement>(null); const seen = () => panel.current?.scrollIntoView?.({ block: 'nearest' });
  const run = useMutation({ meta: { silent: true }, mutationFn: async (record: boolean) => {
    let customer: unknown; try { customer = JSON.parse(input); } catch { throw new Error('The customer data is not valid JSON'); }
    return api.post<any>(`/adaptive/offer-sets/${id}/decide`, { input: customer, record });
  }, onSuccess: () => qc.invalidateQueries({ queryKey: ['offer-set', id] }), onSettled: seen });
  const report = useMutation({ meta: { silent: true }, mutationFn: (b: { decisionId: string; outcome: string; offer?: string }) => api.post<any>(`/adaptive/outcomes`, b), onSuccess: () => { qc.invalidateQueries({ queryKey: ['offer-set', id] }); qc.invalidateQueries({ queryKey: ['adaptive'] }); } });
  const err = loadErr as any; const testErr = (run.error || report.error) as any;
  const d = run.data;

  return (
    <div className="page-pad">
      <PageHead title="Next best offer"
        primary={set ? <Btn disabled={run.isPending} onClick={() => run.mutate(false)}>Test</Btn> : undefined}
        more={mayEdit && (list as any[]).length ? [{ label: 'New offer set', onClick: () => setAdding(true) }] : undefined}
        status={set?.waiting ? <Link href={`/p/${projectId}/approvals?review=${set.waiting.reviewId}`} className="text-[14px] text-[#0f62fe] hover:underline">A change of the offers waits for approval</Link> : undefined}
        lifecycle={set ? <LifecycleBar stage={set.offers.every((o: any) => !o.modelId || o.live) ? 'Live' : 'Waiting approval'} waitingOn={set.offers.every((o: any) => !o.modelId || o.live) ? undefined : 'Validation'} /> : undefined} />
      {err && <div className="mb-4"><Notice kind="error">{String(err.message || err)}</Notice></div>}
      {listed && !(list as any[]).length && (mayEdit
        ? <Empty boxed action={<Btn onClick={() => setAdding(true)}>New offer set</Btn>}>An offer set starts with one offer and what it is worth</Empty>
        : <Empty boxed>No offer sets yet</Empty>)}
      {adding && <NewOfferSet projectId={projectId} onClose={() => setAdding(false)} onMade={x => { setAdding(false); qc.invalidateQueries({ queryKey: ['offer-sets', projectId] }); setSel(x); run.reset(); }} />}
      <div className="grid gap-4 lg:grid-cols-[280px_minmax(0,1fr)] items-start">
        {(list as any[]).length > 0 && <nav aria-label="Offer sets" className="list-box overflow-hidden">
          {(list as any[]).map((x: any) => (
            <button key={x.id} type="button" onClick={() => { setSel(x.id); run.reset(); }} aria-current={x.id === id ? 'true' : undefined} className={`block w-full text-left px-4 py-3 border-l-2 ${x.id === id ? 'border-[#0f62fe] bg-[#e8e8e8]' : 'border-transparent hover:bg-[#f4f4f4]'}`}>
              <div className="text-[14px]">{x.name}</div>
              <div className="text-[12px] text-[#525252]">{x.offers} offer{x.offers === 1 ? '' : 's'} · shows the best {x.topN}</div>
            </button>
          ))}
        </nav>}

        {set && <div className="space-y-8 min-w-0">
          <section>
            <div className="mb-2">
              <h2 className="m-0 text-[16px] font-semibold text-[#161616]">{set.name}</h2>
              <div className="mt-1 text-[13px] text-[#525252]">Shows the best {set.topN}{set.contact.maxOffers != null ? ` · at most ${set.contact.maxOffers} contacts in ${set.contact.days ?? 30} days` : ''}{set.contact.cooldownDays != null ? ` · same offer again after ${set.contact.cooldownDays} days` : ''} · customer key <span className="font-mono">{set.keyPath}</span></div>
            </div>
            <Table head={['Offer', { label: 'Value', right: true }, { label: 'Cost', right: true }, { label: 'Lever', right: true }, 'Chance from']}>
              {set.offers.map((o: any) => (
                <tr key={o.code}>
                  <Td className="!whitespace-normal py-1.5">{o.name || o.code}<div className={`${small} break-words`}>{o.eligibility ? <>When <span className="font-mono">{o.eligibility}</span></> : 'Every customer'}</div></Td><Td className="text-right">{String(o.value ?? 0)}</Td><Td className="text-right">{String(o.cost ?? 0)}</Td><Td className="text-right">{String(o.lever ?? 0)}</Td>
                  <Td className="!whitespace-normal py-1.5">{o.modelId ? <><Link className="text-[#0f62fe] hover:underline" href={`/p/${projectId}/adaptive?id=${o.modelId}`}>{o.model || 'Adaptive model'}</Link><div className={small}>{o.live ? `Live v${o.live}` : 'Not live, uses its starting rate'}</div></> : 'Not learnt'}</Td>
                </tr>
              ))}
            </Table>
          </section>

          <div ref={panel} style={{ scrollMarginTop: 'calc(var(--head-h, 0px) + 16px)' }}><Panel title="Test on a customer" actions={<Btn kind="tertiary" disabled={run.isPending} onClick={() => run.mutate(true)}>Test and count a contact</Btn>}>
            {testErr && <div className="mb-4"><Notice kind="error">{String(testErr.message || testErr)}</Notice></div>}
            <div className="grid xl:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)] gap-4">
              <TextArea id="nbo-in" label="Customer data (JSON)" value={input} onChange={setInput} rows={10} />
              <div className="min-w-0">
                {!d && <div className="text-[14px] text-[#6f6f6f]">No test yet</div>}
                {d && <>
                  <div className="text-[14px] mb-2">{d.decisionId ? <>Decision <span className="font-mono">{d.decisionId}</span></> : 'Not counted as a contact'} · {d.offers.length} of {d.ranked.length} offered</div>
                  <div className="divide-y divide-[#e0e0e0] border-t border-[#e0e0e0]">
                    {d.ranked.map((o: any) => (
                      <div key={o.offer} className="py-3">
                        <div className="flex flex-wrap items-baseline justify-between gap-x-4">
                          <div className={`text-[14px] ${o.presented ? 'font-semibold' : ''}`}>{o.rank ? `${o.rank}. ` : ''}{o.name}{o.presented ? ' · offered' : o.eligible ? ' · not offered' : ' · not eligible'}</div>
                          <div className="text-[13px] tabular-nums text-[#525252]">{o.eligible ? `priority ${n2(o.priority)} · chance ${pc(o.propensity)}` : ''}</div>
                        </div>
                        <ul className="mt-1 text-[13px] text-[#525252]">{o.reasons.map((r: string, i: number) => <li key={i}>{r}</li>)}</ul>
                        {mayEdit && o.presented && d.decisionId && <div className="flex gap-1 mt-2">
                          {['accepted', 'rejected'].map(x => <Btn key={x} kind="ghost" disabled={report.isPending || report.data?.decisionId === d.decisionId} onClick={() => report.mutate({ decisionId: d.decisionId, outcome: x, offer: o.offer })}>{x === 'accepted' ? 'Accepted' : 'Rejected'}</Btn>)}
                        </div>}
                      </div>
                    ))}
                  </div>
                  {report.data && report.data.decisionId === d.decisionId && <div className="mt-3"><Notice kind="success">Outcome {report.data.outcome} for {report.data.offer} learnt{report.data.model ? ` · ${report.data.model.outcomes.toLocaleString()} outcomes, AUC ${report.data.model.auc ?? '—'}` : ''}</Notice></div>}
                </>}
              </div>
            </div>
          </Panel></div>

          <section>
            <h2 className="m-0 mb-2 text-[16px] font-semibold text-[#161616]">Recent decisions</h2>
            <Table head={['Customer', 'Offered', 'Outcome', 'When']} empty={set.recent.length ? null : <Empty>No decisions yet</Empty>}>
              {set.recent.map((r: any) => (
                <tr key={r.id}><Td mono>{r.key || 'No customer key'}</Td><Td className="!whitespace-normal">{r.presented.join(', ') || 'Nothing'}</Td><Td className="!whitespace-normal">{r.outcome ? `${r.outcome} · ${r.offer}` : '—'}</Td><Td>{fmtTime(r.at)}</Td></tr>
              ))}
            </Table>
          </section>
        </div>}
      </div>
    </div>
  );
}

/** A new offer set: its offers with value and cost, how many are shown, and the field that names the customer. */
function NewOfferSet({ projectId, onClose, onMade }: { projectId: string; onClose: () => void; onMade: (id: string) => void }) {
  const blank = { name: '', eligibility: '', value: '', cost: '', modelId: '' };
  const [name, setName] = useState(''); const [keyPath, setKeyPath] = useState('customerId'); const [topN, setTopN] = useState('1');
  const [offers, setOffers] = useState([blank]);
  const { data: models = [] } = useQuery({ queryKey: ['adaptive', projectId], queryFn: () => api.get<any[]>(`/adaptive/models?project_id=${projectId}`) });
  const put = (i: number, k: keyof typeof blank, v: string) => setOffers(offers.map((o, j) => (j === i ? { ...o, [k]: v } : o)));
  const named = offers.filter(o => o.name.trim());
  const make = useMutation({ meta: { silent: true }, mutationFn: () => api.post<any>('/adaptive/offer-sets', { projectId, name: name.trim(), keyPath: keyPath.trim(), topN: Number(topN) || 1,
    offers: named.map(o => ({ code: o.name.trim().toUpperCase().replace(new RegExp('[^\\p{L}\\p{N}]+', 'gu'), '_'), name: o.name.trim(), eligibility: o.eligibility.trim() || undefined, value: Number(o.value) || 0, cost: Number(o.cost) || 0, modelId: o.modelId || undefined })) }), onSuccess: (x: any) => onMade(x.id) });
  return (
    <Modal title="New offer set" wide onClose={onClose} onSubmit={() => make.mutate()} submitLabel={make.isPending ? 'Creating' : 'Create offer set'} submitDisabled={!name.trim() || !named.length || make.isPending} error={make.error ? String((make.error as any).message) : null}>
      <Input id="os-name" label="Name" value={name} onChange={setName} />
      {offers.map((o, i) => <div key={i} className="space-y-3 pt-4 border-t border-[#e0e0e0]">
        <Input id={`os-n${i}`} label={`Offer ${i + 1}`} value={o.name} onChange={(v: string) => put(i, 'name', v)} />
        <Input id={`os-e${i}`} label="Eligible when (empty = every customer)" mono value={o.eligibility} onChange={(v: string) => put(i, 'eligibility', v)} />
        <div className="grid gap-3 grid-cols-2">
          <Input id={`os-v${i}`} label="Value" value={o.value} onChange={(v: string) => put(i, 'value', v)} />
          <Input id={`os-c${i}`} label="Cost" value={o.cost} onChange={(v: string) => put(i, 'cost', v)} />
        </div>
        <div><div className="text-[12px] text-[#525252] mb-1.5">Chance that it is accepted, from</div><Dropdown label="Chance that it is accepted, from" value={o.modelId} onChange={v => put(i, 'modelId', v)} options={[{ value: '', label: 'No model' }, ...(models as any[]).map((m: any) => ({ value: m.id, label: m.name }))]} /></div>
      </div>)}
      <button type="button" className="h-8 px-2 text-[14px] text-[#0f62fe] hover:bg-[#e8e8e8]" onClick={() => setOffers([...offers, blank])}>Add an offer</button>
      <details className="border-t border-[#e0e0e0] pt-2">
        <summary className="h-8 flex items-center cursor-pointer text-[14px] text-[#0f62fe]">More options</summary>
        <div className="pt-2 space-y-4">
          <Input id="os-top" label="Offers shown to a customer" value={topN} onChange={setTopN} />
          <Input id="os-key" label="Field that names the customer" mono value={keyPath} onChange={setKeyPath} />
        </div>
      </details>
    </Modal>
  );
}
