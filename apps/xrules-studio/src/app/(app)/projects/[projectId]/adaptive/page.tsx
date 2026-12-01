'use client';
// Adaptive models: each learns from offer outcomes as they arrive. Predictor performance (AUC and bins), the learning
// curve, and the snapshots Model Validation approves — only an approved snapshot answers live decisions.
import { Fragment, useState } from 'react';
import { useParams, useSearchParams } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { Btn, Input, Notice, PageHead, Table, Td, fmtTime } from '@/components/pipeline/ui';
import { LifecycleBar } from '@/components/ui/Lifecycle';

const pc = (x?: number | null) => (x == null ? '—' : `${(x * 100).toFixed(1)}%`);
const a3 = (x?: number | null) => (x == null ? '—' : x.toFixed(3));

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
  const [note, setNote] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  const snap = useMutation({ mutationFn: () => api.post(`/adaptive/models/${id}/snapshots`, { note }), onSuccess: () => { setNote(''); refresh(); } });
  const decide = useMutation({ mutationFn: (b: { v: number; decision: string }) => api.post(`/adaptive/models/${id}/snapshots/${b.v}/decide`, { decision: b.decision }), onSuccess: refresh });
  const err = (loadErr || snap.error || decide.error) as any;

  return (
    <div className="page-pad max-w-[1280px]">
      {(() => {
        const waiting = m?.snapshots?.find((x: any) => x.status === 'Waiting for Model Validation');
        const stage = waiting ? 'Waiting approval' : m?.mode === 'live' ? 'Live' : m?.learning?.outcomes ? 'Testing' : 'Draft';
        const primary = !m ? undefined : waiting && m.canApprove ? <Btn disabled={decide.isPending} onClick={() => decide.mutate({ v: waiting.version, decision: 'approve' })}>Approve snapshot v{waiting.version}</Btn>
          : m.canEdit ? <Btn disabled={snap.isPending} onClick={() => snap.mutate()}>Take snapshot</Btn> : undefined;
        return <PageHead title={m ? `Adaptive models · ${m.name}` : 'Adaptive models'} primary={primary}
          lifecycle={m ? <LifecycleBar stage={stage as any} waitingOn={waiting ? 'Model Validation' : undefined} /> : undefined} />;
      })()}
      {err && <div className="mb-4"><Notice kind="error">{String(err.message || err)}</Notice></div>}
      {listed && !(list as any[]).length && <div className="bg-white px-4 py-6 text-[14px] text-[#525252]">No adaptive models in this project yet</div>}
      <div className="grid gap-4 lg:grid-cols-[280px_1fr] items-start">
        <div className="bg-white">
          {(list as any[]).map((x: any) => (
            <button key={x.id} type="button" onClick={() => setSel(x.id)} className={`block w-full text-left px-4 py-3 border-l-2 ${x.id === id ? 'border-[#0f62fe] bg-[#e8e8e8]' : 'border-transparent hover:bg-[#f4f4f4]'}`}>
              <div className="text-[14px]">{x.name}</div>
              <div className="text-[12px] text-[#525252]">{x.outcomes.toLocaleString()} outcomes · AUC {a3(x.auc)} · {x.live ? `live v${x.live}` : 'shadow'}</div>
            </button>
          ))}
        </div>

        {m && <div className="space-y-4">
          <div className="bg-white p-4">
            <div className="text-[20px]">{m.name}</div>
            <div className="text-[13px] text-[#525252] mt-1">Offer {m.offer || '—'} · positive outcomes: {m.positives.join(', ')} · starting propensity {pc(m.prior)}</div>
            <div className="text-[14px] mt-3">{m.mode === 'live' ? `Live decisions use snapshot v${m.liveVersion}. Learning continues in shadow until the next snapshot is approved.` : 'Shadow: learning from outcomes; live decisions use the starting propensity until Model Validation approves a snapshot.'}</div>
            <table className="text-[14px] mt-4 tabular-nums"><tbody>
              <tr><td className="pr-6 py-1 text-[#525252]">Outcomes learnt</td><td>{m.learning.outcomes.toLocaleString()}</td></tr>
              <tr><td className="pr-6 py-1 text-[#525252]">Positive</td><td>{m.learning.positives.toLocaleString()} ({pc(m.learning.rate)})</td></tr>
              <tr><td className="pr-6 py-1 text-[#525252]">AUC (last 400, scored before learning)</td><td>{a3(m.learning.auc)}</td></tr>
            </tbody></table>
          </div>

          <div className="bg-white">
            <div className="h-12 px-4 flex items-center border-b border-[#e0e0e0] text-[16px]">Predictors</div>
            <Table head={['Predictor', 'Data', 'AUC', 'Used', 'Bins', '']}>
              {m.predictors.map((p: any) => (
                <Fragment key={p.name}>
                  <tr>
                    <Td>{p.name}</Td><Td mono>{p.path}</Td><Td>{a3(p.auc)}</Td><Td>{p.active ? 'Yes' : 'No'}</Td><Td>{p.bins.length}</Td>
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
          </div>

          <div className="bg-white p-4">
            <div className="text-[16px] mb-1">Learning curve</div>
            <div className="text-[13px] text-[#525252] mb-2"><span className="text-[#0f62fe]">AUC</span> · <span className="text-[#8a3800]">positive rate</span></div>
            <Curve points={m.curve} />
          </div>

          <div className="bg-white">
            <div className="h-12 px-4 flex items-center border-b border-[#e0e0e0] text-[16px]">Snapshots</div>
            <Table head={['Snapshot', 'Status', 'Outcomes', 'AUC', 'Taken', 'Approved', 'Note', '']}>
              {m.snapshots.map((s: any) => (
                <tr key={s.version}>
                  <Td>v{s.version}</Td><Td>{s.status}</Td><Td>{(s.outcomes ?? 0).toLocaleString()}</Td><Td>{a3(s.auc)}</Td>
                  <Td>{s.madeBy ? `${s.madeBy} · ` : ''}{fmtTime(s.madeAt)}</Td><Td>{s.approvedBy ? `${s.approvedBy} · ${fmtTime(s.approvedAt)}` : '—'}</Td>
                  <Td className="whitespace-normal">{s.note || ''}</Td>
                  <Td>{s.status === 'Waiting for Model Validation' && m.canApprove && <div className="flex gap-1"><Btn kind="ghost" disabled={decide.isPending} onClick={() => decide.mutate({ v: s.version, decision: 'approve' })}>Approve</Btn><Btn kind="ghost" disabled={decide.isPending} onClick={() => decide.mutate({ v: s.version, decision: 'reject' })}>Send back</Btn></div>}</Td>
                </tr>
              ))}
            </Table>
            {m.canEdit && <div className="p-4 flex items-end gap-2 border-t border-[#e0e0e0]">
              <div className="flex-1"><Input id="ad-note" label="Snapshot of what the model has learnt" value={note} onChange={setNote} placeholder="Note for Model Validation" /></div>
              <Btn kind="tertiary" disabled={snap.isPending} onClick={() => snap.mutate()}>Take snapshot</Btn>
            </div>}
          </div>
        </div>}
      </div>
    </div>
  );
}
