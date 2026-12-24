'use client';
// Strategy optimiser: choose the numbers in a product's rules that may vary (cut-offs, multipliers, caps, live settings),
// their ranges and steps, and the targets; the run tries settings over past applications with a bad flag and shows the
// efficient frontier, the best candidates, one candidate against Live, and Create draft (working copies; tests and approval follow).
import { NotPerformed } from '@/components/simulation/NotPerformed';
import { amountOf, badColumn, columnsQuery, numberResults } from '@/components/simulation/run-fields';
import { useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useMutation, useQuery } from '@tanstack/react-query';
import { ScatterChart, Scatter, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, ZAxis } from 'recharts';
import { api } from '@/lib/api';
import { namesOf, withDetails } from '@/lib/pick';
import { useCan } from '@/lib/perms';
import { useTerms } from '@/lib/terms';
import { PageHead, Panel, Btn, Input, Notice, SearchBox, Table, Td, fmtTime } from '@/components/pipeline/ui';
import { Empty, Status } from '@/components/ui/frame';
import { Select } from '@/components/ui/Select';

type Param = { id: string; label: string; kind: 'cell' | 'setting'; ruleId?: string; path?: string; from?: number; to?: number; original?: string;
  settingId?: string; settingName?: string; product?: string; current: number; min: string; max: string; step: string };
