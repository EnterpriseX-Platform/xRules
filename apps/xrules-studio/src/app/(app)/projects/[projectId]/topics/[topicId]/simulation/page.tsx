'use client';
import { appLocale } from '@/lib/locale';
// Simulation, in steps on one page: 1 What to run (one version, or compare up to four) · 2 Data · 3 Measures · 4 Run ·
// 5 Results as a dashboard (blank, a saved one, or a starter; the last one used for this product opens by default).
// A run decides every row of the data with each version; the results are kept per row so the dashboard
// works them out on the server. A run can go with an approval as evidence, be exported, and run again on a schedule.
import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useParams, useRouter, useSearchParams } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { NoView, notYours } from '@/components/layout/NoView';
import { Btn, PageHead, Panel, Notice, Input, TextArea, DropZone, fileToBase64, Table, Td } from '@/components/pipeline/ui';
import { Empty, Steps } from '@/components/ui/frame';
import { Dropdown } from '@/components/pipeline/Dropdown';
import { MoreOptions } from '@/components/pipeline/MoreOptions';
import { Tick } from '@/lib/tick';
import { useCan, usePerms } from '@/lib/perms';
import { useAuth } from '@/lib/store';
import { itemIn, mayAttach } from '@/components/simulation/may-attach';
import { progressText, n0, pc, STATUS, RunsTable } from '@/components/simulation/SimRun';
import { guessField, measureFields } from '@/components/simulation/measure-fields';
import { lossGiven } from '@/components/simulation/figures';
import { Impact } from '@/components/simulation/Impact';
import { useTopicMakes } from '@/lib/topicMakes';
import { useSegments } from '@/lib/segments';
import { useTerms } from '@/lib/terms';
import { RunSegments, TakeSample } from '@/components/segments/Segments';
import { useDevMode } from '@/lib/devmode';
import { Dashboard, useDashboards } from '@/components/dash/Dashboard';
import { blankDashboard, Dash } from '@/components/dash/model';

const STEPS = ['What to run', 'Data', 'Measures', 'Run', 'Results'];
const KPIS = [
  { id: 'approval', label: 'Approval rate' }, { id: 'limit', label: 'Average limit' }, { id: 'bad', label: 'Expected bad rate' },
  { id: 'reasons', label: 'Reason mix' }, { id: 'swaps', label: 'Swaps', compare: true }, { id: 'segments', label: 'By segment' }, { id: 'score', label: 'Score distribution' },
];

const lbl = 'block text-[12px] text-[#525252] mb-1.5';
/** One question of the form: a heading and its answers in one column. */
const Question = ({ title, children }: { title: string; children: React.ReactNode }) => <section className="max-w-[640px]"><h2 className="m-0 mb-4 text-[16px] font-semibold text-[#161616]">{title}</h2><div className="space-y-4">{children}</div></section>;

/** Among what a run is broken down by, a segment of the project; the others are fields. */
const named = (s: string) => s.startsWith('segment:');

