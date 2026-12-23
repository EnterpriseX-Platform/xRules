'use client';
// Strategy optimiser: choose the numbers in a product's rules that may vary (cut-offs, multipliers, caps, live settings),
// their ranges and steps, and the targets; the run tries settings over past applications with a bad flag and shows the
// efficient frontier, the best candidates, one candidate against Live, and Create draft (working copies; tests and approval follow).
import { NotPerformed } from '@/components/simulation/NotPerformed';
import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useMutation, useQuery } from '@tanstack/react-query';
import { ScatterChart, Scatter, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, ZAxis } from 'recharts';
import { api } from '@/lib/api';
import { namesOf, withDetails } from '@/lib/pick';
import { useCan } from '@/lib/perms';
import { PageHead, Panel, Btn, Input, fmtTime } from '@/components/pipeline/ui';
import { Select } from '@/components/ui/Select';

type Param = { id: string; label: string; kind: 'cell' | 'setting'; ruleId?: string; path?: string; from?: number; to?: number; original?: string;
  settingId?: string; settingName?: string; product?: string; current: number; min: string; max: string; step: string };
const pc = (v: number, d = 1) => `${(v * 100).toFixed(d)}%`;
const n0 = (v: number) => Math.round(v).toLocaleString('en-US');
const OBJ: Record<string, string> = { approval: 'Approval rate', limit: 'Total approved limit', profit: 'Expected profit', badrate: 'Lowest bad rate' };

function defaultRange(v: number) {
  const a = Math.abs(v); const step = a >= 100 ? 10 : a >= 10 ? 1 : a >= 1 ? 0.5 : 0.05;
  const span = a >= 100 ? 100 : a >= 10 ? 5 : a >= 1 ? 2 : 0.3;
  const r = (x: number) => String(Math.round(x * 1000) / 1000);
  return { min: r(v - span), max: r(v + span), step: r(step) };
}

