'use client';
// "Try your own input" beside the cases: on a product the whole product runs, on a rule that rule alone. What was run is
// what is kept: the product's answer as a case of the product, the rule's answer as a case of the rule.
import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { api, simulationsApi } from '@/lib/api';
import { FmtInput } from '@/components/ui/FmtInput';
import { Fold, StepList } from '@/components/topic/CaseDetail';
import { SetRows } from './SetBy';
import { answerRows, expectedFrom, readPath, stepErrors } from '@/lib/product-test';
import { fromText, toText, type Field } from './FieldsEditor';
import { useKeptState } from './kept';

export type Tried = { output?: any; trace?: any[]; error?: string };
export const setPath = (o: any, path: string, v: any) => {
  const ks = path.split('.'); const out = JSON.parse(JSON.stringify(o || {})); let x = out;
  for (const k of ks.slice(0, -1)) x = (x[k] = x[k] && typeof x[k] === 'object' ? x[k] : {});
  if (v === undefined) delete x[ks[ks.length - 1]]; else x[ks[ks.length - 1]] = v;
  return out;
};

/** The typed input and its answer, kept while a rule is looked at. `topicId` for a product, `ruleId` for one rule alone. */
export function useTryOwn(p: { projectId: string; topicId?: string; ruleId?: string }) {
  const id = p.ruleId || p.topicId || '';
  const [value, setValue] = useKeptState<Record<string, any>>(['own-input', id], {});
  const [out, setOut] = useKeptState<Tried | null>(['own-answer', id], null);
  const [running, setRunning] = useState(false);
  // an answer that comes back after the input was changed belongs to the old input: shown or kept as a case, it would be wrong
  const latest = useRef(''); latest.current = JSON.stringify(value);
  const run = async () => {
    const asked = JSON.stringify(value); const give = (o: Tried) => { if (latest.current === asked) setOut(o); };
    setRunning(true);
    try {
      // a rule alone has no run of its own: comparing its draft with itself gives the answer
      if (p.ruleId) { const r = await simulationsApi.diff({ projectId: p.projectId, ruleId: p.ruleId, name: 'try', versionA: 'draft', versionB: 'draft', cases: [{ name: 'Own input', input: value, scope: 'rule' }] }); const c = r?.result?.cases?.[0]; give(c ? { output: c.b, error: c.errorB } : { error: String(r?.result?.error || 'No result') }); }
      // the same run a saved case gets
      else { const r = await api.post<any>(`/platform/topics/${p.topicId}/run`, { input: value }); give({ output: r?.output, trace: r?.trace || [] }); }
    } catch (e: any) { give({ error: e?.message || String(e) }); } finally { setRunning(false); }
  };
  return { ...p, value, set: (v: Record<string, any>) => { setValue(v); if (out) setOut(null); }, out, running, run };
}
export type TryOwnState = ReturnType<typeof useTryOwn>;

export function TryOwnButtons({ own }: { own: TryOwnState }) {
  return <>
    {Object.keys(own.value).length > 0 && <button type="button" className="h-8 px-2 text-[14px] text-[#0f62fe] hover:bg-[#e8e8e8]" onClick={() => own.set({})}>Clear</button>}
    <button type="button" disabled={own.running} onClick={own.run} className="h-8 px-4 text-[14px] border border-[#0f62fe] text-[#0f62fe] hover:bg-[#0f62fe] hover:text-white disabled:opacity-40">{own.running ? 'Running' : 'Run'}</button>
  </>;
}