export default function SimulationPage() {
  const { projectId, topicId } = useParams<{ projectId: string; topicId: string }>();
  const sp = useSearchParams(); const router = useRouter(); const perms = usePerms(); const qc = useQueryClient();   // a run changes nothing: anyone who may open the project; a query needs the right to change it
  const runId = sp.get('run');
  const { data: topic, error } = useQuery({ queryKey: ['topic', topicId], queryFn: () => api.get<any>(`/platform/topics/${topicId}`) });
  const can = useCan({ projectId }); const mayEdit = !!topic && can('products', 'edit', { product: topic.product, topicId }); const me = useAuth(s => s.user);
  const { data: o } = useQuery({ queryKey: ['sim-options', topicId], queryFn: () => api.get<any>(`/platform/sim-runs/options?topic_id=${topicId}`) });
  const { data: runs = [], isFetched: runsRead } = useQuery({ queryKey: ['sim-runs', projectId, topicId], queryFn: () => api.get<any[]>(`/platform/sim-runs?project_id=${projectId}&topic_id=${topicId}`), refetchInterval: 10000 });
  const { data: run } = useQuery({ queryKey: ['sim-run', runId], queryFn: () => api.get<any>(`/platform/sim-runs/${runId}`), enabled: !!runId,
    refetchInterval: q => (['QUEUED', 'RUNNING'].includes((q.state.data as any)?.status) ? 2000 : false) });
  const [step, setStep] = useState(0);
  // 1 what to run
  const [vers, setVers] = useState<string[]>([]);
  // 2 data
  const [srcKind, setSrcKind] = useState<'dataset' | 'file' | 'sql' | 'traffic'>('dataset');
  const [ds, setDs] = useState(''); const [fileId, setFileId] = useState(''); const [conn, setConn] = useState(''); const [sql, setSql] = useState(''); const [days, setDays] = useState('7');
  const [limit, setLimit] = useState(''); const [day, setDay] = useState(''); const [sample, setSample] = useState(false);
  // 3 measures
  const [approve, setApprove] = useState(''); const [line, setLine] = useState(''); const [risk, setRisk] = useState(''); const [rate, setRate] = useState(''); const [lgd, setLgd] = useState('75');
  const makes = useTopicMakes(topicId); const measured = useMemo(() => measureFields(makes.made), [topic]); // eslint-disable-line react-hooks/exhaustive-deps
  // the limit, the interest rate and the risk are chosen by their names; what the person chooses stays
  useEffect(() => { if (makes.ready) { setLine(guessField(measured, 'limit')); setRisk(guessField(measured, 'risk')); setRate(guessField(measured, 'rate')); } }, [makes.ready, topicId]); // eslint-disable-line react-hooks/exhaustive-deps
  const [dev] = useDevMode(); const { label } = useTerms(projectId); const fieldPick = [{ value: '', label: 'None' }, ...measured.map(x => (x.label === x.value ? { ...x, label: label(x.value) } : x))];
  const { data: segments = [] } = useSegments(projectId);
  const [segs, setSegs] = useState<string[]>([]); const [kpis, setKpis] = useState<string[]>(KPIS.map(k => k.id)); const [custom, setCustom] = useState<{ name: string; expr: string }[]>([]);
  useEffect(() => { if (!o) return; setVers(v => (v.length ? v : [(o.versions.find((x: any) => x.ref === 'live') || o.versions[0])?.ref].filter(Boolean)));
    setDs(x => x || o.datasets[0]?.slug || ''); setApprove(x => x || o.approve[0] || 'Approve'); }, [o]);
  useEffect(() => { if (runId && run) setStep(['COMPLETED'].includes(run.status) ? 4 : 3); }, [runId, run?.status]); // eslint-disable-line react-hooks/exhaustive-deps
  const source = srcKind === 'file' ? { kind: 'file', fileId } : srcKind === 'sql' ? { kind: 'sql', connection: conn, sql } : srcKind === 'traffic' ? { kind: 'traffic', days: Number(days) || 7, topicId } : { kind: 'dataset', dataset: ds };
  const dataReady = srcKind === 'dataset' ? !!ds : srcKind === 'file' ? !!fileId : srcKind === 'sql' ? !!conn && !!sql.trim() : true;
  const { data: f } = useQuery({ queryKey: ['sim-fields', projectId, JSON.stringify(source)], queryFn: () => api.post<any>('/platform/sim-runs/fields', { projectId, source }), enabled: step >= 2 && dataReady });
  // a run that did not start leaves the person at the measures, with the reason and the button to try again
  const start = useMutation({ meta: { silent: true }, onError: () => setStep(2), mutationFn: () => api.post<any>('/platform/sim-runs', { topicId, source, versions: vers, approve: approve.split(',').map(s => s.trim()).filter(Boolean), lineField: line.trim() || null, riskField: risk.trim() || null, rateField: rate.trim() || null, lgd: lossGiven(lgd),
    segments: segs.filter(s => !named(s)).map(field => ({ field })), named: segs.filter(named).map(s => s.slice(8)), limit: Number(limit.replace(/,/g, '')) || undefined, decisionDate: day.trim() || undefined }),
    onSuccess: (r: any) => { qc.invalidateQueries({ queryKey: ['sim-runs'] }); try { sessionStorage.setItem(`sim-kpis-${r.id}`, JSON.stringify({ kpis, custom })); } catch { /* private window */ } router.push(`/p/${projectId}/topics/${topicId}/simulation?run=${r.id}`); } });
  const act = useMutation({ mutationFn: (a: string) => api.post<any>(`/platform/sim-runs/${runId}/${a}`, {}), onSuccess: () => qc.invalidateQueries({ queryKey: ['sim-run', runId] }) });
  const vOpts = (o?.versions || []).map((v: any) => ({ value: v.ref, label: v.label, hint: v.hint }));
  if (srcKind === 'traffic') vOpts.push({ value: 'recorded', label: 'Live answers (recorded)', hint: 'what was decided then' });
  const reach = runId ? (run?.status === 'COMPLETED' ? 4 : 3) : !vers.length ? 0 : !dataReady ? 1 : 2;
  const segName = (s: string) => (named(s) ? segments.find(x => `segment:${x.id}` === s)?.name || 'Segment' : label(s));
  const segOpts = segs.filter(named).length < 4 ? segments.map(s => ({ value: `segment:${s.id}`, label: s.name, hint: 'segment' })).filter(x => !segs.includes(x.value)) : [];
  const fieldOpts = (f?.fields || []).filter((x: any) => !segs.includes(x.field)).map((x: any) => ({ value: x.field, label: label(x.field), hint: x.numeric ? 'number, in bands' : `${x.distinct} values` }));
  // a bad flag usually stands in the data, not among what the product works out
  const riskPick = [...fieldPick, ...(f?.fields || []).filter((x: any) => (x.numeric || x.distinct <= 2) && !fieldPick.some(y => y.value === x.field)).map((x: any) => ({ value: x.field, label: label(x.field), hint: 'from the data' }))];
  const newRun = () => { router.push(`/p/${projectId}/topics/${topicId}/simulation`); setStep(0); };
  const comparing = vers.length > 1;
  // what still stops the step, said beside its button
  const wants = !o ? '' : step === 0 ? (!vers.length || vers.some(v => !v) ? 'Choose a version' : '') : step === 1 ? (dataReady ? '' : srcKind === 'dataset' ? 'Choose a data set' : srcKind === 'file' ? 'Choose or upload a file' : !conn ? 'Choose a connection' : 'Write the query')
    : step === 2 && srcKind === 'sql' && !perms.write ? 'Your role does not run queries: choose other data' : step === 2 && lossGiven(lgd) === undefined ? 'Loss given default is from 0 to 100' : '';
  const mayStop = mayEdit || (!!run && run.createdBy === (me?.email || me?.id));   // your own run, or one of a product you may edit

  if (notYours(error)) return <NoView says={notYours(error)!} />;
  return (
    <div className="page-pad">
      <PageHead title={runId ? run?.name || 'Simulation' : 'New simulation'} status={<Link href={`/p/${projectId}/topics/${topicId}`} className="text-[14px] text-[#0f62fe] hover:underline">{o?.topic?.name || topic?.name || 'Product'}</Link>}
        more={[{ label: 'All simulations', href: `/p/${projectId}/simulations` }]}
        actions={<>{step > 0 && step < 3 && <Btn kind="ghost" onClick={() => setStep(step - 1)}>Back</Btn>}{wants && <span className="self-center text-[14px] text-[#525252]">{wants}</span>}
          {step === 3 && mayStop && ['QUEUED', 'RUNNING'].includes(run?.status) && <><Btn kind="ghost" onClick={() => act.mutate('cancel')}>Cancel</Btn><Btn kind="tertiary" onClick={() => act.mutate('pause')}>Pause</Btn></>}</>}
        primary={step === 0 ? <Btn onClick={() => setStep(1)} disabled={!vers.length || vers.some(v => !v)}>Next</Btn>
          : step === 1 ? <Btn onClick={() => setStep(2)} disabled={!dataReady}>Next</Btn>
          : step === 2 ? <Btn onClick={() => { setStep(3); start.mutate(); }} disabled={start.isPending || (srcKind === 'sql' && !perms.write) || lossGiven(lgd) === undefined}>Run simulation</Btn>
          : step === 3 && run?.status === 'COMPLETED' ? <Btn onClick={() => setStep(4)}>See results</Btn>
          : step === 3 && mayStop && ['PAUSED', 'CANCELLED', 'FAILED'].includes(run?.status) ? <Btn onClick={() => act.mutate('resume')}>Resume</Btn>
          : step === 4 ? <Btn onClick={newRun}>New simulation</Btn> : undefined} />
      <div className="mb-6"><Steps current={String(step)} steps={STEPS.map((label, i) => ({ key: String(i), label, done: i < step, disabled: i > reach }))} onPick={k => setStep(Number(k))} /></div>

      {step === 0 && <Question title="What to run">
        {vers.map((v, i) => <div key={i} className="flex items-end gap-2">
          <div className="flex-1 min-w-0"><label htmlFor={`sim-v${i}`} className={lbl}>{i === 0 ? 'Version' : vers.length === 2 ? 'Compare with' : `Compare with (${i})`}</label>
            <Dropdown id={`sim-v${i}`} value={v} onChange={x => setVers(vers.map((y, j) => (j === i ? x : y)))} options={vOpts.filter((x: any) => x.value === v || !vers.includes(x.value))} /></div>
          {i > 0 && <Btn kind="ghost" onClick={() => setVers(vers.filter((_, j) => j !== i))}>Remove</Btn>}
        </div>)}
        {vers.length < 4 && <button type="button" className="text-left text-[14px] text-[#0f62fe] hover:underline" onClick={() => setVers([...vers, vOpts.find((x: any) => !vers.includes(x.value))?.value || ''])}>Compare with another version</button>}
      </Question>}

      {step === 1 && <Question title="Data">
        <div><label htmlFor="sim-src" className={lbl}>Rows from</label><Dropdown id="sim-src" value={srcKind} onChange={v => setSrcKind(v as any)} options={[{ value: 'dataset', label: 'A saved data set' }, { value: 'file', label: 'An uploaded CSV or Parquet file' }, { value: 'sql', label: 'A query on a connection' }, { value: 'traffic', label: 'Recent live decisions' }]} /></div>
        {srcKind === 'dataset' && <div><label htmlFor="sim-ds" className={lbl}>Data set</label><Dropdown id="sim-ds" value={ds} onChange={setDs} options={(o?.datasets || []).map((d: any) => ({ value: d.slug, label: d.name, hint: `${n0(d.rows)} rows` }))} placeholder={o && !o.datasets?.length ? 'No data set yet' : 'Choose a data set'} /></div>}
        {srcKind === 'file' && <><div><label htmlFor="sim-file" className={lbl}>File</label><Dropdown id="sim-file" value={fileId} onChange={setFileId} options={(o?.files || []).map((x: any) => ({ value: x.id, label: x.name, hint: `${x.format.toUpperCase()} · ${n0(x.rows)} rows` }))} placeholder={o && !o.files?.length ? 'No file yet' : 'Choose a file'} /></div>
          <UploadFile projectId={projectId} topicId={topicId} onDone={id => setFileId(id)} />
          {fileId && can('data') && <Btn kind="tertiary" onClick={() => setSample(true)}>Take a sample</Btn>}{sample && <TakeSample projectId={projectId} from={{ fileId }} onClose={() => setSample(false)} />}</>}
        {srcKind === 'sql' && <><div><label htmlFor="sim-conn" className={lbl}>Connection</label><Dropdown id="sim-conn" value={conn} onChange={setConn} options={(o?.connections || []).map((c: any) => ({ value: c.slug, label: c.name, hint: c.type }))} placeholder={o && !o.connections?.length ? 'No connection yet' : 'Choose a connection'} /></div>
          <TextArea id="sim-sql" label="Query (read only)" rows={5} value={sql} onChange={setSql} /></>}
        {srcKind === 'traffic' && <div><label htmlFor="sim-days" className={lbl}>Days back</label><Dropdown id="sim-days" value={days} onChange={setDays} options={['1', '7', '14', '30', '90'].map(x => ({ value: x, label: `Last ${x} day${x === '1' ? '' : 's'}` }))} /></div>}
        <MoreOptions open={!!limit.trim() || !!day.trim()}><Input id="sim-limit" label="Sample size" placeholder="All rows" value={limit} onChange={setLimit} mono />
          <Input id="sim-day" label="Decision date" placeholder="Of each row" value={day} onChange={setDay} /></MoreOptions>
      </Question>}

      {step === 2 && <Question title="Measures">
        {start.error && <div role="alert"><Notice kind="error">{String((start.error as any).message)}</Notice></div>}
        <Input id="sim-ok" label="Outcomes that count as approved" value={approve} onChange={setApprove} />
        <div><label htmlFor="sim-line" className={lbl}>Limit given</label><Dropdown id="sim-line" value={line} onChange={setLine} options={fieldPick} /></div>
        <div><label htmlFor="sim-rate" className={lbl}>Interest rate (% a year)</label><Dropdown id="sim-rate" value={rate} onChange={setRate} options={fieldPick} /></div>
        <div><label htmlFor="sim-risk" className={lbl}>Chance of going bad (0 to 1)</label><Dropdown id="sim-risk" value={risk} onChange={setRisk} options={riskPick} /></div>
        <Input id="sim-lgd" label="Loss given default (%)" value={lgd} onChange={setLgd} />
        <MoreOptions open={segs.length > 0 || custom.length > 0 || kpis.length < KPIS.length}>
          <div><div className={lbl}>Break down by</div>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-[14px]">
              {segs.map(s => <span key={s} title={named(s) ? undefined : s}>{segName(s)} <button type="button" aria-label={`Remove ${segName(s)}`} className="text-[#0f62fe] hover:underline ml-1" onClick={() => setSegs(segs.filter(x => x !== s))}>Remove</button></span>)}
              {segs.length < 8 && <div className="w-full"><Dropdown id="sim-seg-add" label="Break down by" value="" placeholder="Add a field" onChange={v => setSegs([...segs, v])} options={[...segOpts, ...fieldOpts]} /></div>}
            </div></div>
          <fieldset className="m-0 p-0 border-0"><legend className={lbl}>Figures on the results</legend>
            <div className="flex flex-wrap gap-x-6 gap-y-2">{KPIS.filter(k => !k.compare || comparing).map(k => <label key={k.id} className="text-[14px] flex items-center gap-2">
              <Tick checked={kpis.includes(k.id)} onSet={on => setKpis(on ? [...kpis.filter(x => x !== k.id), k.id] : kpis.filter(x => x !== k.id))} />{k.label}</label>)}</div></fieldset>
          <div><div className={lbl}>Your own measures (v1 is the first version, v2 the second)</div>
            {custom.map((c, i) => <div key={i} className="flex flex-wrap sm:flex-nowrap gap-2 mb-2"><input aria-label={`Name of measure ${i + 1}`} className="input w-full sm:w-[200px]" value={c.name} placeholder="Name" onChange={e => setCustom(custom.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))} />
              <input aria-label={`Formula of measure ${i + 1}`} className="input flex-1 min-w-0 font-mono text-[13px]" value={c.expr} placeholder={`v1.${line || 'Limit'} * 0.02`} onChange={e => setCustom(custom.map((x, j) => (j === i ? { ...x, expr: e.target.value } : x)))} />
              <Btn kind="ghost" onClick={() => setCustom(custom.filter((_, j) => j !== i))}>Remove</Btn></div>)}
            <button type="button" className="text-[14px] text-[#0f62fe] hover:underline" onClick={() => setCustom([...custom, { name: `measure${custom.length + 1}`, expr: '' }])}>Add a measure</button></div>
        </MoreOptions>
      </Question>}

      {step === 3 && <section><h2 className="m-0 mb-2 text-[16px] font-semibold text-[#161616]">Run</h2>
        {!run ? <div className="text-[14px] text-[#525252]">{start.isPending ? 'Starting the run' : 'Waiting for the run'}</div> : <>
          <div className="text-[16px] text-[#161616]">{STATUS[run.status] || run.status} · {progressText(run)}</div>
          <div className="text-[13px] text-[#525252] mt-1">{dev && <>{run.path === 'engine' ? 'Decided by the engine' : `Decided by the API${run.pathWhy ? ` (${run.pathWhy})` : ''}`} · </>}{(run.versions || []).map((v: any) => v.label).join(' · ')} · {run.source?.name}{run.decisionDate ? ` · decision date ${run.decisionDate}` : ''}</div>
          {act.error && <div className="mt-3"><Notice kind="error">{String((act.error as any).message)}</Notice></div>}
          {run.status === 'FAILED' && run.summary?.error && <div className="mt-3"><Notice kind="error">{String(run.summary.error)}</Notice></div>}
        </>}
      </section>}

      {step === 4 && run && <Results projectId={projectId} topicId={topicId} topic={topic} mayEdit={mayEdit} run={run} runs={(runs as any[]).filter(x => x.id !== run.id && x.status === 'COMPLETED').map(x => ({ value: x.id, label: x.name }))} />}

      {step === 0 && !runId && <section className="mt-8"><h2 className="m-0 mb-2 text-[16px] font-semibold text-[#161616]">Earlier runs</h2><RunsTable runs={runs} loading={!runsRead} projectId={projectId} href={(r: any) => `/p/${projectId}/topics/${topicId}/simulation?run=${r.id}`} /></section>}
    </div>
  );
}