export default function OptimisePage() {
  const { projectId } = useParams<{ projectId: string }>();
  const can = useCan({ projectId });
  const [runId, setRunId] = useState<string | null>(null);
  const runs = useQuery({ queryKey: ['optimisations', projectId], queryFn: () => api.get<any[]>(`/optimisations?project_id=${projectId}`) });
  const topics = useQuery({ queryKey: ['topics', projectId], queryFn: () => api.get<any[]>(`/platform/topics?project_id=${projectId}`) });
  const { data: setNames } = useQuery(namesOf('dataset', projectId)); const { data: setsFull } = useQuery({ queryKey: ['datasets', projectId], queryFn: () => api.get<any[]>(`/datasets?project_id=${projectId}`) });
  const datasets = withDetails<any>(setNames, setsFull).filter(d => d.canView);   // a run gives the rows back: only what the person may view

  const [topicId, setTopicId] = useState('');
  const [dataset, setDataset] = useState('');
  const [badField, setBadField] = useState('bad_flag');
  const [limitField, setLimitField] = useState('');
  const [approve, setApprove] = useState('Approve');
  const [objective, setObjective] = useState('approval');
  const [minApproval, setMinApproval] = useState('');
  const [maxBad, setMaxBad] = useState('3');
  const [margin, setMargin] = useState('6');
  const [loss, setLoss] = useState('75');
  const [budget, setBudget] = useState('150');
  const [name, setName] = useState('');
  const [params, setParams] = useState<Param[]>([]);
  const [filter, setFilter] = useState('');
  const [open, setOpen] = useState<string | null>(null);

  const nums = useQuery({ queryKey: ['opt-numbers', topicId], enabled: !!topicId, queryFn: () => api.get<any>(`/optimisations/numbers?topic_id=${topicId}`) });
  useEffect(() => { setParams([]); }, [topicId]);

  const toggle = (p: Omit<Param, 'min' | 'max' | 'step'>) => setParams(ps => ps.some(x => x.id === p.id) ? ps.filter(x => x.id !== p.id) : ps.length >= 8 ? ps : [...ps, { ...p, ...defaultRange(p.current) }]);
  const setP = (id: string, k: 'min' | 'max' | 'step' | 'label', v: string) => setParams(ps => ps.map(p => p.id === id ? { ...p, [k]: v } : p));

  const start = useMutation({ meta: { silent: true }, mutationFn: () => api.post<any>('/optimisations', {
    projectId, name: name || undefined, topicId, dataset, badField: badField.trim(), limitField: limitField.trim() || null,
    approve: approve.split(',').map(s => s.trim()).filter(Boolean), budget: Number(budget) || 150,
    targets: { objective, minApproval: minApproval === '' ? null : Number(minApproval) / 100, maxBadRate: maxBad === '' ? null : Number(maxBad) / 100 },
    economics: { margin: Number(margin) / 100, loss: Number(loss) / 100 },
    params: params.map(p => ({ ...p, min: Number(p.min), max: Number(p.max), step: Number(p.step) })),
  }), onSuccess: (r: any) => { setRunId(r.id); runs.refetch(); } });

  const q = filter.trim().toLowerCase();
  return (
    <div className="page-pad max-w-[1300px]">
      <PageHead title="Strategy optimiser" />

      {!!(runs.data || []).length && (
        <div className="bg-white mb-4">
          <div className="h-12 px-4 flex items-center text-[16px] border-b border-[#e0e0e0]">Runs</div>
          <table className="w-full text-[14px] border-collapse">
            <tbody>{(runs.data || []).slice(0, 8).map((r: any) => (
              <tr key={r.id} onClick={() => setRunId(r.id)} className={`border-b border-[#e0e0e0] cursor-pointer hover:bg-[#e8e8e8] ${runId === r.id ? 'bg-[#edf5ff]' : ''}`}>
                <td className="px-4 h-10">{r.name}</td><td className="px-4">{r.config?.params?.length || 0} numbers</td>
                <td className="px-4">{r.status === 'success' ? 'Done' : r.status === 'failed' ? 'Failed' : 'Running'}</td><td className="px-4 text-[#525252]">{fmtTime(r.createdAt)}</td>
              </tr>))}</tbody>
          </table>
        </div>
      )}

      <Panel title="What to optimise" className="mb-4">
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4 mb-4">
          <div><label className="block text-[12px] text-[#525252] mb-1.5">Product</label>
            <Select aria-label="Product" value={topicId} onChange={e => setTopicId(e.target.value)} className="w-full h-10"><option value="">Choose</option>{(topics.data || []).map((t: any) => <option key={t.id} value={t.id}>{t.name}</option>)}</Select></div>
          <div><label className="block text-[12px] text-[#525252] mb-1.5">Past applications</label>
            <Select aria-label="Past applications" value={dataset} onChange={e => setDataset(e.target.value)} className="w-full h-10"><option value="">Choose</option>{datasets.map(d => <option key={d.id} value={d.id}>{d.name}{d.rowCount == null ? '' : ` · ${n0(d.rowCount)} rows`}</option>)}</Select></div>
          <Input id="o-bad" label="Bad flag column" value={badField} onChange={setBadField} mono />
          <Input id="o-ok" label="Approved outcomes" value={approve} onChange={setApprove} />
          <Input id="o-limit" label="Limit in the result" value={limitField} onChange={setLimitField} mono placeholder="linetotal" />
          <div><label className="block text-[12px] text-[#525252] mb-1.5">Maximise</label>
            <Select aria-label="Maximise" value={objective} onChange={e => setObjective(e.target.value)} className="w-full h-10">{Object.entries(OBJ).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select></div>
          <Input id="o-mina" label="Approval rate at least (%)" value={minApproval} onChange={setMinApproval} />
          <Input id="o-maxb" label="Bad rate at most (%)" value={maxBad} onChange={setMaxBad} />
          <Input id="o-margin" label="Margin on a good limit (%)" value={margin} onChange={setMargin} />
          <Input id="o-loss" label="Loss on a bad limit (%)" value={loss} onChange={setLoss} />
          <Input id="o-budget" label="Settings to try" value={budget} onChange={setBudget} />
          <Input id="o-name" label="Name" value={name} onChange={setName} placeholder="Optimise" />
        </div>
      </Panel>

      {topicId && (
        <Panel title={`Numbers that may vary${params.length ? ` · ${params.length} of 8` : ''}`} className="mb-4">
          {params.length > 0 && (
            <table className="w-full text-[14px] border-collapse mb-4 tabular-nums">
              <thead><tr className="bg-[#f4f4f4] text-[12px] font-semibold text-[#525252] text-left"><th className="px-3 h-10">Name</th><th className="px-3">Where</th><th className="px-3 text-right">Live</th><th className="px-3 text-right w-28">Lowest</th><th className="px-3 text-right w-28">Highest</th><th className="px-3 text-right w-24">Step</th><th className="w-24" /></tr></thead>
              <tbody>{params.map(p => (
                <tr key={p.id} className="border-b border-[#e0e0e0]">
                  <td className="p-0"><input aria-label="Name" className="w-full h-10 px-3 bg-transparent outline-none focus:outline focus:outline-2 focus:outline-[#0f62fe]" value={p.label} onChange={e => setP(p.id, 'label', e.target.value)} /></td>
                  <td className="px-3 text-[13px] text-[#525252]">{p.kind === 'setting' ? `Live setting · ${p.product}` : p.path}</td>
                  <td className="px-3 text-right">{p.current}</td>
                  {(['min', 'max', 'step'] as const).map(k => <td key={k} className="p-0"><input aria-label={k} className="w-full h-10 px-3 text-right bg-transparent outline-none focus:outline focus:outline-2 focus:outline-[#0f62fe]" value={p[k]} onChange={e => setP(p.id, k, e.target.value)} /></td>)}
                  <td className="px-2"><button className="h-8 px-2 text-[13px] text-[#0f62fe] hover:bg-[#e8e8e8]" onClick={() => setParams(ps => ps.filter(x => x.id !== p.id))}>Remove</button></td>
                </tr>))}</tbody>
            </table>
          )}
          <Input id="o-filter" value={filter} onChange={setFilter} placeholder="Find a rule or a number" className="mb-3 max-w-[420px]" />
          <div className="border border-[#e0e0e0] divide-y divide-[#e0e0e0] max-h-[460px] overflow-y-auto">
            {(nums.data?.settings || []).filter((s: any) => !q || s.name.toLowerCase().includes(q)).map((s: any) => {
              const id = `s:${s.settingId}:${s.product}`; const on = params.some(p => p.id === id);
              return <button key={id} onClick={() => toggle({ id, label: s.name, kind: 'setting', settingId: s.settingId, settingName: s.name, product: s.product, current: s.value })}
                className={`w-full text-left px-4 h-10 text-[14px] flex items-center gap-3 hover:bg-[#e8e8e8] ${on ? 'bg-[#edf5ff]' : ''}`}><span className="w-14 text-[13px] text-[#0f62fe]">{on ? 'Chosen' : 'Vary'}</span><span>{s.name}</span><span className="text-[#525252]">Live setting · {s.product}</span><span className="ml-auto tabular-nums">{s.value}</span></button>;
            })}
            {(nums.data?.rules || []).filter((r: any) => !q || r.rule.toLowerCase().includes(q) || r.numbers.some((x: any) => x.where.toLowerCase().includes(q) || String(x.value).includes(q))).map((r: any) => (
              <div key={r.ruleId}>
                <button onClick={() => setOpen(open === r.ruleId ? null : r.ruleId)} className="w-full text-left px-4 h-10 text-[14px] flex items-center hover:bg-[#e8e8e8]">
                  <span className="font-semibold">{r.rule}</span><span className="ml-3 text-[#525252]">{r.numbers.length} numbers</span>
                  <span className="ml-auto text-[#525252]">{params.filter(p => p.ruleId === r.ruleId).length || ''}</span></button>
                {(open === r.ruleId || q) && r.numbers.filter((x: any) => !q || r.rule.toLowerCase().includes(q) || x.where.toLowerCase().includes(q) || String(x.value).includes(q)).map((x: any) => {
                  const id = `${r.ruleId}:${x.path}:${x.from}`; const on = params.some(p => p.id === id);
                  return <button key={id} onClick={() => toggle({ id, label: `${r.rule} · ${x.where} · ${x.value}`, kind: 'cell', ruleId: r.ruleId, path: x.path, from: x.from, to: x.to, original: x.text.slice(x.from, x.to), current: x.value })}
                    className={`w-full text-left pl-8 pr-4 py-2 text-[13px] flex items-start gap-3 hover:bg-[#e8e8e8] ${on ? 'bg-[#edf5ff]' : ''}`}>
                    <span className="w-14 shrink-0 text-[#0f62fe]">{on ? 'Chosen' : 'Vary'}</span><span className="w-48 shrink-0 text-[#525252] truncate">{x.where}</span>
                    <span className="font-mono break-all">{x.text.slice(Math.max(0, x.from - 50), x.from)}<b className="bg-[#d0e2ff]">{x.text.slice(x.from, x.to)}</b>{x.text.slice(x.to, x.to + 50)}</span></button>;
                })}
              </div>
            ))}
          </div>
          <div className="flex items-center gap-3 mt-4">
            <Btn onClick={() => start.mutate()} disabled={start.isPending || !params.length || !dataset || !can('products')}>{start.isPending ? 'Starting' : 'Optimise'}</Btn>
            {start.error && <span className="text-[14px] text-[#da1e28]">{String((start.error as any).message)}</span>}
          </div>
        </Panel>
      )}

      {runId && <RunView id={runId} projectId={projectId} />}
    </div>
  );
}

function RunView({ id, projectId }: { id: string; projectId: string }) {
  const run = useQuery({ queryKey: ['optimisation', id], queryFn: () => api.get<any>(`/optimisations/${id}`), refetchInterval: q => (q.state.data?.status === 'running' ? 2000 : false) });
  const can = useCan({ projectId });
  const [pick, setPick] = useState<number | null>(null);
  const r = run.data?.result; const c = run.data?.config;
  useEffect(() => { setPick(r?.best ?? null); }, [id, r?.best]);
  const cmp = useQuery({ queryKey: ['opt-cmp', id, pick], enabled: pick !== null && run.data?.status === 'success', queryFn: () => api.get<any>(`/optimisations/${id}/candidates/${pick}`) });
  const draft = useMutation({ meta: { silent: true }, mutationFn: () => api.post<any>(`/optimisations/${id}/candidates/${pick}/draft`, {}), onSuccess: () => run.refetch() });
  const front = useMemo(() => new Set<number>(r?.frontier || []), [r]);
  if (!run.data) return null;
  if (run.data.status === 'running') return <Panel title={run.data.name}><div className="text-[14px]">Running · {r?.progress ? `${r.progress.done} of ${r.progress.total} settings tried` : 'reading the applications'}</div></Panel>;
  if (run.data.status === 'failed') return <Panel title={run.data.name}><div className="text-[14px] text-[#da1e28]">{r?.error || 'Failed'}</div></Panel>;
  const pts: any[] = r.points || []; const params: any[] = c.params || [];
  const live = r.live?.metrics;
  const dot = (i: number) => ({ x: +(pts[i].m.approvalRate * 100).toFixed(2), y: +(pts[i].m.badRate * 100).toFixed(3), i });
  const others = pts.map((_, i) => i).filter(i => !front.has(i)).map(dot);
  const fr = (r.frontier || []).map(dot);
  const chosen = pick !== null && pts[pick] ? [dot(pick)] : [];
  const tgt = c.targets || {};
  return (
    <>
      <Panel title={run.data.name} className="mb-4">
        <NotPerformed of={r.notPerformed} />
        <div className="text-[14px] text-[#525252] mb-3">{r.evaluated} settings tried over {n0(r.rows)} applications in {r.seconds}s · {r.method === 'grid' ? 'every combination' : 'coordinate search then evolutionary search'} · Live is {r.live?.release || 'the working copies'}{tgt.maxBadRate != null ? ` · bad rate at most ${pc(tgt.maxBadRate)}` : ''}{tgt.minApproval != null ? ` · approval at least ${pc(tgt.minApproval)}` : ''}</div>
        <div className="h-[340px]">
          <ResponsiveContainer width="100%" height="100%">
            <ScatterChart margin={{ top: 10, right: 20, bottom: 30, left: 10 }}>
              <CartesianGrid stroke="#e0e0e0" />
              <XAxis type="number" dataKey="x" name="Approval" unit="%" domain={['auto', 'auto']} label={{ value: 'Approval rate', position: 'insideBottom', offset: -18, fontSize: 12 }} tick={{ fontSize: 12 }} />
              <YAxis type="number" dataKey="y" name="Bad rate" unit="%" domain={['auto', 'auto']} label={{ value: 'Bad rate', angle: -90, position: 'insideLeft', fontSize: 12 }} tick={{ fontSize: 12 }} />
              <ZAxis range={[36, 36]} />
              <Tooltip cursor={false} formatter={(v: any, n: any) => [`${v}%`, n]} />
              <Scatter name="Tried" data={others} fill="#c6c6c6" onClick={(d: any) => setPick(d.i)} />
              <Scatter name="Frontier" data={fr} fill="#0f62fe" line={{ stroke: '#0f62fe' }} onClick={(d: any) => setPick(d.i)} />
              {live && <Scatter name="Live" data={[{ x: +(live.approvalRate * 100).toFixed(2), y: +(live.badRate * 100).toFixed(3) }]} fill="#161616" shape="diamond" />}
              <Scatter name="Chosen" data={chosen} fill="#da1e28" shape="square" />
            </ScatterChart>
          </ResponsiveContainer>
        </div>
        <div className="flex gap-6 text-[13px] text-[#525252] mt-1"><span><span className="inline-block w-2.5 h-2.5 bg-[#0f62fe] mr-1.5" />Frontier</span><span><span className="inline-block w-2.5 h-2.5 bg-[#c6c6c6] mr-1.5" />Tried</span><span><span className="inline-block w-2.5 h-2.5 bg-[#161616] mr-1.5" />Live</span><span><span className="inline-block w-2.5 h-2.5 bg-[#da1e28] mr-1.5" />Chosen</span></div>
      </Panel>

      <div className="bg-white mb-4 overflow-x-auto">
        <div className="h-12 px-4 flex items-center text-[16px] border-b border-[#e0e0e0]">Candidates</div>
        <table className="w-full text-[14px] border-collapse tabular-nums">
          <thead><tr className="bg-[#f4f4f4] text-[12px] font-semibold text-[#525252] text-left">
            <th className="px-3 h-10">#</th><th className="px-3 text-right">Approval</th><th className="px-3 text-right">Bad rate</th><th className="px-3 text-right">Total limit</th><th className="px-3 text-right">Profit</th><th className="px-3">Meets targets</th>
            {params.map((p: any) => <th key={p.id} className="px-3 text-right max-w-[160px] truncate" title={p.label}>{p.label}</th>)}</tr></thead>
          <tbody>
            {live && <tr className="border-b border-[#e0e0e0] text-[#525252]"><td className="px-3 h-10">Live</td><td className="px-3 text-right">{pc(live.approvalRate)}</td><td className="px-3 text-right">{pc(live.badRate, 2)}</td><td className="px-3 text-right">{n0(live.totalLimit)}</td><td className="px-3 text-right">{n0(live.profit)}</td><td className="px-3" />{params.map((p: any) => <td key={p.id} className="px-3 text-right">{p.current}</td>)}</tr>}
            {(r.candidates || []).map((i: number) => { const p = pts[i]; return (
              <tr key={i} onClick={() => setPick(i)} className={`border-b border-[#e0e0e0] cursor-pointer hover:bg-[#e8e8e8] ${pick === i ? 'bg-[#edf5ff]' : ''}`}>
                <td className="px-3 h-10">{i + 1}{i === r.best ? ' · best' : ''}{front.has(i) ? ' · frontier' : ''}</td>
                <td className="px-3 text-right">{pc(p.m.approvalRate)}</td><td className="px-3 text-right">{pc(p.m.badRate, 2)}</td><td className="px-3 text-right">{n0(p.m.totalLimit)}</td><td className="px-3 text-right">{n0(p.m.profit)}</td>
                <td className="px-3">{p.f ? 'Yes' : 'No'}</td>
                {p.v.map((v: number, k: number) => <td key={k} className={`px-3 text-right ${v !== params[k]?.current ? 'font-semibold' : 'text-[#525252]'}`}>{v}</td>)}
              </tr>); })}
          </tbody>
        </table>
      </div>

      {pick !== null && pts[pick] && (
        <Panel title={`Candidate ${pick + 1} against Live`} className="mb-4">
          <div className="grid gap-6 lg:grid-cols-2">
            <table className="w-full text-[14px] border-collapse tabular-nums">
              <thead><tr className="bg-[#f4f4f4] text-[12px] font-semibold text-[#525252] text-left"><th className="px-3 h-10">Number</th><th className="px-3 text-right">Live</th><th className="px-3 text-right">Candidate</th></tr></thead>
              <tbody>{params.map((p: any, k: number) => { const v = pts[pick].v[k]; return <tr key={p.id} className="border-b border-[#e0e0e0]"><td className="px-3 h-10">{p.label}</td><td className="px-3 text-right">{p.current}</td><td className={`px-3 text-right ${v !== p.current ? 'font-semibold text-[#0043ce]' : ''}`}>{v}</td></tr>; })}</tbody>
            </table>
            <div className="text-[14px]">
              {!cmp.data ? <div className="text-[#525252]">{cmp.error ? String((cmp.error as any).message) : 'Running Live and this candidate over the applications'}</div> : (
                <table className="w-full border-collapse tabular-nums">
                  <thead><tr className="bg-[#f4f4f4] text-[12px] font-semibold text-[#525252] text-left"><th className="px-3 h-10" /><th className="px-3 text-right">Live</th><th className="px-3 text-right">Candidate</th></tr></thead>
                  <tbody>
                    {[['Approved', (m: any) => `${n0(m.approved)} · ${pc(m.approvalRate)}`], ['Bad rate', (m: any) => `${m.bads} · ${pc(m.badRate, 2)}`], ['Total limit', (m: any) => n0(m.totalLimit)], ['Profit', (m: any) => n0(m.profit)]].map(([k, f]: any) =>
                      <tr key={k} className="border-b border-[#e0e0e0]"><td className="px-3 h-10">{k}</td><td className="px-3 text-right">{f(cmp.data.live)}</td><td className="px-3 text-right">{f(cmp.data.candidate)}</td></tr>)}
                    <tr className="border-b border-[#e0e0e0]"><td className="px-3 h-10">Now approved</td><td /><td className="px-3 text-right">{cmp.data.moves.nowApproved} · {cmp.data.moves.badsIn} bad</td></tr>
                    <tr className="border-b border-[#e0e0e0]"><td className="px-3 h-10">Now declined</td><td /><td className="px-3 text-right">{cmp.data.moves.nowDeclined} · {cmp.data.moves.badsOut} bad</td></tr>
                    {c.limitField && <tr className="border-b border-[#e0e0e0]"><td className="px-3 h-10">Limit up / down</td><td /><td className="px-3 text-right">{cmp.data.moves.limitUp} / {cmp.data.moves.limitDown}</td></tr>}
                  </tbody>
                </table>
              )}
            </div>
          </div>
          <div className="flex items-center gap-3 mt-4">
            {can('products', 'edit', { topicId: c.topicId }) && <Btn onClick={() => draft.mutate()} disabled={draft.isPending || !!r.draft}>{draft.isPending ? 'Writing the draft' : 'Create draft from this'}</Btn>}
            {draft.error && <span className="text-[14px] text-[#da1e28]">{String((draft.error as any).message)}</span>}
          </div>
          {r.draft && (
            <div className="mt-3 text-[14px]">
              <div className="mb-1">Draft written from candidate {r.draft.candidate + 1} · {r.draft.by} · {fmtTime(r.draft.at)}</div>
              {r.draft.rules.map((x: any) => <div key={x.ruleId}><Link className="text-[#0f62fe] hover:underline" href={`/p/${projectId}/rules/${x.ruleId}`}>{x.rule}</Link> · {x.changes.map((ch: any) => `${ch.from} → ${ch.to}`).join(', ')}</div>)}
              {r.draft.settingsRequest && <div>Live settings sent for approval · <Link className="text-[#0f62fe] hover:underline" href={`/p/${projectId}/live-parameters`}>Live settings</Link></div>}
            </div>
          )}
        </Panel>
      )}
    </>
  );
}
