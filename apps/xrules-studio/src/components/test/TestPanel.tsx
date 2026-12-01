'use client';
// The Test tab of a rule or a product: one row of controls (Run on · Compare with · Inputs · Run) over one table.
// Compare with None: the saved cases with expected against actual, as before. A version to compare with: the same cases
// run on both versions, a column for each and "Changed only". Recent live traffic replays the last live calls; Vary one
// field runs one case over a range of values. A topic case runs the whole topic with the rule at each version; a rule
// case and the Custom row run the rule alone.
import { useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Play } from 'lucide-react';
import { api, rulesApi, simulationsApi } from '@/lib/api';
import { Dropdown } from '@/components/pipeline/Dropdown';
import { FmtInput } from '@/components/ui/FmtInput';
import { useTerms } from '@/lib/terms';
import { TestSheet, useTestCases } from './TestSheet';
import { fromText, inputFieldsOf, outputFieldsOf, toText, type Field } from './FieldsEditor';
import { TopicTests, useTopicRun } from '@/components/topic/TopicTests';

type Ver = 'draft' | number;
type SCase = { key: string; name: string; input: any; scope: 'rule' | 'topic'; expect: { path: string; value: any }[]; status?: string };
type Inputs = 'saved' | 'recent' | 'vary' | 'custom';

const strip = (p: string) => String(p || '').replace(/^\$\.?/, '');
const read = (o: any, p: string) => strip(p).split('.').filter(Boolean).reduce((a, k) => a?.[k], o);
const leaves = (o: any, p = ''): string[] => o && typeof o === 'object' && !Array.isArray(o) ? Object.entries(o).flatMap(([k, v]) => leaves(v, p ? `${p}.${k}` : k)) : p ? [p] : [];
const setPath = (o: any, path: string, v: any) => {
  const ks = path.split('.'); const out = JSON.parse(JSON.stringify(o || {})); let x = out;
  for (const k of ks.slice(0, -1)) x = (x[k] = x[k] && typeof x[k] === 'object' ? x[k] : {});
  if (v === undefined) delete x[ks[ks.length - 1]]; else x[ks[ks.length - 1]] = v;
  return out;
};
const vName = (v: Ver | '', live?: number) => (v === '' ? 'None' : v === 'draft' ? 'Draft' : v === live ? `Live v${v}` : `v${v}`);
const parseVer = (s: string): Ver | '' => (s === '' ? '' : s === 'draft' ? 'draft' : Number(s));

const expOf = (c: any) => (Array.isArray(c.expectations) ? c.expectations : []).filter((e: any) => e?.kind === 'equals' && e.path && e.path !== '$').map((e: any) => ({ path: strip(e.path), value: e.value }));