/** the starter widgets the Measures step asked for */
function seedFrom(starter: Dash, run: any): Dash {
  let pick: { kpis: string[]; custom: { name: string; expr: string }[] } | null = null;
  try { pick = JSON.parse(sessionStorage.getItem(`sim-kpis-${run.id}`) || 'null'); } catch { /* private window */ }
  if (!pick) return starter;
  const want = (w: any) => {
    const t = `${w.title} ${JSON.stringify(w.measures || [])}`;
    if (w.type === 'figures') return true;
    if (w.type === 'swap') return pick!.kpis.includes('swaps');
    if (/reason/i.test(t)) return pick!.kpis.includes('reasons');
    if (/score/i.test(t)) return pick!.kpis.includes('score');
    if (/segment|\$segment/i.test(t)) return pick!.kpis.includes('segments');
    if (/limit|line/i.test(t)) return pick!.kpis.includes('limit');
    return true;
  };
  const fig = (m: any) => (/approval/i.test(m.label) ? pick!.kpis.includes('approval') : /limit/i.test(m.label) ? pick!.kpis.includes('limit') : /bad/i.test(m.label) ? pick!.kpis.includes('bad') : true);
  const custom = pick.custom.filter(c => c.name && c.expr);
  return { ...starter, calc: custom, widgets: [...starter.widgets.filter(want).map(w => (w.type === 'figures' ? { ...w, measures: [...(w.measures || []).filter(fig), ...custom.map(c => ({ label: c.name, agg: 'avg', field: c.name }))] } : w))] };
}

