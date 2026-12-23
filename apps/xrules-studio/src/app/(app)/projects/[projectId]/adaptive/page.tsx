'use client';
// Adaptive models: each learns from offer outcomes as they arrive. Predictor performance (AUC and bins), the learning
// curve, and the snapshots (Model Validation signs off, an approver decides) — only an approved snapshot answers live decisions.
import { Fragment, useState } from 'react';
import Link from 'next/link';
import { useParams, useSearchParams } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { Btn, Input, Modal, Notice, PageHead, Panel, Table, Td, fmtTime } from '@/components/pipeline/ui';
import { LifecycleBar } from '@/components/ui/Lifecycle';
import { Empty, Status } from '@/components/ui/frame';
import { Dropdown } from '@/components/pipeline/Dropdown';
import { healthOf } from '@/components/model/Health';
import { useCan } from '@/lib/perms';
import { useAuth } from '@/lib/store';
import { useVersionDecision } from '@/components/models/useVersionDecision';

const pc = (x?: number | null) => (x == null ? '—' : `${(x * 100).toFixed(1)}%`);
const a3 = (x?: number | null) => (x == null ? '—' : x.toFixed(3));

const small = 'text-[12px] leading-4 text-[#6f6f6f]';
/** How sure it is, in words. */
const sure = (auc?: number | null) => (auc == null ? 'Too few outcomes to say how sure' : healthOf({ metrics: { auc } }).text);

/** Who, with the time under the name. */
const By = ({ who, at }: { who?: string | null; at?: string | null }) => <>{who || '—'}<div className={small}>{fmtTime(at)}</div></>;

function Curve({ points }: { points: { n: number; auc: number | null; rate: number }[] }) {
  const W = 640, H = 200, L = 40, B = 24, T = 8, R = 8;
  if (points.length < 2) return <div className="text-[14px] text-[#525252] py-6">Not enough outcomes yet</div>;
  const maxN = points[points.length - 1].n;
  const x = (n: number) => L + ((W - L - R) * n) / maxN;
  const y = (v: number) => T + (H - T - B) * (1 - v);
  const line = (k: 'auc' | 'rate') => points.filter(p => p[k] != null).map((p, i) => `${i ? 'L' : 'M'}${x(p.n).toFixed(1)},${y(p[k] as number).toFixed(1)}`).join(' ');
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full max-w-[720px]" role="img" aria-label="Learning curve">
      {[0, 0.25, 0.5, 0.75, 1].map(v => <g key={v}><line x1={L} x2={W - R} y1={y(v)} y2={y(v)} stroke="#e0e0e0" /><text x={L - 6} y={y(v) + 4} fontSize="11" textAnchor="end" fill="#525252">{v}</text></g>)}
      <text x={W - R} y={H - 6} fontSize="11" textAnchor="end" fill="#525252">{maxN.toLocaleString()} outcomes</text>
      <text x={L} y={H - 6} fontSize="11" fill="#525252">0</text>
      <path d={line('auc')} fill="none" stroke="#0f62fe" strokeWidth="2" />
      <path d={line('rate')} fill="none" stroke="#8a3800" strokeWidth="1.5" strokeDasharray="4 3" />
    </svg>
  );
}