export function TestPanel({ projectId, rule, topic }: { projectId: string; rule?: any; topic?: any }) {
  const { label } = useTerms(projectId);
  const qc = useQueryClient();
  const sp = useSearchParams();
  const topicId: string | undefined = rule ? rule.topicId || undefined : topic?.id;
  // the rules of a product that can be compared version against version
  const topicRules: any[] = useMemo(() => (topic?.decisions || []).filter((d: any) => d.kind !== 'flow'), [topic]);
  const [ruleId, setRuleId] = useState<string>(rule?.id || topicRules[0]?.id || '');
  useEffect(() => { if (!ruleId && topicRules[0]) setRuleId(topicRules[0].id); }, [topicRules, ruleId]);
  const theRule = rule || topicRules.find(r => r.id === ruleId);

  // one source of cases: a rule in a product uses the product's cases (what Definition counts); its own cases follow
  const { data: topicCases = [] } = useTestCases('topic', topicId);
  const { data: ruleCases = [] } = useTestCases('rule', rule?.id);
  const saved: SCase[] = useMemo(() => [
    ...(topicCases as any[]).filter(c => !c._removed).map(c => ({ key: `t:${c.id}`, name: c.name, input: c.input || {}, scope: 'topic' as const, expect: expOf(c), status: c.lastStatus })),
    ...(ruleCases as any[]).filter(c => !c._removed).map(c => ({ key: `r:${c.id}`, name: c.name, input: c.input || {}, scope: 'rule' as const, expect: expOf(c), status: c.lastStatus })),
  ], [topicCases, ruleCases]);

  // versions of the rule run and compared
  const { data: versions = [] } = useQuery({ queryKey: ['rule-versions', ruleId], queryFn: () => rulesApi.versions(ruleId), enabled: !!ruleId });
  const nums = useMemo(() => Array.from(new Set((versions as any[]).map(v => Number(v.version)))).sort((a, b) => b - a), [versions]);
  const live = useMemo(() => Math.max(0, ...(versions as any[]).filter(v => String(v.status).toUpperCase() === 'PUBLISHED').map(v => Number(v.version))) || undefined, [versions]);

  const [runOn, setRunOn] = useState<Ver>('draft');
  const [compare, setCompare] = useState<Ver | ''>('');
  const [inputs, setInputs] = useState<Inputs>('saved');
  const [axis, setAxis] = useState('');
  const [values, setValues] = useState('1, 2, 3, 4, 5');
  const [base, setBase] = useState('');
  const [custom, setCustom] = useState<Record<string, any>>({});
  const [customOut, setCustomOut] = useState<{ output?: any; error?: string } | null>(null);
  const [result, setResult] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const [onlyChanged, setOnlyChanged] = useState(false);
  const topicRun = useTopicRun(projectId, topicId || '');

  const fields: Field[] = useMemo(() => {
    const own = theRule ? inputFieldsOf(theRule) : [];
    const names = own.map(f => f.name);
    saved.forEach(c => leaves(c.input).forEach(k => { if (!names.includes(k)) names.push(k); }));
    return names.map(n => ({ name: n, type: own.find(f => f.name === n)?.type }));
  }, [theRule, saved]);
  const customFilled = Object.keys(custom).length > 0;
  const plain = compare === '' && runOn === 'draft' && (inputs === 'saved' || inputs === 'custom');

  // the approval page links here with ?compare=live: Draft against Live, run straight away
  const wantLive = sp?.get('compare') === 'live';
  const autoRan = useRef(false);
  useEffect(() => { if (wantLive && live && !autoRan.current && saved.length) { autoRan.current = true; setCompare(live); setTimeout(() => runRef.current?.(live), 0); } }, [wantLive, live, saved.length]);

  const toApi = (c: SCase) => ({ name: c.name, input: c.input, scope: c.scope });
  const customCase: SCase = { key: 'custom', name: 'Custom', input: custom, scope: 'rule', expect: [] };
  const runRef = useRef<(cmp?: Ver | '') => void>();
  async function run(cmpOverride?: Ver | '') {
    const cmp = cmpOverride !== undefined ? cmpOverride : compare;
    setRunning(true); setErr(null); setResult(null); setCustomOut(null);
    const body = { projectId, ruleId, name: `test ${theRule?.slug || ruleId}` };
    try {
      if (inputs === 'recent') {
        const r = await simulationsApi.replay({ ...body, versionA: cmp === '' ? (live ?? 'draft') : cmp, versionB: runOn, sampleSize: 50 });
        setResult({ kind: 'recent', a: cmp === '' ? (live ?? 'draft') : cmp, b: runOn, r: r?.result });
      } else if (inputs === 'vary') {
        const b = (base && saved.find(c => c.key === base)) || (customFilled ? customCase : saved[0]) || customCase;
        const vals = values.split(',').map(x => x.trim()).filter(Boolean).map(x => (!isNaN(Number(x)) ? Number(x) : x));
        const ax = axis || fields[0]?.name || 'value';
        const one = (v: Ver) => simulationsApi.sweep({ ...body, version: v, baseInput: b.input || {}, scope: b.scope, axis: ax, values: vals }).then(r => r?.result);
        const [rb, ra] = await Promise.all([one(runOn), cmp === '' ? Promise.resolve(null) : one(cmp)]);
        setResult({ kind: 'vary', axis: ax, base: b.name, a: cmp, b: runOn, pb: rb?.points || [], pa: ra?.points || null });
      } else if (plain) {
        // as before: run the saved cases on the draft (results kept, Test results lists the run), then the Custom row
        if (inputs === 'saved') {
          if (topicId && (topicCases as any[]).length) topicRun.run();
          if (rule && (ruleCases as any[]).length) { await api.post(`/platform/tests/target/rule/${rule.id}/run`, {}); qc.invalidateQueries({ queryKey: ['test-sheet', 'rule', rule.id] }); qc.invalidateQueries({ queryKey: ['case-runs'] }); }
        }
        if (customFilled || inputs === 'custom') {
          const r = await simulationsApi.diff({ ...body, versionA: 'draft', versionB: 'draft', cases: [toApi(customCase)] });
          const c = r?.result?.cases?.[0];
          setCustomOut(c ? { output: c.b, error: c.errorB } : { error: 'No result' });
        }
      } else {
        const list = [...(inputs === 'saved' ? saved : []), ...(customFilled || inputs === 'custom' ? [customCase] : [])];
        if (!list.length) throw new Error('No cases to run');
        const r = await simulationsApi.diff({ ...body, versionA: cmp === '' ? runOn : cmp, versionB: runOn, cases: list.map(toApi) });
        setResult({ kind: 'cases', a: cmp, b: runOn, list, r: r?.result });
      }
    } catch (e: any) { setErr(e?.message || String(e)); } finally { setRunning(false); }
  }
  runRef.current = run;

  const verOpts = [{ value: 'draft', label: 'Draft' }, ...nums.map(n => ({ value: String(n), label: vName(n, live) }))];
  const cmpOpts = [{ value: '', label: 'None' }, ...(runOn !== 'draft' ? [{ value: 'draft', label: 'Draft' }] : []), ...nums.filter(n => n !== runOn).map(n => ({ value: String(n), label: vName(n, live) }))];
  const inOpts = [
    { value: 'saved', label: 'Saved cases', hint: String(saved.length) },
    { value: 'recent', label: 'Recent live traffic' },
    { value: 'vary', label: 'Vary one field' },
    { value: 'custom', label: 'Custom' },
  ];
  const field = (id: string, title: string, el: React.ReactNode, w = 'w-[220px]') => (
    <div className={`${w} max-w-full`}><label htmlFor={id} className="block text-[12px] text-[#525252] mb-1.5">{title}</label>{el}</div>
  );

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-4">
        {topic && topicRules.length > 1 && field('tp-rule', 'Rule', <Dropdown id="tp-rule" value={ruleId} onChange={v => { setRuleId(v); setRunOn('draft'); setCompare(''); setResult(null); }} options={topicRules.map(r => ({ value: r.id, label: r.name }))} />)}
        {field('tp-on', 'Run on', <Dropdown id="tp-on" value={String(runOn)} onChange={v => { const x = parseVer(v) as Ver; setRunOn(x); if (compare === x) setCompare(''); setResult(null); }} options={verOpts} />, 'w-[160px]')}
        {field('tp-cmp', 'Compare with', <Dropdown id="tp-cmp" value={String(compare)} onChange={v => { setCompare(parseVer(v)); setResult(null); setOnlyChanged(false); }} options={cmpOpts} />, 'w-[180px]')}
        {field('tp-in', 'Inputs', <Dropdown id="tp-in" value={inputs} onChange={v => { setInputs(v as Inputs); setResult(null); }} options={inOpts} />)}
        {!(plain && inputs === 'saved' && topicId) && <button type="button" onClick={() => run()} disabled={running || topicRun.running || (inputs === 'saved' && !saved.length && !customFilled)}
          className="h-10 px-4 inline-flex items-center gap-2 text-[14px] bg-[#0f62fe] text-white hover:bg-[#0353e9] disabled:bg-[#c6c6c6]">
          <Play className="h-4 w-4" />{running || topicRun.running ? 'Running' : 'Run'}
        </button>}
      </div>
      {inputs === 'vary' && (
        <div className="flex flex-wrap items-end gap-4">
          {field('tp-base', 'Start from', <Dropdown id="tp-base" value={base || (customFilled ? 'custom' : saved[0]?.key || 'custom')} onChange={setBase}
            options={[...saved.map(c => ({ value: c.key, label: c.name || '(no name)' })), { value: 'custom', label: 'Custom row' }]} />, 'w-[260px]')}
          {field('tp-axis', 'Field', <Dropdown id="tp-axis" value={axis || fields[0]?.name || ''} onChange={setAxis} options={fields.map(f => ({ value: f.name, label: label(f.name), hint: label(f.name) !== f.name ? f.name : undefined }))} />, 'w-[260px]')}
          {field('tp-vals', 'Values', <input id="tp-vals" className="h-10 w-full px-3 bg-[#f4f4f4] border-b border-[#8d8d8d] text-[14px] tabular-nums outline-none focus:outline focus:outline-2 focus:outline-[#0f62fe] focus:-outline-offset-2" value={values} onChange={e => setValues(e.target.value)} />, 'w-[280px]')}
        </div>
      )}
      {err && <div className="border-l-4 border-[#da1e28] bg-[#fff1f1] px-4 py-2.5 text-[14px]">{err}</div>}

      {plain && inputs === 'saved' && <>
        {topicId && <TopicTests custom={<CustomForm onSave={async (nm: string) => { const outp = customOut?.output || {}; const expected = Object.fromEntries(Object.entries(outp).filter(([k]) => !k.startsWith('_'))); await api.post('/platform/tests/import', { projectId, topicId, rows: [{ name: nm, input: custom, expected }] }); qc.invalidateQueries({ queryKey: ['topic-tests'] }); }} fields={fields} value={custom} onChange={v => { setCustom(v); setCustomOut(null); }} out={customOut} label={label} running={running} onTry={async () => { setRunning(true); try { const r = await simulationsApi.diff({ projectId, ruleId, name: 'try', versionA: 'draft', versionB: 'draft', cases: [toApi(customCase)] }); const c = r?.result?.cases?.[0]; setCustomOut(c ? { output: c.b, error: c.errorB } : { error: 'No result' }); } catch (e: any) { setCustomOut({ error: e?.message || String(e) }); } finally { setRunning(false); } }} />} projectId={projectId} topicId={topicId} outputs={(topic?.decisions || (rule ? [rule] : [])).flatMap((d: any) => [...(d.definition?.outputs || []), ...(d.type === 'FORMULA' ? d.definition?.lines || [] : [])]).map((o: any) => o?.name).filter(Boolean).map((n: string) => ({ path: n, name: n }))} focusId={rule?.id} />}
        {rule && (!topicId || (ruleCases as any[]).length > 0) && <TestSheet targetType="rule" targetId={rule.id} inputs={inputFieldsOf(rule)} outputs={outputFieldsOf(rule)} projectId={projectId} hideRun />}
      </>}

      {(inputs !== 'recent') && !(plain && inputs === 'saved' && topicId) && (
        <CustomRow fields={fields} value={custom} onChange={v => { setCustom(v); setCustomOut(null); }} out={customOut} label={label} />
      )}

      {result?.kind === 'cases' && result.r && <CasesTable res={result} live={live} label={label} onlyChanged={onlyChanged} setOnlyChanged={setOnlyChanged} />}
      {result?.kind === 'recent' && result.r && <RecentTable res={result} live={live} label={label} />}
      {result?.kind === 'vary' && <VaryTable res={result} live={live} label={label} />}
    </div>
  );
}