function Results({ projectId, topicId, topic, mayEdit, run, runs }: { projectId: string; topicId: string; topic: any; mayEdit: boolean; run: any; runs: { value: string; label: string }[] }) {
  const k = (run.versions || []).length || 1;
  const { list, starters, reload } = useDashboards(projectId, 'simulation', topicId);
  const scope = `sim:${topicId}`;
  const { data: pref } = useQuery({ queryKey: ['dash-pref', scope], queryFn: () => api.get<any>(`/platform/dashboards/pref?scope=${encodeURIComponent(scope)}`) });
  const options = useMemo(() => [
    { value: 'blank', label: 'Blank dashboard' },
    ...list.map(d => ({ value: d.id!, label: d.name, hint: d.template ? 'template' : d.shared ? 'team' : 'yours' })),
    ...starters.filter(s => (k > 1 ? s.for === 'compare' : s.for === 'single') || !s.for).map(s => ({ value: s.id!, label: s.name, hint: 'starter' })),
  ], [list, starters, k]);
  const [choice, setChoice] = useState('');
  useEffect(() => { if (!choice && options.length > 1) setChoice(pref?.dashboardId && options.some(x => x.value === pref.dashboardId) ? pref.dashboardId : (k > 1 ? 'starter:sim-compare' : 'starter:sim-overview')); }, [pref, options.length]); // eslint-disable-line react-hooks/exhaustive-deps
  const choose = (v: string) => { setChoice(v); api.post('/platform/dashboards/pref', { scope, dashboardId: v }).catch(() => {}); };
  const base: Dash | null = useMemo(() => {
    if (!choice) return null;
    const src = { kind: 'simulation' as const, runId: run.id, topicId };
    if (choice === 'blank') return { ...blankDashboard(src), name: `${run.name} · dashboard`, topicId };
    const d = list.find(x => x.id === choice) || starters.find(x => x.id === choice); if (!d) return null;
    return { ...(d.starter ? seedFrom(d, run) : d), source: src, topicId };
  }, [choice, list, starters, run.id]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="space-y-4">
      <Panel title="Results" actions={<div className="w-[320px]"><Dropdown id="sim-dash" value={choice} onChange={choose} options={options} /></div>}>
        <div className="text-[14px] text-[#161616]">{progressText(run)} · {(run.versions || []).map((v: any) => v.label).join(' · ')} · {run.source?.name}{run.decisionDate ? ` · decision date ${run.decisionDate}` : ''}</div>
      </Panel>
      <Impact run={run} />
      <RunSegments run={run} />
      {base && <div><Dashboard key={`${choice}:${run.id}`} projectId={projectId} initial={base} embedded runs={runs} versions={k} onSaved={d => { reload(); if (d.id) choose(d.id); }} /></div>}
      {k > 1 && <SwapSample run={run} />}
      {topic && <Outputs projectId={projectId} topic={topic} mayEdit={mayEdit} run={run} />}
    </div>
  );
}