const pc = (v: number, d = 1) => `${(v * 100).toFixed(d)}%`;
const n0 = (v: number) => Math.round(v).toLocaleString('en-US');
const OBJ: Record<string, string> = { approval: 'Highest approval rate', limit: 'Highest total approved limit', profit: 'Highest expected profit', badrate: 'Lowest bad rate' };
const RUN: Record<string, { tone: 'pass' | 'fail' | 'attn'; words: string }> = { success: { tone: 'pass', words: 'Done' }, failed: { tone: 'fail', words: 'Failed' }, running: { tone: 'attn', words: 'Running' } };
const MOST = 8;
const small = 'text-[12px] leading-4 text-[#6f6f6f]';
const word = 'block text-[12px] text-[#525252] mb-1.5';
const isNum = (s: string) => s.trim() !== '' && Number.isFinite(Number(s));
const plain = (s: string) => s.replace(/[,\s]/g, '');   // 1,500,000
/** What keeps a chosen number from being varied; '' = nothing. */
const rangeFault = (p: Param) => (!isNum(p.min) || !isNum(p.max) || !isNum(p.step) ? 'needs a lowest, a highest and a step' : Number(p.min) > Number(p.max) ? 'has its lowest above its highest' : '');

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
  const runs = useQuery({ queryKey: ['optimisations', projectId], queryFn: () => api.get<any[]>(`/optimisations?project_id=${projectId}`), refetchInterval: q => ((q.state.data || []).some((r: any) => r.status === 'running') ? 5000 : false) });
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
  const [lineCap, setLineCap] = useState('');
  const [maxTotal, setMaxTotal] = useState('');
  const [sample, setSample] = useState('');
  const [margin, setMargin] = useState('6');
  const [loss, setLoss] = useState('75');
  const [budget, setBudget] = useState('150');
  const [name, setName] = useState('');
  const [params, setParams] = useState<Param[]>([]);
  const [filter, setFilter] = useState('');
  const [open, setOpen] = useState<string | null>(null);

  const nums = useQuery({ queryKey: ['opt-numbers', topicId], enabled: !!topicId, queryFn: () => api.get<any>(`/optimisations/numbers?topic_id=${topicId}`) });
  useEffect(() => { setParams([]); }, [topicId]);
  // the fields to choose from: the numbers the product answers with, and the columns of the data set
  const { data: topic, isError: noTopic } = useQuery({ queryKey: ['topic', topicId], enabled: !!topicId, queryFn: () => api.get<any>(`/platform/topics/${topicId}`) });
  const { label } = useTerms(projectId); const results = useMemo(() => numberResults(topic), [topic]);
  useEffect(() => { setLineCap(''); setLimitField(amountOf(results)); }, [topicId, topic?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const columns = useQuery(columnsQuery(projectId, datasets.find(d => d.id === dataset))); const cols = columns.data;
  useEffect(() => { if (cols?.length) setBadField(v => (cols.some(c => c.name === v) ? v : badColumn(cols))); }, [cols]);

  const toggle = (p: Omit<Param, 'min' | 'max' | 'step'>) => setParams(ps => ps.some(x => x.id === p.id) ? ps.filter(x => x.id !== p.id) : ps.length >= MOST ? ps : [...ps, { ...p, ...defaultRange(p.current) }]);
  const setP = (id: string, k: 'min' | 'max' | 'step' | 'label', v: string) => setParams(ps => ps.map(p => p.id === id ? { ...p, [k]: v } : p));

  const start = useMutation({ meta: { silent: true }, mutationFn: () => api.post<any>('/optimisations', {
    projectId, name: name || undefined, topicId, dataset, badField: badField.trim(), limitField: limitField.trim() || null,
    approve: approve.split(',').map(s => s.trim()).filter(Boolean), budget: Number(budget) || 150, sample: Number(plain(sample)) || undefined,
    targets: { objective, minApproval: minApproval === '' ? null : Number(minApproval) / 100, maxBadRate: maxBad === '' ? null : Number(maxBad) / 100, lineCap: lineCap.trim() || null, maxTotalLimit: plain(maxTotal) === '' ? null : Number(plain(maxTotal)) },
    economics: { margin: Number(margin) / 100, loss: Number(loss) / 100 },
    params: params.map(p => ({ ...p, min: Number(p.min), max: Number(p.max), step: Number(p.step) })),
  }), onSuccess: (r: any) => { setRunId(r.id); runs.refetch(); } });

  const q = filter.trim().toLowerCase();
  const byLimit = objective === 'limit' || objective === 'profit' || !!lineCap.trim() || !!plain(maxTotal);   // each of them reads the limit in the result
  const faulty = params.find(rangeFault);
  const why = !can('products') ? 'Your teams may not start a run' : !topicId ? 'Choose a product' : !dataset ? 'Choose past applications' : !cols && !columns.isError ? 'Reading the columns of the data set' : !badField.trim() ? 'Choose the bad flag column'
    : byLimit && !limitField.trim() ? 'Choose the limit in the result' : plain(maxTotal) && !(Number(plain(maxTotal)) >= 0) ? 'Total limit at most needs a number' : plain(sample) && !/^[1-9]\d*$/.test(plain(sample)) ? 'Applications to use needs a whole number' : !params.length ? 'Choose a number that may vary' : faulty ? `${faulty.label} ${rangeFault(faulty)}` : '';
  const productName = (id?: string) => (topics.data || []).find((t: any) => t.id === id)?.name;
  const dataName = (id?: string) => (setNames || []).find(d => d.id === id)?.name;
  const view = useRef<HTMLDivElement>(null);
  useEffect(() => { if (runId) view.current?.scrollIntoView?.({ block: 'start' }); }, [runId]);
  // a product whose rules name no number (a flow answers for it), or that could not be read, leaves the name to be typed
  const field = (id: string, title: string, value: string, set: (v: string) => void, none: string, not = '') => ((topic || noTopic) && !results.length ? <Input id={id} label={title} value={value} onChange={set} mono />
    : <div><label htmlFor={id} className={word}>{title}</label>
      <Select id={id} value={value} onChange={e => set(e.target.value)} disabled={!topic} className="w-full h-10"><option value="">{none}</option>{results.filter(x => x.value !== not).map(x => <option key={x.value} value={x.value}>{x.label === x.value ? label(x.value) : x.label}</option>)}</Select></div>);
  const limitInput = field('o-limit', 'Limit in the result', limitField, v => { setLimitField(v); if (v === lineCap) setLineCap(''); }, byLimit ? 'Choose' : 'None');
  return (
    <div className="page-pad">
      <PageHead title="Strategy optimiser"
        actions={why ? <span id="o-why" className="text-[13px] text-[#525252]">{why}</span> : undefined}
        primary={<Btn onClick={() => start.mutate()} aria-describedby={why ? 'o-why' : undefined} disabled={start.isPending || !!why || !params.length || !dataset || !can('products')}>{start.isPending ? 'Starting' : 'Optimise'}</Btn>} />
      {start.error && <div className="mb-4"><Notice kind="error">{String((start.error as any).message)}</Notice></div>}

      <div className="panel-box max-w-[760px] mb-8 divide-y divide-[#e0e0e0]">
        <section className="p-4 space-y-4">
          <h2 className="m-0 text-[15px] font-semibold text-[#161616]">From</h2>
          <div><label className={word}>Product</label>
            <Select aria-label="Product" value={topicId} onChange={e => setTopicId(e.target.value)} className="w-full h-10"><option value="">Choose</option>{(topics.data || []).map((t: any) => <option key={t.id} value={t.id}>{t.name}</option>)}</Select></div>
          <div><label className={word}>Past applications</label>
            <Select aria-label="Past applications" value={dataset} onChange={e => setDataset(e.target.value)} className="w-full h-10"><option value="">Choose</option>{datasets.map(d => <option key={d.id} value={d.id}>{d.name}{d.rowCount == null ? '' : ` · ${n0(d.rowCount)} rows`}</option>)}</Select>
            {!!setNames && !datasets.length && <div className="mt-1.5 text-[13px] text-[#525252]">No data set here yet. <Link className="text-[#0f62fe] hover:underline" href={`/p/${projectId}/data-sets`}>Open data sets</Link></div>}</div>
          {columns.isError || (cols && !cols.length) ? <Input id="o-bad" label="Bad flag column" value={badField} onChange={setBadField} mono />
            : <div><label htmlFor="o-bad" className={word}>Bad flag column</label>
              <Select id="o-bad" value={cols ? badField : ''} onChange={e => setBadField(e.target.value)} disabled={!cols} className="w-full h-10"><option value="">Choose</option>{(cols || []).map(c => <option key={c.name} value={c.name}>{c.name}</option>)}</Select></div>}
        </section>

        <section className="p-4 space-y-4">
          <h2 className="m-0 text-[15px] font-semibold text-[#161616]">Towards</h2>
          <div><label className={word}>Measure</label>
            <Select aria-label="Measure" value={objective} onChange={e => setObjective(e.target.value)} className="w-full h-10">{Object.entries(OBJ).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select></div>
          {byLimit && limitInput}
          <Input id="o-ok" label="Outcomes that count as approved" value={approve} onChange={setApprove} placeholder="Approve, Approve with conditions" />
        </section>

        <section className="p-4 space-y-4">
          <h2 className="m-0 text-[15px] font-semibold text-[#161616]">Within</h2>
          <div className="grid gap-4 sm:grid-cols-2">
            <Input id="o-maxb" label="Bad rate at most (%)" value={maxBad} onChange={setMaxBad} />
            <Input id="o-mina" label="Approval rate at least (%)" value={minApproval} onChange={setMinApproval} />
            {field('o-cap', 'Line never above', lineCap, setLineCap, 'None', limitField)}
            <Input id="o-maxt" label="Total limit at most" value={maxTotal} onChange={setMaxTotal} />
          </div>
          <div>
            <div className={word}>Numbers that may vary{params.length ? ` · ${params.length} of ${MOST}` : ''}</div>
            {!topicId && <div className="text-[14px] text-[#6f6f6f]">Choose a product first</div>}
            {topicId && nums.isLoading && <div className="text-[14px] text-[#6f6f6f]">Reading the numbers in its rules</div>}
            {topicId && nums.data && !(nums.data.settings || []).length && !(nums.data.rules || []).length && <div className="text-[14px] text-[#6f6f6f]">The rules of this product hold no numbers</div>}
          </div>
          {params.length > 0 && (
            <ul className="m-0 p-0 list-none divide-y divide-[#e0e0e0] border-t border-[#e0e0e0]">
              {params.map(p => (
                <li key={p.id} className="py-4 space-y-3">
                  <div className="flex items-end gap-2">
                    <Input id={`o-n-${p.id}`} className="flex-1 min-w-0" label={`${p.kind === 'setting' ? `Live setting · ${p.product}` : 'Number in a rule'} · now ${p.current}`} value={p.label} onChange={(v: string) => setP(p.id, 'label', v)} />
                    <Btn type="button" kind="ghost" aria-label={`Remove ${p.label}`} onClick={() => setParams(ps => ps.filter(x => x.id !== p.id))}>Remove</Btn>
                  </div>
                  <div className="grid grid-cols-3 gap-3">
                    {([['min', 'Lowest'], ['max', 'Highest'], ['step', 'Step']] as const).map(([k, l]) => <Input key={k} id={`o-${k}-${p.id}`} label={l} value={p[k]} onChange={(v: string) => setP(p.id, k, v)} />)}
                  </div>
                </li>))}
            </ul>
          )}
          {!!nums.data && !!((nums.data.settings || []).length || (nums.data.rules || []).length) && <>
          <SearchBox label="Find a rule or a number" placeholder="Find a rule or a number" value={filter} onChange={setFilter} />
          <div className="border-y border-[#e0e0e0] divide-y divide-[#e0e0e0] max-h-[360px] overflow-y-auto">
            {(nums.data?.settings || []).filter((s: any) => !q || s.name.toLowerCase().includes(q)).map((s: any) => {
              const id = `s:${s.settingId}:${s.product}`; const on = params.some(p => p.id === id);
              return <button type="button" key={id} disabled={!on && params.length >= MOST} onClick={() => toggle({ id, label: s.name, kind: 'setting', settingId: s.settingId, settingName: s.name, product: s.product, current: s.value })}
                className={`w-full text-left px-4 min-h-10 py-1.5 text-[14px] flex items-center gap-3 hover:bg-[#e8e8e8] disabled:opacity-40 ${on ? 'bg-[#edf5ff]' : ''}`}><span className="w-14 text-[13px] text-[#0f62fe]">{on ? 'Chosen' : 'Vary'}</span><span>{s.name}</span><span className="text-[#525252]">Live setting · {s.product}</span><span className="ml-auto tabular-nums">{s.value}</span></button>;
            })}
            {(nums.data?.rules || []).filter((r: any) => !q || r.rule.toLowerCase().includes(q) || r.numbers.some((x: any) => x.where.toLowerCase().includes(q) || String(x.value).includes(q))).map((r: any) => (
              <div key={r.ruleId}>
                <button type="button" aria-expanded={open === r.ruleId || !!q} onClick={() => setOpen(open === r.ruleId ? null : r.ruleId)} className="w-full text-left px-4 min-h-10 py-1.5 text-[14px] flex items-center hover:bg-[#e8e8e8]">
                  <span className="font-semibold">{r.rule}</span><span className="ml-3 text-[#525252]">{r.numbers.length} numbers</span>
                  <span className="ml-auto text-[#525252]">{params.some(p => p.ruleId === r.ruleId) ? `${params.filter(p => p.ruleId === r.ruleId).length} chosen` : ''}</span></button>
                {(open === r.ruleId || q) && r.numbers.filter((x: any) => !q || r.rule.toLowerCase().includes(q) || x.where.toLowerCase().includes(q) || String(x.value).includes(q)).map((x: any) => {
                  const id = `${r.ruleId}:${x.path}:${x.from}`; const on = params.some(p => p.id === id);
                  return <button type="button" key={id} disabled={!on && params.length >= MOST} onClick={() => toggle({ id, label: `${r.rule} · ${x.where} · ${x.value}`, kind: 'cell', ruleId: r.ruleId, path: x.path, from: x.from, to: x.to, original: x.text.slice(x.from, x.to), current: x.value })}
                    className={`w-full text-left pl-8 pr-4 py-2 text-[13px] flex flex-wrap items-start gap-x-3 gap-y-1 hover:bg-[#e8e8e8] disabled:opacity-40 ${on ? 'bg-[#edf5ff]' : ''}`}>
                    <span className="w-14 shrink-0 text-[#0f62fe]">{on ? 'Chosen' : 'Vary'}</span><span className="w-48 shrink-0 text-[#525252]">{x.where}</span>
                    <span className="flex-1 min-w-[180px] font-mono break-all">{x.text.slice(Math.max(0, x.from - 50), x.from)}<b className="bg-[#d0e2ff]">{x.text.slice(x.from, x.to)}</b>{x.text.slice(x.to, x.to + 50)}</span></button>;
                })}
              </div>
            ))}
          </div>
          </>}
        </section>

        <details className="px-4 py-2">
          <summary className="h-8 flex items-center cursor-pointer text-[14px] text-[#0f62fe]">More options</summary>
          <div className="pt-2 pb-2 space-y-4">
            {!byLimit && limitInput}
            <div className="grid gap-4 sm:grid-cols-2">
              <Input id="o-margin" label="Margin on a good limit (%)" value={margin} onChange={setMargin} />
              <Input id="o-loss" label="Loss on a bad limit (%)" value={loss} onChange={setLoss} />
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <Input id="o-budget" label="Settings to try" value={budget} onChange={setBudget} />
              <Input id="o-sample" label="Applications to use" value={sample} onChange={setSample} />
            </div>
            <Input id="o-name" label="Name of the run" value={name} onChange={setName} placeholder="Optimise" />
          </div>
        </details>
      </div>

      <section className="mb-8">
        <h2 className="m-0 mb-2 text-[16px] font-semibold text-[#161616]">Runs</h2>
        <Table head={['Name', { label: 'Status', width: '140px' }, { label: 'Started', width: '200px' }]}
          empty={runs.data && !runs.data.length ? <Empty>No runs yet</Empty> : null}>
          {(runs.data || []).map((r: any) => { const st = RUN[r.status] || RUN.running; const from = [productName(r.config?.topicId), dataName(r.config?.dataset), `${r.config?.params?.length || 0} numbers`].filter(Boolean).join(' · ');
            return (
              <tr key={r.id} onClick={() => setRunId(r.id)} aria-current={runId === r.id ? 'true' : undefined} className="cursor-pointer hover:bg-[#f4f4f4]">
                <Td className="!whitespace-normal py-1.5"><button type="button" className="text-left text-[#0f62fe] hover:underline">{r.name}</button><div className={small}>{from}</div></Td>
                <Td><Status tone={st.tone}>{st.words}</Status></Td><Td className="text-[#525252]">{fmtTime(r.createdAt)}</Td>
              </tr>); })}
        </Table>
      </section>

      <div ref={view} style={{ scrollMarginTop: 'calc(var(--head-h, 0px) + 16px)' }}>{runId && <RunView id={runId} projectId={projectId} />}</div>
    </div>
  );
}

function RunView({ id, projectId }: { id: string; projectId: string }) {
  const run = useQuery({ queryKey: ['optimisation', id], queryFn: () => api.get<any>(`/optimisations/${id}`), refetchInterval: q => (q.state.data?.status === 'running' ? 2000 : false) });
  const can = useCan({ projectId }); const { label } = useTerms(projectId);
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
        <div className="text-[14px] text-[#525252] mb-3">{r.evaluated} settings tried over {n0(r.rows)} applications{r.method === 'grid' ? ', every combination' : ''} · Live is {r.live?.release || 'the working copies'}{tgt.maxBadRate != null ? ` · bad rate at most ${pc(tgt.maxBadRate)}` : ''}{tgt.minApproval != null ? ` · approval at least ${pc(tgt.minApproval)}` : ''}{tgt.lineCap ? ` · line never above ${label(tgt.lineCap)}` : ''}{tgt.maxTotalLimit != null ? ` · total limit at most ${n0(tgt.maxTotalLimit)}` : ''}</div>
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

      <section className="my-8">
        <h2 className="m-0 mb-2 text-[16px] font-semibold text-[#161616]">Candidates</h2>
        <Table search={false} head={['Candidate', { label: 'Approval', right: true }, { label: 'Bad rate', right: true }, { label: 'Total limit', right: true }, ...(tgt.lineCap ? [{ label: 'Over the limit', right: true }] : []), { label: 'Profit', right: true }, 'Targets']}
          empty={(r.candidates || []).length ? null : <Empty>No setting could be tried without errors</Empty>}>
          {live && <tr className="text-[#525252]"><Td>Live</Td><Td className="text-right">{pc(live.approvalRate)}</Td><Td className="text-right">{pc(live.badRate, 2)}</Td><Td className="text-right">{n0(live.totalLimit)}</Td>{tgt.lineCap && <Td className="text-right">{n0(live.overLimit || 0)}</Td>}<Td className="text-right">{n0(live.profit)}</Td><Td /></tr>}
          {(r.candidates || []).map((i: number) => { const p = pts[i]; const mark = [i === r.best && 'Best', front.has(i) && 'on the frontier'].filter(Boolean).join(', '); return (
            <tr key={i} onClick={() => setPick(i)} aria-current={pick === i ? 'true' : undefined} className="cursor-pointer hover:bg-[#f4f4f4]">
              <Td className="py-1.5"><button type="button" className="text-left text-[#0f62fe] hover:underline">Candidate {i + 1}</button>{mark && <div className={small}>{mark[0].toUpperCase() + mark.slice(1)}</div>}</Td>
              <Td className="text-right">{pc(p.m.approvalRate)}</Td><Td className="text-right">{pc(p.m.badRate, 2)}</Td><Td className="text-right">{n0(p.m.totalLimit)}</Td>{tgt.lineCap && <Td className="text-right">{n0(p.m.overLimit || 0)}</Td>}<Td className="text-right">{n0(p.m.profit)}</Td>
              <Td>{p.f ? 'Met' : 'Missed'}</Td>
            </tr>); })}
        </Table>
      </section>

      {pick !== null && pts[pick] && (
        <section className="mb-8">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-3">
            <h2 className="m-0 text-[16px] font-semibold text-[#161616]">Candidate {pick + 1} against Live</h2>
            {can('products', 'edit', { topicId: c.topicId }) && <Btn kind="tertiary" onClick={() => draft.mutate()} disabled={draft.isPending || !!r.draft}>{draft.isPending ? 'Writing the draft' : 'Create draft from this'}</Btn>}
          </div>
          {draft.error && <div className="mb-4"><Notice kind="error">{String((draft.error as any).message)}</Notice></div>}
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
            <Table search={false} head={['Number', { label: 'Live', right: true }, { label: 'Candidate', right: true }]}>
              {params.map((p: any, k: number) => { const v = pts[pick].v[k]; return <tr key={p.id}><Td className="!whitespace-normal">{p.label}</Td><Td className="text-right">{p.current}</Td><Td className={`text-right ${v !== p.current ? 'font-semibold text-[#0043ce]' : ''}`}>{v}</Td></tr>; })}
            </Table>
            <div className="min-w-0 text-[14px]">
              {!cmp.data ? <div className="text-[#525252]">{cmp.error ? String((cmp.error as any).message) : 'Running Live and this candidate over the applications'}</div> : (
                <Table search={false} head={['', { label: 'Live', right: true }, { label: 'Candidate', right: true }]}>
                    {[['Approved', (m: any) => `${n0(m.approved)} · ${pc(m.approvalRate)}`], ['Bad rate', (m: any) => `${m.bads} · ${pc(m.badRate, 2)}`], ['Total limit', (m: any) => n0(m.totalLimit)], ...(tgt.lineCap ? [['Over the limit', (m: any) => n0(m.overLimit || 0)]] : []), ['Profit', (m: any) => n0(m.profit)]].map(([k, f]: any) =>
                      <tr key={k}><Td>{k}</Td><Td className="text-right">{f(cmp.data.live)}</Td><Td className="text-right">{f(cmp.data.candidate)}</Td></tr>)}
                    <tr><Td>Now approved</Td><Td /><Td className="text-right">{cmp.data.moves.nowApproved} · {cmp.data.moves.badsIn} bad</Td></tr>
                    <tr><Td>Now declined</Td><Td /><Td className="text-right">{cmp.data.moves.nowDeclined} · {cmp.data.moves.badsOut} bad</Td></tr>
                    {c.limitField && <tr><Td>Limit up / down</Td><Td /><Td className="text-right">{cmp.data.moves.limitUp} / {cmp.data.moves.limitDown}</Td></tr>}
                </Table>
              )}
            </div>
          </div>
          {r.draft && (
            <div className="mt-3 text-[14px]">
              <div className="mb-1">Draft written from candidate {r.draft.candidate + 1} · {r.draft.by} · {fmtTime(r.draft.at)}</div>
              {r.draft.rules.map((x: any) => <div key={x.ruleId}><Link className="text-[#0f62fe] hover:underline" href={`/p/${projectId}/rules/${x.ruleId}`}>{x.rule}</Link> · {x.changes.map((ch: any) => `${ch.from} → ${ch.to}`).join(', ')}</div>)}
              {r.draft.settingsRequest && <div>Live settings sent for approval · <Link className="text-[#0f62fe] hover:underline" href={`/p/${projectId}/live-parameters`}>Live settings</Link></div>}
            </div>
          )}
        </section>
      )}
    </>
  );
}