export default function AdaptivePage() {
  const { projectId } = useParams<{ projectId: string }>();
  const search = useSearchParams(); const qc = useQueryClient();
  const mayEdit = useCan({ projectId })('models'); const [adding, setAdding] = useState(false);
  const { data: list = [], isSuccess: listed } = useQuery({ queryKey: ['adaptive', projectId], queryFn: () => api.get<any[]>(`/adaptive/models?project_id=${projectId}`) });
  const [sel, setSel] = useState(search.get('id') || '');
  const id = sel || (list as any[])[0]?.id || '';
  const { data: m, error: loadErr } = useQuery({ queryKey: ['adaptive-model', id], queryFn: () => api.get<any>(`/adaptive/models/${id}`), enabled: !!id });
  const refresh = () => { qc.invalidateQueries({ queryKey: ['adaptive', projectId] }); qc.invalidateQueries({ queryKey: ['adaptive-model', id] }); };
  const [note, setNote] = useState(''); const [taking, setTaking] = useState(false);
  const [open, setOpen] = useState<string | null>(null); const me = useAuth(s => s.user?.email); const myId = useAuth(s => s.user?.id);
  const snap = useMutation({ mutationFn: () => api.post(`/adaptive/models/${id}/snapshots`, { note }), onSuccess: () => { setNote(''); setTaking(false); refresh(); } });
  const waiting = m?.snapshots?.find((x: any) => /^Waiting/.test(x.status));
  const turn = useVersionDecision({ v: waiting && { ...waiting, by: waiting.madeBy === me ? myId : waiting.madeBy }, name: m?.name || '', url: `/adaptive/models/${id}/snapshots/${waiting?.version}/decide`, mayValidate: !!m?.canApprove, onDone: refresh });
  const err = loadErr as any;
  const live = m?.snapshots?.find((x: any) => x.version === m.liveVersion);

  return (
    <div className="page-pad">
      {(() => {
        const stage = waiting ? 'Waiting approval' : m?.mode === 'live' ? 'Live' : m?.learning?.outcomes ? 'Testing' : 'Draft';
        const actions = m && <>{turn.why && <span className="text-[13px] text-[#525252]">{turn.why}</span>}{turn.sendBack}{!turn.primary && m.canEdit && <Btn kind="tertiary" onClick={() => { snap.reset(); setTaking(true); }}>Take snapshot</Btn>}</>;
        return <PageHead title="Adaptive models" primary={m && turn.primary ? turn.primary : undefined} actions={actions}
          more={mayEdit && (list as any[]).length ? [{ label: 'New adaptive model', onClick: () => setAdding(true) }] : undefined}
          lifecycle={m ? <LifecycleBar stage={stage as any} waitingOn={waiting ? (waiting.review?.signedOffAt ? 'an approver' : 'Model Validation') : undefined} /> : undefined} />;
      })()}
      {err && <div className="mb-4"><Notice kind="error">{String(err.message || err)}</Notice></div>}
      {turn.dialog}
      {listed && !(list as any[]).length && (mayEdit
        ? <Empty boxed action={<Btn onClick={() => setAdding(true)}>New adaptive model</Btn>}>An adaptive model starts with the customer fields it learns from</Empty>
        : <Empty boxed>No adaptive models yet</Empty>)}
      {adding && <NewModel projectId={projectId} onClose={() => setAdding(false)} onMade={x => { setAdding(false); setSel(x); qc.invalidateQueries({ queryKey: ['adaptive', projectId] }); }} />}
      {taking && m && <Modal title={`Take a snapshot of ${m.name}`} onClose={() => setTaking(false)} onSubmit={() => snap.mutate()} submitLabel="Take snapshot" submitDisabled={snap.isPending} error={snap.error ? String((snap.error as any).message) : null}>
        <Input id="ad-note" label="Note for Model Validation" value={note} onChange={setNote} />
      </Modal>}
      <div className="grid gap-4 lg:grid-cols-[280px_minmax(0,1fr)] items-start">
        {(list as any[]).length > 0 && <nav aria-label="Adaptive models" className="list-box overflow-hidden">
          {(list as any[]).map((x: any) => (
            <button key={x.id} type="button" onClick={() => setSel(x.id)} aria-current={x.id === id ? 'true' : undefined} className={`block w-full text-left px-4 py-3 border-l-2 ${x.id === id ? 'border-[#0f62fe] bg-[#e8e8e8]' : 'border-transparent hover:bg-[#f4f4f4]'}`}>
              <div className="text-[14px]">{x.name}</div>
              <div className="text-[12px] text-[#525252]">{x.outcomes ? `${pc(x.rate)} positive of ${x.outcomes.toLocaleString()}` : 'No outcomes yet'} · {x.live ? `live v${x.live}` : 'not live'}</div>
              {!!x.outcomes && <div className="text-[12px] text-[#525252]">{sure(x.auc)}</div>}
            </button>
          ))}
        </nav>}

        {m && <div className="min-w-0 space-y-8">
          <section>
            <h2 className="m-0 text-[16px] font-semibold text-[#161616]">{m.name}</h2>
            <div className="mt-1 mb-2 text-[13px] text-[#525252]">{m.mode === 'live' ? `Live decisions use snapshot v${m.liveVersion}` : `Not live: decisions use the starting rate of ${pc(m.prior)} until a snapshot is approved`}{m.offer ? ` · offer ${m.offer}` : ''} · counts as positive: {m.positives.join(', ')}</div>
            {!m.learning.outcomes ? <Empty boxed action={<Link href={`/p/${projectId}/offers`} className="h-9 rounded px-3.5 inline-flex items-center text-[13px] whitespace-nowrap border border-[#c6c6c6] bg-white text-[#0f62fe] hover:bg-[#f4f4f4] hover:no-underline">Open Next best offer</Link>}>No outcomes yet. It learns from the offers that use it</Empty>
              : <Table search={false} head={['Learnt', { label: 'Now', right: true }, ...(live ? [{ label: `In live v${live.version}`, right: true }] : [])]}>
                <tr><Td>Positive rate</Td><Td className="text-right">{pc(m.learning.rate)}</Td>{live && <Td className="text-right">{pc(live.rate)}</Td>}</tr>
                <tr><Td className="!whitespace-normal py-1.5">AUC<div className={small}>{sure(m.learning.auc)}</div></Td><Td className="text-right">{a3(m.learning.auc)}</Td>{live && <Td className="text-right">{a3(live.auc)}</Td>}</tr>
                <tr><Td>Outcomes</Td><Td className="text-right">{m.learning.outcomes.toLocaleString()}</Td>{live && <Td className="text-right">{(live.outcomes ?? 0).toLocaleString()}</Td>}</tr>
              </Table>}
          </section>

          <Panel title="Learning curve">
            <div className="text-[13px] text-[#525252] mb-2"><span className="text-[#0f62fe]">AUC</span> · <span className="text-[#8a3800]">positive rate</span></div>
            <Curve points={m.curve} />
          </Panel>

          <section>
            <h2 className="m-0 mb-2 text-[16px] font-semibold text-[#161616]">Predictors</h2>
            <Table head={['Predictor', { label: 'AUC', right: true }, 'Used', '']}>
              {m.predictors.map((p: any) => (
                <Fragment key={p.name}>
                  <tr>
                    <Td className="py-1.5">{p.name}{p.path && p.path !== p.name && <div className={small}>{p.path}</div>}</Td><Td className="text-right">{a3(p.auc)}</Td><Td>{p.active ? 'Yes' : 'No'}</Td>
                    <Td>{p.bins.length > 0 && <Btn kind="ghost" aria-expanded={open === p.name} onClick={() => setOpen(open === p.name ? null : p.name)}>{open === p.name ? 'Hide bins' : `Show ${p.bins.length} bins`}</Btn>}</Td>
                  </tr>
                  {open === p.name && <tr><td colSpan={4} className="px-4 py-3 border-b border-[#e0e0e0] bg-[#f4f4f4]">
                    <table className="text-[13px] tabular-nums w-full max-w-[720px]"><thead><tr className="text-left text-[#525252]"><th className="py-1 pr-4 font-normal">Bin</th><th className="py-1 pr-4 font-normal">Outcomes</th><th className="py-1 pr-4 font-normal">Positive</th><th className="py-1 pr-4 font-normal">Rate</th><th className="py-1 font-normal w-[240px]" /></tr></thead>
                      <tbody>{(() => { const mx = Math.max(...p.bins.map((b: any) => b.rate || 0), 0.0001); return p.bins.map((b: any) => (
                        <tr key={b.bin}><td className="py-1 pr-4 font-mono">{b.bin}</td><td className="py-1 pr-4">{b.count.toLocaleString()}</td><td className="py-1 pr-4">{b.positives.toLocaleString()}</td><td className="py-1 pr-4">{pc(b.rate)}</td>
                          <td className="py-1"><div className="h-3 bg-[#0f62fe]" style={{ width: `${Math.round(((b.rate || 0) / mx) * 100)}%` }} /></td></tr>)); })()}</tbody></table>
                  </td></tr>}
                </Fragment>
              ))}
            </Table>
          </section>

          <section>
            <h2 className="m-0 mb-2 text-[16px] font-semibold text-[#161616]">Snapshots</h2>
            <Table head={['Snapshot', 'Status', { label: 'Outcomes', right: true }, { label: 'AUC', right: true }, 'Taken by', 'Decided by']} empty={m.snapshots.length ? null : <Empty>No snapshots yet</Empty>}>
              {m.snapshots.map((s: any) => (
                <tr key={s.version}>
                  <Td className="!whitespace-normal py-1.5">v{s.version}{s.note && <div className={small}>{s.note}</div>}</Td>
                  <Td><Status tone={s.status === 'Live' ? 'pass' : /^Waiting/.test(s.status) ? 'attn' : s.status === 'Sent back' ? 'fail' : 'draft'}>{s.status}</Status></Td>
                  <Td className="text-right">{(s.outcomes ?? 0).toLocaleString()}</Td><Td className="text-right">{a3(s.auc)}</Td>
                  <Td className="py-1.5"><By who={s.madeBy} at={s.madeAt} /></Td>
                  <Td className="py-1.5">{s.approvedBy ? <By who={s.approvedBy} at={s.approvedAt} /> : !s.review?.signedOffAt ? '—' : null}{s.review?.signedOffAt && <div className={small}>Signed off by {s.review.signedOffBy}, {fmtTime(s.review.signedOffAt)}</div>}</Td>
                </tr>
              ))}
            </Table>
          </section>
        </div>}
      </div>
    </div>
  );
}