/** rows that move between the first version and another, personal fields masked; Why decides the row again with its trace */
function SwapSample({ run }: { run: any }) {
  const [dir, setDir] = useState<'ad' | 'da'>('ad'); const [vs, setVs] = useState('2'); const [why, setWhy] = useState<any>(null);
  const { data: rows = [], error: closed, isFetched: read } = useQuery({ queryKey: ['sim-swaps', run.id, dir, vs], queryFn: () => api.get<any[]>(`/platform/sim-runs/${run.id}/swaps?dir=${dir}&vs=${vs}`) });
  const labels = (run.versions || []).map((v: any) => v.label);
  const keys = Array.from(new Set((rows as any[]).flatMap(r => Object.keys(r.input || {}).filter(k => typeof r.input[k] !== 'object' && !k.startsWith('__'))))).slice(0, 6);
  const explain = useMutation({ mutationFn: (input: any) => api.post<any>(`/platform/topics/${run.topicId}/run`, { input }), onSuccess: setWhy });
  if (closed) return <Panel title="Rows whose answer changes"><Notice>{String((closed as any).message || closed)}</Notice></Panel>;
  return (
    <Panel title="Rows whose answer changes" actions={<div className="flex flex-wrap justify-end gap-2">
      {labels.length > 2 && <div className="w-[220px]"><Dropdown value={vs} onChange={setVs} options={labels.slice(1).map((l: string, i: number) => ({ value: String(i + 2), label: `${labels[0]} to ${l}` }))} /></div>}
      <div className="w-[220px]"><Dropdown value={dir} onChange={v => setDir(v as any)} options={[{ value: 'ad', label: 'Approved to declined' }, { value: 'da', label: 'Declined to approved' }]} /></div></div>}>
      <Table empty={(rows as any[]).length ? undefined : read ? <Empty>No row moves this way</Empty> : null} head={['Row', labels[0], labels[Number(vs) - 1], ...keys, '']}>
        {(rows as any[]).slice(0, 25).map(r => <tr key={r.row}><Td mono>{r.row}</Td>
          <Td>{r.a.outcome}{r.a.reason ? ` · ${r.a.reason}` : ''}{r.a.line != null ? ` · ${n0(r.a.line)}` : ''}</Td>
          <Td>{r.b.outcome}{r.b.reason ? ` · ${r.b.reason}` : ''}{r.b.line != null ? ` · ${n0(r.b.line)}` : ''}</Td>
          {keys.map(k => <Td key={k} mono>{r.input[k] == null ? '—' : String(r.input[k])}</Td>)}
          <Td><button type="button" className="text-[#0f62fe] hover:underline text-[14px]" onClick={() => explain.mutate(r.input)}>Why</button></Td></tr>)}
      </Table>
      {why && <div className="mt-4 text-[13px]"><div className="text-[14px] font-semibold mb-2">Why (the draft decides this row again): {why.output?.outcome} · {why.output?.reason || 'no reason'}</div>
        {(why.trace || []).map((t: any, i: number) => <div key={i} className="py-1 border-b border-[#e0e0e0]">{t.name}{t.added?.length ? ` · raised ${t.added.join(', ')}` : ''}{t.cleared?.length ? ` · cleared ${t.cleared.join(', ')}` : ''}{t.decision ? ` · outcome ${t.decision}` : ''}{t.error ? ` · ${t.error}` : ''}</div>)}</div>}
    </Panel>
  );
}

