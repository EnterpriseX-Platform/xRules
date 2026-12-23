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
import { useAuth } from '@/lib/store';
import { useVersionDecision } from '@/components/models/useVersionDecision';

const pc = (x?: number | null) => (x == null ? '—' : `${(x * 100).toFixed(1)}%`);
const a3 = (x?: number | null) => (x == null ? '—' : x.toFixed(3));

/** Who, with the time under the name. */
const By = ({ who, at }: { who?: string; at?: string }) => <>{who}<div className="text-[12px] text-[#525252]">{fmtTime(at)}</div></>;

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

  return (
    <div className="page-pad">
      {(() => {
        const stage = waiting ? 'Waiting approval' : m?.mode === 'live' ? 'Live' : m?.learning?.outcomes ? 'Testing' : 'Draft';
        const primary = !m ? undefined : turn.primary ? turn.primary
          : m.canEdit ? <Btn onClick={() => { snap.reset(); setTaking(true); }}>Take snapshot</Btn> : undefined;
        return <PageHead title={m ? `Adaptive models · ${m.name}` : 'Adaptive models'} primary={primary} actions={turn.sendBack}
          lifecycle={m ? <LifecycleBar stage={stage as any} waitingOn={waiting ? (waiting.review?.signedOffAt ? 'an approver' : 'Model Validation') : undefined} /> : undefined} />;
      })()}
      {err && <div className="mb-4"><Notice kind="error">{String(err.message || err)}</Notice></div>}
      {turn.dialog}
      {listed && !(list as any[]).length && <Empty boxed action={<Link href={`/p/${projectId}/offers`} className="h-9 rounded px-3.5 inline-flex items-center text-[13px] whitespace-nowrap border border-[#c6c6c6] bg-white text-[#0f62fe] hover:bg-[#f4f4f4] hover:no-underline">Open offers</Link>}>No adaptive models yet</Empty>}
      {taking && m && <Modal title={`Take a snapshot of ${m.name}`} onClose={() => setTaking(false)} onSubmit={() => snap.mutate()} submitLabel="Take snapshot" submitDisabled={snap.isPending} error={snap.error ? String((snap.error as any).message) : null}>
        <Input id="ad-note" label="Note for Model Validation" value={note} onChange={setNote} />
      </Modal>}
      <div className="grid gap-4 lg:grid-cols-[280px_minmax(0,1fr)] items-start">
        {(list as any[]).length > 0 && <nav aria-label="Adaptive models" className="list-box overflow-hidden">
          {(list as any[]).map((x: any) => (
            <button key={x.id} type="button" onClick={() => setSel(x.id)} aria-current={x.id === id ? 'true' : undefined} className={`block w-full text-left px-4 py-3 border-l-2 ${x.id === id ? 'border-[#0f62fe] bg-[#e8e8e8]' : 'border-transparent hover:bg-[#f4f4f4]'}`}>
              <div className="text-[14px]">{x.name}</div>
              <div className="text-[12px] text-[#525252]">{x.outcomes.toLocaleString()} outcomes · AUC {a3(x.auc)} · {x.live ? `live v${x.live}` : 'shadow'}</div>
            </button>
          ))}
        </nav>}

        {m && <div className="min-w-0 space-y-8">
          <Panel title={m.name}>
            <div className="text-[13px] text-[#525252]">Offer {m.offer || '—'} · positive outcomes: {m.positives.join(', ')} · starting propensity {pc(m.prior)}</div>
            <div className="text-[14px] mt-3">{m.mode === 'live' ? `Live decisions use snapshot v${m.liveVersion}. Learning continues in shadow until the next snapshot is approved.` : 'Shadow: learning from outcomes; live decisions use the starting propensity until Model Validation approves a snapshot.'}</div>
            <table className="text-[14px] mt-4 tabular-nums"><tbody>
              <tr><td className="pr-6 py-1 text-[#525252]">Outcomes learnt</td><td>{m.learning.outcomes.toLocaleString()}</td></tr>
              <tr><td className="pr-6 py-1 text-[#525252]">Positive</td><td>{m.learning.positives.toLocaleString()} ({pc(m.learning.rate)})</td></tr>
              <tr><td className="pr-6 py-1 text-[#525252]">AUC (last 400, scored before learning)</td><td>{a3(m.learning.auc)}</td></tr>
            </tbody></table>
          </Panel>

          <section>
            <h2 className="m-0 mb-2 text-[16px] font-semibold text-[#161616]">Predictors</h2>
            <Table head={['Predictor', 'Data', { label: 'AUC', right: true }, 'Used', { label: 'Bins', right: true }, '']}>
              {m.predictors.map((p: any) => (
                <Fragment key={p.name}>
                  <tr>
                    <Td>{p.name}</Td><Td mono>{p.path}</Td><Td className="text-right">{a3(p.auc)}</Td><Td>{p.active ? 'Yes' : 'No'}</Td><Td className="text-right">{p.bins.length}</Td>
                    <Td><Btn kind="ghost" onClick={() => setOpen(open === p.name ? null : p.name)}>{open === p.name ? 'Hide bins' : 'Show bins'}</Btn></Td>
                  </tr>
                  {open === p.name && <tr><td colSpan={6} className="px-4 py-3 border-b border-[#e0e0e0] bg-[#f4f4f4]">
                    <table className="text-[13px] tabular-nums w-full max-w-[720px]"><thead><tr className="text-left text-[#525252]"><th className="py-1 pr-4 font-normal">Bin</th><th className="py-1 pr-4 font-normal">Outcomes</th><th className="py-1 pr-4 font-normal">Positive</th><th className="py-1 pr-4 font-normal">Rate</th><th className="py-1 font-normal w-[240px]" /></tr></thead>
                      <tbody>{(() => { const mx = Math.max(...p.bins.map((b: any) => b.rate || 0), 0.0001); return p.bins.map((b: any) => (
                        <tr key={b.bin}><td className="py-1 pr-4 font-mono">{b.bin}</td><td className="py-1 pr-4">{b.count.toLocaleString()}</td><td className="py-1 pr-4">{b.positives.toLocaleString()}</td><td className="py-1 pr-4">{pc(b.rate)}</td>
                          <td className="py-1"><div className="h-3 bg-[#0f62fe]" style={{ width: `${Math.round(((b.rate || 0) / mx) * 100)}%` }} /></td></tr>)); })()}</tbody></table>
                  </td></tr>}
                </Fragment>
              ))}
            </Table>
          </section>

          <Panel title="Learning curve">
            <div className="text-[13px] text-[#525252] mb-2"><span className="text-[#0f62fe]">AUC</span> · <span className="text-[#8a3800]">positive rate</span></div>
            <Curve points={m.curve} />
          </Panel>

          <section>
            <h2 className="m-0 mb-2 text-[16px] font-semibold text-[#161616]">Snapshots</h2>
            <Table head={['Snapshot', 'Status', { label: 'Outcomes', right: true }, { label: 'AUC', right: true }, 'Taken', 'Signed off', 'Approved', 'Note']}>
              {m.snapshots.map((s: any) => (
                <tr key={s.version}>
                  <Td>v{s.version}</Td><Td><Status tone={s.status === 'Live' ? 'pass' : /^Waiting/.test(s.status) ? 'attn' : s.status === 'Sent back' ? 'fail' : 'draft'}>{s.status}</Status></Td><Td className="text-right">{(s.outcomes ?? 0).toLocaleString()}</Td><Td className="text-right">{a3(s.auc)}</Td>
                  <Td><By who={s.madeBy} at={s.madeAt} /></Td><Td>{s.review?.signedOffAt ? <By who={s.review.signedOffBy} at={s.review.signedOffAt} /> : '—'}</Td><Td>{s.approvedBy ? <By who={s.approvedBy} at={s.approvedAt} /> : '—'}</Td>
                  <Td className="max-w-[240px]"><div className="truncate" title={s.note || undefined}>{s.note || ''}</div></Td>
                </tr>
              ))}
            </Table>
          </section>
        </div>}
      </div>
    </div>
  );
}