/** A new adaptive model: the fields of the customer data it learns from. It learns once an offer set uses it. */
function NewModel({ projectId, onClose, onMade }: { projectId: string; onClose: () => void; onMade: (id: string) => void }) {
  const blank = { path: '', type: 'numeric' };
  const [name, setName] = useState(''); const [offer, setOffer] = useState(''); const [positives, setPositives] = useState('accepted, good'); const [prior, setPrior] = useState('5');
  const [fields, setFields] = useState([blank]);
  const put = (i: number, k: keyof typeof blank, v: string) => setFields(fields.map((x, j) => (j === i ? { ...x, [k]: v } : x)));
  const named = fields.filter(x => x.path.trim()); const start = Number(prior); const priorOk = prior.trim() !== '' && start > 0 && start < 100;
  const make = useMutation({ meta: { silent: true }, mutationFn: () => api.post<any>('/adaptive/models', { projectId, name: name.trim(), offer: offer.trim() || undefined, prior: start / 100,
    positives: positives.split(',').map(x => x.trim()).filter(Boolean), predictors: named.map(x => ({ name: x.path.trim(), path: x.path.trim(), type: x.type })) }), onSuccess: (x: any) => onMade(x.id) });
  return (
    <Modal title="New adaptive model" onClose={onClose} onSubmit={() => make.mutate()} submitLabel="Create adaptive model" submitDisabled={!name.trim() || !named.length || !priorOk || !positives.trim() || make.isPending} error={make.error ? String((make.error as any).message) : null}>
      <Input id="am-name" label="Name" value={name} onChange={setName} />
      <div className="space-y-2">
        <div className="text-[12px] text-[#525252]">Customer fields it learns from</div>
        {fields.map((x, i) => <div key={i} className="grid grid-cols-[minmax(0,1fr)_140px] gap-2">
          <input aria-label={`Field ${i + 1}`} className="input w-full font-mono text-[13px]" placeholder={i ? '' : 'age'} value={x.path} onChange={e => put(i, 'path', e.target.value)} />
          <Dropdown label={`Kind of field ${i + 1}`} value={x.type} onChange={v => put(i, 'type', v)} options={[{ value: 'numeric', label: 'Number' }, { value: 'symbolic', label: 'Text' }]} />
        </div>)}
        <button type="button" className="h-8 px-2 text-[14px] text-[#0f62fe] hover:bg-[#e8e8e8]" onClick={() => setFields([...fields, blank])}>Add a field</button>
      </div>
      <details>
        <summary className="h-8 flex items-center cursor-pointer text-[14px] text-[#0f62fe]">More options</summary>
        <div className="pt-2 space-y-4">
          <Input id="am-offer" label="Offer it is for" value={offer} onChange={setOffer} />
          <Input id="am-pos" label="Outcomes that count as positive" value={positives} onChange={setPositives} />
          <Input id="am-prior" label="Starting rate (%)" value={prior} onChange={setPrior} />
        </div>
      </details>
    </Modal>
  );
}