/** attach to an approval (with the dashboard's figures), and run again on a schedule: each only for who may do it */
function Outputs({ projectId, topic, mayEdit, run }: { projectId: string; topic: any; mayEdit: boolean; run: any }) {
  const qc = useQueryClient();
  const { data: reviews = [] } = useQuery({ queryKey: ['reviews', projectId, 'pending'], queryFn: () => api.get<any[]>(`/platform/reviews?project_id=${projectId}`) });
  const [rv, setRv] = useState(''); const [msg, setMsg] = useState('');
  const { data: products = [], isFetched: known } = useQuery({ queryKey: ['topics', projectId], queryFn: () => api.get<any[]>(`/platform/topics?project_id=${projectId}`) });
  const can = useCan({ projectId }); const waiting = (reviews as any[]).filter(r => r.status === 'PENDING');
  const pending = known ? waiting.filter(r => mayAttach(can, r, itemIn(topic, r, products as any[]), { product: topic.product, topicId: topic.id })) : [];
  const attach = useMutation({ mutationFn: async () => {
    // the dashboard as shown: each widget's title and its numbers
    const s = run.summary || {};
    const snapshot = { versions: (s.versions || []).map((v: any) => ({ label: v.label, approvalRate: v.approvalRate, avgLine: v.avgLine, totalLine: v.totalLine, revenue: v.revenue, expectedLoss: v.expectedLoss, profit: v.profit, lossRate: v.lossRate })), swaps: s.swaps || [], at: new Date().toISOString() };
    return api.post(`/platform/sim-runs/${run.id}/attach`, { reviewId: rv, snapshot });
  }, onSuccess: () => { setMsg('Attached to the approval'); qc.invalidateQueries({ queryKey: ['reviews'] }); } });
  const sched = useMutation({ mutationFn: (every: string) => api.post<any>(`/platform/sim-runs/${run.id}/schedule`, { every }), onSuccess: (r: any) => { setMsg(r.every ? `Runs again every ${r.every} · next ${new Date(r.next).toLocaleString(appLocale(), { dateStyle: 'medium', timeStyle: 'short' })}` : 'No schedule'); qc.invalidateQueries({ queryKey: ['sim-run', run.id] }); } });
  if (!mayEdit && !pending.length) return null;
  return (
    <Panel title="Evidence and schedule">
      <div className="grid gap-4 md:grid-cols-2 max-w-[1000px] items-end">
        <div className="flex gap-2 items-end"><div className="flex-1"><label htmlFor="sim-attach" className={lbl}>Attach to an approval</label><Dropdown id="sim-attach" value={rv} onChange={setRv} placeholder={pending.length ? 'Pick an approval that is waiting' : waiting.length ? 'No approval you may add to' : 'No approval is waiting'} options={pending.map(r => ({ value: r.id, label: r.title, hint: r.submittedBy }))} /></div>
          <Btn kind="tertiary" disabled={!rv || attach.isPending} onClick={() => attach.mutate()}>Attach</Btn></div>
        {mayEdit && <div><label htmlFor="sim-again" className={lbl}>Run again</label><Dropdown id="sim-again" value={run.schedule?.every || 'off'} onChange={v => sched.mutate(v)} options={[{ value: 'off', label: 'Not on a schedule' }, { value: 'day', label: 'Every day' }, { value: 'week', label: 'Every week' }]} /></div>}
      </div>
      {msg && <div className="mt-3 text-[14px]">{msg}</div>}
      {(attach.error || sched.error) && <div className="mt-3"><Notice kind="error">{String(((attach.error || sched.error) as any).message)}</Notice></div>}
      {mayEdit && run.schedule?.error && <div className="mt-3"><Notice kind="error">The last scheduled run did not start: {String(run.schedule.error)}</Notice></div>}
      {run.summary && <div className="mt-3 text-[13px] text-[#525252]">{(run.summary.versions || []).map((v: any) => `${v.label}: approval ${pc(v.approvalRate)}`).join(' · ')}</div>}
    </Panel>
  );
}