const TH = 'h-10 px-4 text-left text-[12px] font-semibold bg-[#e0e0e0] text-[#161616] whitespace-nowrap';
const TD = 'px-4 py-2.5 border-t border-[#e0e0e0] align-top';

/** "Try once" as a row: one value per input field, run with the saved cases or alone; not saved. */
function CustomRow({ fields, value, onChange, out, label }: { fields: Field[]; value: Record<string, any>; onChange: (v: Record<string, any>) => void; out: { output?: any; error?: string } | null; label: (k: string) => string }) {
  const inp = 'h-9 w-full min-w-[110px] px-2 bg-transparent text-[14px] text-right tabular-nums outline-none focus:bg-white focus:outline focus:outline-2 focus:outline-[#0f62fe] focus:-outline-offset-2';
  if (!fields.length) return null;
  return (
    <div className="overflow-x-auto border border-[#e0e0e0] bg-white">
      <table className="border-collapse text-[14px] min-w-full">
        <thead><tr>
          <th className="h-9 px-2 w-[120px] text-left text-[12px] font-semibold bg-[#f4f4f4] border-b border-r border-[#e0e0e0]">Case</th>
          {fields.map(f => <th key={f.name} className="h-9 px-2 text-left text-[12px] font-semibold bg-[#edf5ff] text-[#002d9c] border-b border-r border-[#e0e0e0] whitespace-nowrap" title={f.name}>{label(f.name)}</th>)}
          <th className="h-9 px-2 text-left text-[12px] font-semibold bg-[#f4f4f4] border-b border-[#e0e0e0]">Result</th>
        </tr></thead>
        <tbody><tr>
          <td className="h-9 px-2 border-r border-[#e0e0e0] text-[#161616] whitespace-nowrap">Custom{Object.keys(value).length > 0 && <button type="button" className="ml-2 text-[12px] text-[#0f62fe] hover:underline" onClick={() => onChange({})}>Clear</button>}</td>
          {fields.map(f => <td key={f.name} className="p-0 border-r border-[#e0e0e0]">
            <FmtInput className={inp} size={1} aria-label={`Custom ${f.name}`} value={toText(read(value, f.name))} onChange={t => onChange(setPath(value, f.name, t === '' ? undefined : fromText(t, f.type)))} />
          </td>)}
          <td className="px-2 py-2 font-mono text-[12px] break-all min-w-[200px]">{out?.error ? <span className="text-[#da1e28]">{out.error}</span> : out ? brief(out.output, label) : '—'}</td>
        </tr></tbody>
      </table>
    </div>
  );
}