export function TryOwnBody({ own, fields, label, decisions, names, canKeep = true }: { own: TryOwnState; fields: Field[]; label: (k: string) => string; decisions?: any[]; /** names already taken */ names: string[]; /** may keep the answer as a case */ canKeep?: boolean }) {
  const { out } = own; const top = useRef<HTMLDivElement>(null);
  useEffect(() => { if (out) top.current?.scrollIntoView({ block: 'nearest' }); }, [out]);
  const rows = answerRows(out?.output);
  return (
    <div className="space-y-4">
      <div ref={top} aria-live="polite">
        {out?.error && <div className="text-[14px] text-[#da1e28] break-words">{out.error}</div>}
        {out && !out.error && <div className="space-y-4">
          <section><h3 className="m-0 mb-1 text-[14px] font-semibold text-[#161616]">Answer</h3>
            <SetRows projectId={own.projectId} trace={out.trace} decisions={decisions} label={label} rows={own.ruleId ? rows : rows.filter(([k]) => ['outcome', 'decisionResult', 'reasons', 'reasonText'].includes(k))} />
            {!own.ruleId && rows.length > 0 && <Fold title={`all ${rows.length} values`}><SetRows projectId={own.projectId} trace={out.trace} decisions={decisions} label={label} rows={rows} /></Fold>}</section>
          {out.trace && <StepList projectId={own.projectId} trace={out.trace} label={label} decisions={decisions} />}
          {canKeep && <KeepAsCase own={own} names={names} />}
        </div>}
      </div>
      <section>
        <h3 className="m-0 mb-1 text-[14px] font-semibold text-[#161616]">Input</h3>
        {fields.length ? <div className="space-y-1">{fields.map(f => <label key={f.name} className="grid grid-cols-[minmax(0,1fr)_160px] items-center gap-2 text-[13px]"><span className="text-[#525252] truncate" title={f.name}>{label(f.name)}</span>
          <FmtInput className="h-8 w-full px-2 bg-[#f4f4f4] border-b border-[#8d8d8d] text-[14px] text-right tabular-nums outline-none focus:outline focus:outline-2 focus:outline-[#0f62fe] focus:-outline-offset-2" size={1} aria-label={label(f.name)} value={toText(readPath(own.value, f.name))}
            onKeyDown={e => { if (e.key === 'Enter' && !own.running) own.run(); }} onChange={t => own.set(setPath(own.value, f.name, t === '' ? undefined : fromText(t, f.type)))} /></label>)}</div>
          : <div className="text-[14px] text-[#525252]">{own.ruleId ? 'This rule reads no data yet' : 'The rules read no data yet'}</div>}
      </section>
    </div>
  );
}

function KeepAsCase({ own, names }: { own: TryOwnState; names: string[] }) {
  const qc = useQueryClient();
  const [name, setName] = useState(''); const [kept, setKept] = useState(''); const [err, setErr] = useState(''); const [busy, setBusy] = useState(false);
  const { expected } = expectedFrom(own.out?.output); const n = name.trim();
  // a case that expects an answer with a stopped step in it could never pass
  const stopped = stepErrors(own.out?.trace);
  const why = stopped.length ? `Not kept as a case while ${stopped[0].name}${stopped[0].line ? ` line ${stopped[0].line}` : ''} stops` : !Object.keys(expected).length ? 'Nothing in this answer to expect' : '';
  // the server replaces a case of the same name
  const taken = !!n && n !== kept && names.some(x => x === n);
  const save = async () => {
    setBusy(true); setErr('');
    try {
      if (own.ruleId) { await api.post('/platform/tests/sheet', { targetType: 'rule', targetId: own.ruleId, rows: [{ name: n, input: own.value, expectations: Object.entries(expected).map(([path, value]) => ({ kind: 'equals', path, value })) }] }); await qc.invalidateQueries({ queryKey: ['test-sheet', 'rule', own.ruleId] }); }
      else { await api.post('/platform/tests/import', { projectId: own.projectId, topicId: own.topicId, rows: [{ name: n, input: own.value, expected }] }); await qc.invalidateQueries({ queryKey: ['topic-tests'] }); }
      setKept(n); setName('');
    } catch (e: any) { setErr(e?.message || String(e)); } finally { setBusy(false); }
  };
  if (why) return <div className="text-[13px] text-[#525252]">{why}</div>;
  return (
    <form className="space-y-1" onSubmit={e => { e.preventDefault(); if (n && !taken && !busy) save(); }}>
      <div className="flex gap-2 items-center">
        <input value={name} onChange={e => setName(e.target.value)} placeholder="Case name" aria-label="Case name" aria-invalid={taken} className="flex-1 min-w-0 h-8 px-2 bg-[#f4f4f4] border-b border-[#8d8d8d] text-[14px] outline-none focus:outline focus:outline-2 focus:outline-[#0f62fe] focus:-outline-offset-2" />
        <button type="submit" disabled={!n || taken || busy} className="h-8 px-3 text-[14px] text-[#0f62fe] hover:bg-[#e8e8e8] disabled:opacity-40">{busy ? 'Saving' : 'Save as case'}</button>
      </div>
      <div role="status" className="text-[13px]">{taken ? <span className="text-[#da1e28]">There is a case named {n}</span> : err ? <span className="text-[#da1e28]">{err}</span> : kept ? <span className="text-[#198038]">Saved as case {kept}, expecting this answer</span> : null}</div>
    </form>
  );
}