/** a CSV or Parquet file as a source: sent in parts, then checked (rows counted, columns named) */
function UploadFile({ projectId, topicId, onDone }: { projectId: string; topicId: string; onDone: (id: string) => void }) {
  const qc = useQueryClient();
  const [msg, setMsg] = useState(''); const [err, setErr] = useState('');
  const send = async (file: File) => {
    setErr(''); setMsg(`Sending ${file.name}`);
    try {
      const f = await api.post<any>('/platform/sim-runs/files', { projectId, name: file.name, format: /\.parquet$/i.test(file.name) ? 'parquet' : 'csv' });
      const part = 6 * 1024 * 1024;
      for (let at = 0; at < file.size; at += part) {
        await api.post(`/platform/sim-runs/files/${f.id}/part`, { base64: await fileToBase64(new File([file.slice(at, at + part)], file.name)) });
        setMsg(`Sending ${file.name} · ${Math.min(100, Math.round(((at + part) / file.size) * 100))}%`);
      }
      const d = await api.post<any>(`/platform/sim-runs/files/${f.id}/done`, {});
      setMsg(`${file.name}: ${n0(d.rows)} rows, ${d.columns.length} columns`);
      qc.invalidateQueries({ queryKey: ['sim-options', topicId] }); onDone(f.id);
    } catch (e: any) { setMsg(''); setErr(String(e?.message || e)); }
  };
  return (<div><DropZone onFile={send} label="Drop a CSV or Parquet file here or click to choose" accept=".csv,.parquet,text/csv" />
    {msg && <div className="mt-3 text-[14px]">{msg}</div>}{err && <div className="mt-3"><Notice kind="error">{err}</Notice></div>}</div>);
}