/** "+ Try your own input" in the right panel: one field per line, Try, and the result (not saved). */
function CustomForm({ fields, value, onChange, out, label, onTry, running, onSave }: { fields: Field[]; value: Record<string, any>; onChange: (v: Record<string, any>) => void; out: { output?: any; error?: string } | null; label: (k: string) => string; onTry: () => void; running: boolean; onSave?: (name: string) => Promise<unknown> }) {
  const [caseName, setCaseName] = useState(''); const [saved, setSaved] = useState('');
  return (
    <div className="space-y-2">
      {fields.map(f => <label key={f.name} className="grid grid-cols-[minmax(0,1fr)_140px] items-center gap-2"><span className="text-[#525252] truncate" title={f.name}>{label(f.name)}</span>
        <FmtInput className="h-8 w-full px-2 bg-[#f4f4f4] border-b border-[#8d8d8d] text-[14px] text-right tabular-nums outline-none focus:outline focus:outline-2 focus:outline-[#0f62fe]" size={1} aria-label={f.name} value={toText(read(value, f.name))} onChange={t => onChange(setPath(value, f.name, t === '' ? undefined : fromText(t, f.type)))} /></label>)}
      <div className="flex gap-2 pt-1"><button type="button" disabled={running} onClick={onTry} className="h-8 px-4 text-[14px] border border-[#0f62fe] text-[#0f62fe] hover:bg-[#0f62fe] hover:text-white disabled:opacity-40">{running ? 'Running' : 'Try'}</button>
        {Object.keys(value).length > 0 && <button type="button" className="h-8 px-3 text-[14px] text-[#0f62fe] hover:bg-[#e8e8e8]" onClick={() => onChange({})}>Clear</button>}</div>
      {out && <div className="pt-1 break-words">{out.error ? <span className="text-[#da1e28]">{out.error}</span> : brief(out.output, label)}</div>}
      {onSave && out && !out.error && <div className="pt-2 border-t border-[#e0e0e0] flex gap-2 items-center">
        <input value={caseName} onChange={e => setCaseName(e.target.value)} placeholder="Case name" aria-label="Case name" className="flex-1 h-8 px-2 bg-[#f4f4f4] border-b border-[#8d8d8d] text-[14px] outline-none" />
        <button type="button" disabled={!caseName.trim()} className="h-8 px-3 text-[14px] text-[#0f62fe] hover:bg-[#e8e8e8] disabled:opacity-40" onClick={() => onSave(caseName.trim()).then(() => { setSaved(caseName.trim()); setCaseName(''); })}>Save as case</button>
      </div>}
      {saved && <div className="text-[13px] text-[#198038]">Saved as case {saved}, expecting this result</div>}
    </div>
  );
}

/** What a run gave, short: the outcome of a topic run, else the values worked out. */
function brief(o: any, label: (k: string) => string, keys?: string[]) {
  if (o === undefined) return '—';
  if (!o || typeof o !== 'object') return toText(o);
  if (keys?.length) return keys.map(k => `${label(k)}: ${toText(read(o, k))}`).join(' · ');
  if (o.outcome !== undefined) return `${label('outcome')}: ${toText(o.outcome)}`;
  const xs = Object.entries(o).filter(([k]) => !k.startsWith('_'));
  const s = xs.map(([k, v]) => `${label(k)}: ${toText(v)}`).join(' · ');
  return s.length <= 240 ? s || '—' : s.slice(0, 240) + '…';
}

function CasesTable({ res, live, label, onlyChanged, setOnlyChanged }: { res: any; live?: number; label: (k: string) => string; onlyChanged: boolean; setOnlyChanged: (b: boolean) => void }) {
  const r = res.r; const cmp = res.a !== '';
  const rows = (r.cases || []).map((c: any, i: number) => {
    const sc: SCase = res.list[i] || { expect: [] };
    // a changed case shows the values that differ; pass / fail on the draft is the saved run's judgement (same checks as Run)
    const keys = c.changed && c.fields?.length ? c.fields.filter((k: string) => !k.startsWith('_')) : sc.expect.length ? sc.expect.slice(0, 3).map(e => e.path) : undefined;
    const pass = res.b === 'draft' && sc.status && sc.status !== 'PENDING' ? sc.status === 'PASS' : null;
    return { ...c, n: i + 1, sc, keys, pass };
  });
  const shown = onlyChanged ? rows.filter((x: any) => x.changed) : rows;
  const withExp = rows.filter((x: any) => x.pass !== null); const passed = withExp.filter((x: any) => x.pass).length;
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[14px] text-[#161616]">
        {cmp && <span><span className="font-semibold tabular-nums">{r.changed}</span> of <span className="tabular-nums">{r.total}</span> cases changed between {vName(res.a, live)} and {vName(res.b, live)}</span>}
        {withExp.length > 0 && <span className={passed === withExp.length ? 'text-[#198038]' : 'text-[#da1e28]'}>{passed} of {withExp.length} pass on {vName(res.b, live)}</span>}
        {cmp && r.total > 1 && <button type="button" aria-pressed={onlyChanged} className={`ml-auto h-8 px-2 text-[13px] ${onlyChanged ? 'bg-[#161616] text-white' : 'text-[#0f62fe] hover:bg-[#e8e8e8]'}`} onClick={() => setOnlyChanged(!onlyChanged)}>Changed only</button>}
      </div>
      <div className="bg-white border border-[#e0e0e0] overflow-auto max-h-[70vh]">
        <table className="border-collapse text-[14px] w-full min-w-[760px]">
          <thead className="sticky top-0 z-10"><tr>
            <th className={`${TH} w-12`}>#</th><th className={TH}>Case</th><th className={TH}>Expected</th>
            <th className={TH}>{vName(res.b, live)}</th>{cmp && <th className={TH}>{vName(res.a, live)}</th>}
            <th className={`${TH} w-[110px]`}>Result</th>
          </tr></thead>
          <tbody>
            {shown.map((c: any) => (
              <tr key={c.n} className="hover:bg-[#f4f4f4]">
                <td className={`${TD} text-[12px] text-[#6f6f6f] tabular-nums`}>{c.n}</td>
                <td className={`${TD} break-words`}>{c.name}</td>
                <td className={`${TD} font-mono text-[12px] break-all`}>{c.sc.expect.length ? c.sc.expect.filter((e: any) => c.keys?.includes(e.path)).map((e: any) => `${label(e.path)}: ${toText(e.value)}`).join(' · ') || '—' : '—'}</td>
                <td className={`${TD} font-mono text-[12px] break-all`}>{c.errorB ? <span className="text-[#da1e28]">{c.errorB}</span> : brief(c.b, label, c.keys)}</td>
                {cmp && <td className={`${TD} font-mono text-[12px] break-all`}>{c.errorA ? <span className="text-[#da1e28]">{c.errorA}</span> : brief(c.a, label, c.keys)}</td>}
                <td className={`${TD} whitespace-nowrap`}>
                  {c.pass === true && <div className="text-[#198038]">Pass</div>}
                  {c.pass === false && <div className="text-[#da1e28]">Fail</div>}
                  {cmp && <div className={c.changed ? 'text-[#da1e28] font-semibold' : 'text-[#525252]'}>{c.changed ? 'Changed' : 'Same'}</div>}
                </td>
              </tr>
            ))}
            {!shown.length && <tr><td colSpan={cmp ? 6 : 5} className={`${TD} text-[#525252]`}>No case changed</td></tr>}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function RecentTable({ res, live, label }: { res: any; live?: number; label: (k: string) => string }) {
  const r = res.r;
  return (
    <div className="space-y-2">
      <div className="text-[14px] text-[#161616]">{r.total ? <><span className="font-semibold tabular-nums">{r.diverged}</span> of <span className="tabular-nums">{r.total}</span> recent live calls changed between {vName(res.a, live)} and {vName(res.b, live)}</> : 'No live calls of this rule yet'}</div>
      {(r.samples || []).length > 0 && (
        <div className="bg-white border border-[#e0e0e0] overflow-auto">
          <table className="border-collapse text-[14px] w-full min-w-[760px]">
            <thead><tr><th className={TH}>Call</th><th className={TH}>Input</th><th className={TH}>{vName(res.b, live)}</th><th className={TH}>{vName(res.a, live)}</th></tr></thead>
            <tbody>{r.samples.map((s: any, i: number) => {
              const ks = s.a && s.b && typeof s.a === 'object' ? Array.from(new Set([...Object.keys(s.a), ...Object.keys(s.b)])).filter(k => !k.startsWith('_') && toText(s.a[k]) !== toText(s.b[k])) : undefined;
              return (
                <tr key={s.executionId || i}>
                  <td className={`${TD} font-mono text-[12px] text-[#525252]`}>{String(s.executionId || i + 1).slice(0, 10)}</td>
                  <td className={`${TD} font-mono text-[12px] break-all`}>{brief(s.input, label)}</td>
                  <td className={`${TD} font-mono text-[12px] break-all`}>{brief(s.b, label, ks)}</td>
                  <td className={`${TD} font-mono text-[12px] break-all`}>{brief(s.a, label, ks)}</td>
                </tr>);
            })}</tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function VaryTable({ res, live, label }: { res: any; live?: number; label: (k: string) => string }) {
  const pts: any[] = res.pb; const pa: any[] | null = res.pa;
  // only the results that move across the values (a topic run returns every word it worked out)
  const all = [...pts, ...(pa || [])];
  const moving = Array.from(new Set(all.flatMap(p => (p.output && typeof p.output === 'object' ? Object.keys(p.output) : [])))).filter(k => !k.startsWith('_') && new Set(all.map(p => toText(p.output?.[k]))).size > 1);
  const show = (p: any) => (!p ? '—' : p.error ? <span className="text-[#da1e28]">{p.error}</span> : brief(p.output, label, moving.length ? moving : undefined));
  return (
    <div className="space-y-2">
      <div className="text-[14px] text-[#161616]">{label(res.axis)} varied from {res.base}</div>
      <div className="bg-white border border-[#e0e0e0] overflow-auto">
        <table className="border-collapse text-[14px] w-full min-w-[640px]">
          <thead><tr><th className={`${TH} w-[180px]`}>{label(res.axis)}</th><th className={TH}>{vName(res.b, live)}</th>{pa && <th className={TH}>{vName(res.a, live)}</th>}{pa && <th className={`${TH} w-[110px]`}>Result</th>}</tr></thead>
          <tbody>{pts.map((p, i) => {
            const a = pa?.[i]; const changed = a && toText(a.output) !== toText(p.output);
            return (
              <tr key={i}>
                <td className={`${TD} tabular-nums`}>{toText(p.value)}</td>
                <td className={`${TD} font-mono text-[12px] break-all`}>{show(p)}</td>
                {pa && <td className={`${TD} font-mono text-[12px] break-all`}>{show(a)}</td>}
                {pa && <td className={`${TD} ${changed ? 'text-[#da1e28] font-semibold' : 'text-[#525252]'}`}>{changed ? 'Changed' : 'Same'}</td>}
              </tr>);
          })}</tbody>
        </table>
      </div>
    </div>
  );
}
