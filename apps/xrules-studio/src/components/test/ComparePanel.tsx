'use client';
// Test > Compare: what a change does to the answers, and why. The whole product as it is now against its saved baseline, or
// one rule, version against version: on the saved cases, on the last live calls, with one field varied, or on typed values.
// What changed is listed; what gives the same answer is one line with its count. Results stay until something is edited.
import { NotPerformed } from '@/components/simulation/NotPerformed';
import { useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { api, rulesApi, simulationsApi } from '@/lib/api';
import { Dropdown } from '@/components/pipeline/Dropdown';
import { Btn, Notice, Table, TableBox, Td, fmtTime } from '@/components/pipeline/ui';
import { Empty, Status, WorkArea } from '@/components/ui/frame';
import { FmtInput } from '@/components/ui/FmtInput';
import { HeadButton } from '@/components/topic/TopicTests';
import { Fold, ValueRows } from '@/components/topic/CaseDetail';
import { linkCls, stepHref } from '@/components/topic/step-link';
import { answerRows, changedFirst, leafPaths, readPath, showValue, sideText, stampOf, strip, whyParts } from '@/lib/product-test';
import { againstOf, type CompareData, type Ver } from '@/lib/product-address';
import { fromText, toText, type Field } from './FieldsEditor';
import { useKeptRun, useKeptState, useTestAddress } from './kept';
import { setPath, type TryOwnState } from './TryOwn';

export type SCase = { id: string; name: string; input: any; scope: 'rule' | 'topic'; expect: { path: string; value: any }[]; status?: string };
type Label = (k: string) => string;
const vName = (v: Ver | '', live?: number) => (v === '' ? 'None' : v === 'draft' ? 'Draft' : v === live ? `Live v${v}` : `v${v}`);
const cell = 'px-4 h-10 border-b border-[#e0e0e0] truncate';
const th = 'h-10 px-4 text-left font-semibold truncate';

/** A dropdown with its name in front, on one line of the toolbar. */
const Pick = ({ id, name, w, children }: { id: string; name: string; w: string; children: React.ReactNode }) => (
  <div className="flex items-center gap-2"><label htmlFor={id} className="text-[13px] text-[#525252] whitespace-nowrap">{name}</label><div className={w}>{children}</div></div>
);

export function ComparePanel({ projectId, rule, topic, rules, saved, casesKnown, own, fields, label, switcher, headSlot, onSaveBaseline }: {
  projectId: string; rule?: any; topic?: any; /** the rules that can be compared by version */ rules: any[]; saved: SCase[]; /** all lists of cases have answered */ casesKnown: boolean; own: TryOwnState; fields: Field[]; label: Label;
  switcher: React.ReactNode; headSlot?: HTMLElement | null; /** opens the page's "Save as baseline" dialog; left out for who may not */ onSaveBaseline?: () => void;
}) {
  const a = useTestAddress();
  const whole = !!topic && (a.compare === 'baseline' || !rules.length);
  const theRule = rule || rules.find(r => r.id === a.rule) || rules[0];
  const what = topic && <Pick id="cmp-what" name="Compare" w="w-[220px]"><Dropdown id="cmp-what" value={whole ? '' : theRule?.id} onChange={v => a.set({ compare: v ? 'rule' : 'baseline', rule: v || null, case: null, data: null, now: null, with: null })}
    options={[{ value: '', label: 'Whole product' }, ...rules.map(r => ({ value: r.id, label: r.name }))]} /></Pick>;
  // thousands of rows and their measures are another job
  const large = topic && <Link href={`/p/${projectId}/topics/${topic.id}/simulation`} className="ml-auto h-10 px-4 inline-flex items-center text-[14px] text-[#0f62fe] hover:bg-[#e8e8e8] hover:no-underline">Simulation</Link>;
  const p = { projectId, saved, label, headSlot, bar: (rest: React.ReactNode) => <div className="flex flex-wrap items-center gap-x-4 gap-y-2 min-h-12 pb-2">{switcher}{what}{rest}{large}</div> };
  if (whole) return <Baseline {...p} topic={topic} onSaveBaseline={onSaveBaseline} />;
  return theRule ? <RuleVersions key={theRule.id} {...p} rule={theRule} casesKnown={casesKnown} own={own} fields={fields} scope={topic ? 'topic' : 'rule'} decisions={topic?.decisions} /> : <>{p.bar(null)}</>;
}

type Shared = { projectId: string; saved: SCase[]; label: Label; headSlot?: HTMLElement | null; bar: (rest: React.ReactNode) => React.ReactNode };

// ---- the whole product against its baseline

const pc = (x?: number | null) => (x == null ? '—' : `${(x * 100).toFixed(1)}%`);
const money = (x?: number | null) => (x == null ? '—' : Math.round(x).toLocaleString('en-US'));
const delta = (x?: number | null, y?: number | null, f: (n: number) => string = n => money(n)) => (x == null || y == null || x === y ? '' : `${y > x ? '+' : '−'}${f(Math.abs(y - x))}`);

function Baseline({ projectId, topic, saved, label, headSlot, bar, onSaveBaseline }: Shared & { topic: any; onSaveBaseline?: () => void }) {
  const a = useTestAddress(); const base = topic.settings?.baseline; const ds: any[] = topic.decisions || [];
  const stamp = useMemo(() => stampOf([base?.at, ds.map(d => [d.id, d.status === 'archived', d.definition]), topic.settings, topic.stages, saved.map(c => [c.id, c.input])]), [topic, saved]); // eslint-disable-line react-hooks/exhaustive-deps
  const k = useKeptRun(`impact:${topic.id}`, [stamp]); const r = k.result;
  const go = () => k.run(() => api.post<any>(`/platform/topics/${topic.id}/impact`, {}));
  const btn = (kind: string) => <Btn kind={kind} disabled={k.running} onClick={go}>{k.running ? 'Comparing' : 'Compare'}</Btn>;
  const sel = r?.changed.find((c: any) => c.id === a.caseId); const all = r ? r.before.cases + (r.hidden || 0) : 0; const same = all - (r?.changed.length || 0);
  const outcomes: string[] = r ? Array.from(new Set([...Object.keys(r.before.outcomes || {}), ...Object.keys(r.after.outcomes || {})])) : [];
  const empty = (text: React.ReactNode, action?: React.ReactNode) => <Empty boxed action={action}>{text}</Empty>;
  const figure = (name: string, x: string | number, y: string | number, d: string) => <tr key={name}><Td className="!px-2 !whitespace-normal text-[13px]">{name}</Td><Td className="!px-2 text-right text-[13px]">{x}</Td><Td className="!px-2 text-right text-[13px]">{y}</Td><Td className="!px-2 text-right text-[13px]">{d}</Td></tr>;
  return (
    <section aria-label="Compare">
      {bar(base && <span className="text-[13px] text-[#525252]">Draft against the baseline of {fmtTime(base.at)}{base.by ? `, saved by ${base.by}` : ''}</span>)}
      {base && saved.length > 0 && <HeadButton slot={headSlot}>{btn('primary')}</HeadButton>}
      {k.error && <div className="mb-4"><Notice kind="error">{k.error}</Notice></div>}
      {!base ? empty('No baseline saved yet. It keeps the rules as they are now, to compare later changes with.', onSaveBaseline ? <Btn kind="tertiary" onClick={onSaveBaseline}>Save as baseline</Btn> : null)
        : !saved.length ? empty('No cases to compare', <Btn kind="tertiary" onClick={() => a.set({ compare: null, case: null })}>Go to cases</Btn>)
        : k.running ? empty(`Running ${saved.length} case${saved.length === 1 ? '' : 's'} on both`)
        : !r ? empty('Not compared yet, or something changed since', headSlot === undefined && btn('tertiary')) : <>
        <div className="mb-3 text-[14px] text-[#161616]"><span className="font-semibold">{r.changed.length} of {all} cases changed</span> · approval {pc(r.before.approvalRate)} to {pc(r.after.approvalRate)} · average credit line {money(r.before.avgApprovedLine)} to {money(r.after.avgApprovedLine)}
          <div className="text-[13px] text-[#525252]">Rules changed since the baseline: {r.changedDecisions.length ? r.changedDecisions.map((d: any) => `${d.name} (${d.change === 'added' ? 'new' : 'edited'})`).join(', ') : 'none'}</div>
          {r.hidden > 0 && <div className="text-[13px] text-[#525252]" data-testid="cases-hidden">{r.hidden === 1 ? '1 recorded decision is' : `${r.hidden} recorded decisions are`} not in the figures: you may not see {r.hidden === 1 ? 'its' : 'their'} data</div>}</div>
        <NotPerformed of={r.notPerformed} />
        <WorkArea width={400} asideTitle={sel ? sel.name : 'Before and after'} asideKey={sel?.id} onClose={sel ? () => a.set({ case: null }) : undefined} closable={sel ? undefined : 'product-compare'} asideFlush={!sel}
          aside={sel ? <ChangedCase projectId={projectId} topic={topic} c={sel} line={r.lineWord} label={label} />
            : <Table search={false} head={['', { label: 'Baseline', right: true }, { label: 'Now', right: true }, { label: 'Change', right: true }]}>
                {figure('Approved', r.before.approved, r.after.approved, delta(r.before.approved, r.after.approved, String))}
                {figure('Approval rate', pc(r.before.approvalRate), pc(r.after.approvalRate), delta(r.before.approvalRate, r.after.approvalRate, x => `${(x * 100).toFixed(1)} pts`))}
                {figure('Average credit line, approved', money(r.before.avgApprovedLine), money(r.after.avgApprovedLine), delta(r.before.avgApprovedLine, r.after.avgApprovedLine))}
                {figure('Total credit line, approved', money(r.before.totalApprovedLine), money(r.after.totalApprovedLine), delta(r.before.totalApprovedLine, r.after.totalApprovedLine))}
                {outcomes.map(o => figure(o, r.before.outcomes[o] || 0, r.after.outcomes[o] || 0, delta(r.before.outcomes[o] || 0, r.after.outcomes[o] || 0, String)))}
              </Table>}>
          <div className="list-box"><TableBox label="Cases that changed" stack><table className="w-full table-fixed text-[14px]">
            <thead><tr><th className={th} style={{ width: '24%' }}>Case</th><th className={th} style={{ width: '20%' }}>Baseline</th><th className={th} style={{ width: '20%' }}>Now</th><th className={th}>Why</th></tr></thead>
            <tbody>
              {r.changed.map((c: any) => { const why = (c.why || []).map((w: any) => `${w.step}: ${whyParts(w, label).join(', ')}`); return (
                <tr key={c.id} aria-current={sel?.id === c.id ? 'true' : undefined} onClick={() => a.set({ case: sel?.id === c.id ? null : c.id })} className={`cursor-pointer ${sel?.id === c.id ? 'bg-[#edf5ff]' : 'hover:bg-[#e8e8e8]'}`}>
                  <td className="px-4 py-2 h-10 border-b border-[#e0e0e0]"><button type="button" className="block w-full break-words text-left text-[#161616] hover:underline">{c.name}</button></td>
                  {c.inputHidden ? <td colSpan={3} className={`${cell} text-[#525252]`}>{HIDDEN}</td> : <><td className={`${cell} tabular-nums`} title={sideText(c.before, c.after)}>{sideText(c.before, c.after)}</td><td className={`${cell} tabular-nums`} title={sideText(c.after, c.before)}>{sideText(c.after, c.before)}</td>
                  <td className={`${cell} text-[13px]`} title={why.join('\n')}>{why[0] || '—'}{why.length > 1 ? ` and ${why.length - 1} more` : ''}</td></>}</tr>); })}
              <tr><td colSpan={4} className={`${cell} text-[#525252]`}>{!same ? 'Every case changed' : !r.changed.length ? 'Every case gets the same answer as the baseline' : `${same} case${same === 1 ? '' : 's'} with the same answer`}</td></tr>
            </tbody></table></TableBox></div>
        </WorkArea></>}
    </section>
  );
}

const HIDDEN = 'Recorded decision: you may not see its data';

function ChangedCase({ projectId, topic, c, line, label }: { projectId: string; topic: any; c: any; line?: string; label: Label }) {
  const row = (name: string, x: any, y: any) => <tr key={name} className={showValue(x) === showValue(y) ? '' : 'font-semibold'}><td className="py-1 pr-2 font-normal text-[#525252]">{name}</td><td className="py-1 pr-2 tabular-nums break-words">{showValue(x)}</td><td className="py-1 tabular-nums break-words">{showValue(y)}</td></tr>;
  if (c.inputHidden) return <div className="text-[14px] text-[#525252]">{HIDDEN}</div>;
  return (
    <div className="space-y-4">
      <table className="w-full table-fixed text-[14px]"><thead><tr className="!bg-white text-[12px] text-[#525252]"><th className="text-left font-normal pb-1"><span className="sr-only">Value</span></th><th className="text-left font-normal pb-1">Baseline</th><th className="text-left font-normal pb-1">Now</th></tr></thead>
        <tbody>{row('Outcome', c.before.outcome, c.after.outcome)}{row(line ? label(line) : 'Credit line', c.before.line, c.after.line)}{row('Reasons', String(c.before.reasons || '').split(':').join(' '), String(c.after.reasons || '').split(':').join(' '))}</tbody></table>
      <section><h3 className="m-0 mb-1 text-[14px] font-semibold text-[#161616]">Why</h3>
        <ol className="m-0 p-0 list-none text-[13px]">{(c.why || []).map((w: any, i: number) => { const d = (topic.decisions || []).find((x: any) => x.name === w.step); return (
          <li key={i} className="py-2 border-t border-[#e0e0e0] break-words">{d ? <Link href={stepHref(projectId, d.id, topic.decisions)} className={`text-[14px] ${linkCls}`}>{w.step}</Link> : <span className="text-[14px]">{w.step}</span>}{!w.inBaseline ? ' (new)' : ''}
            {whyParts(w, label).map(x => <div key={x}>{x[0].toUpperCase() + x.slice(1)}</div>)}</li>); })}</ol>
        {!(c.why || []).length && <div className="text-[13px] text-[#525252]">No step gave another value</div>}</section>
      <Link href={`/p/${projectId}/why?topic=${topic.id}&case=${c.id}`} className={`inline-block text-[14px] ${linkCls}`}>Open full explanation</Link>
    </div>
  );
}

// ---- one rule, version against version

function RuleVersions({ projectId, rule, saved, casesKnown, own, fields, label, headSlot, bar, scope, decisions }: Shared & { rule: any; casesKnown: boolean; own: TryOwnState; fields: Field[]; scope: 'rule' | 'topic'; decisions?: any[] }) {
  const adr = useTestAddress(); const { data } = adr;
  const { data: versions = [], isFetched } = useQuery({ queryKey: ['rule-versions', rule.id], queryFn: () => rulesApi.versions(rule.id) });
  const nums = useMemo(() => Array.from(new Set((versions as any[]).map(v => Number(v.version)))).sort((x, y) => y - x), [versions]);
  const live = useMemo(() => Math.max(0, ...(versions as any[]).filter(v => String(v.status).toUpperCase() === 'PUBLISHED').map(v => Number(v.version))) || undefined, [versions]);
  const now = adr.now; const against = againstOf(adr, live);
  const [axis, setAxis] = useKeptState<string>(['vary-field', rule.id], ''); const [values, setValues] = useKeptState<string>(['vary-values', rule.id], '1, 2, 3, 4, 5'); const [from, setFrom] = useKeptState<string>(['vary-from', rule.id], '');
  const ax = axis || fields[0]?.name || ''; const ownCase: SCase = { id: 'own', name: 'Your own values', input: own.value, scope, expect: [] };
  const base = data === 'vary' ? (from === 'own' ? ownCase : saved.find(c => c.id === from) || saved[0] || ownCase) : ownCase;
  const stamp = useMemo(() => stampOf([rule.updatedAt, rule.definition, (decisions || []).map(d => d.updatedAt), data === 'saved' ? saved.map(c => [c.id, c.input]) : data === 'own' ? own.value : data === 'vary' ? [ax, values, base.input] : 0]), [rule, decisions, data, saved, own.value, ax, values, base.input]);
  const k = useKeptRun(`rule:${rule.id}`, [now, against, data, stamp]);
  const ready = data === 'saved' ? saved.length > 0 : data === 'vary' ? !!ax && !!values.trim() : data === 'own' ? fields.length > 0 : true;
  const go = () => k.run(async () => {
    const body = { projectId, ruleId: rule.id, name: `test ${rule.slug || rule.id}` };
    const check = (r: any) => { if (r?.result?.error) throw new Error(String(r.result.error)); return r?.result; };
    if (data === 'recent') { const b = against === '' ? live ?? 'draft' : against; return { kind: 'recent', a: b, b: now, r: check(await simulationsApi.replay({ ...body, versionA: b, versionB: now, sampleSize: 50 })) }; }
    if (data === 'vary') {
      const vals = values.split(',').map(x => x.trim()).filter(Boolean).map(x => (!isNaN(Number(x)) ? Number(x) : x));
      const one = (v: Ver) => simulationsApi.sweep({ ...body, version: v, baseInput: base.input || {}, scope: base.scope, axis: ax, values: vals }).then(check);
      const [rb, ra] = await Promise.all([one(now), against === '' ? null : one(against)]);
      return { kind: 'vary', axis: ax, base: base.name, a: against, b: now, pb: rb?.points || [], pa: ra?.points || null };
    }
    const list = data === 'own' ? [ownCase] : saved;
    return { kind: 'cases', a: against, b: now, list, r: check(await simulationsApi.diff({ ...body, versionA: against === '' ? now : against, versionB: now, cases: list.map(c => ({ name: c.name, input: c.input, scope: c.scope })) })) };
  });
  // the approval page links here with ?compare=live: the draft against what is live, run straight away, once every case is known
  const auto = useRef(false);
  useEffect(() => { if (adr.runNow && isFetched && casesKnown && live && saved.length && !auto.current) { auto.current = true; if (!k.result) go(); } }, [adr.runNow, isFetched, casesKnown, live, saved.length]); // eslint-disable-line react-hooks/exhaustive-deps

  // the choice is written out, so that a link to it opens the same comparison
  const set = (p: Record<string, string | null>) => adr.set({ compare: 'rule', case: null, ...p });
  const verOpts = [{ value: 'draft', label: 'Draft' }, ...nums.map(n => ({ value: String(n), label: vName(n, live) }))];
  const res = k.result; const runBtn = <Btn onClick={go} disabled={!ready || k.running}>{k.running ? 'Running' : against === '' ? 'Run' : 'Compare'}</Btn>;
  return (
    <section aria-label="Compare">
      {bar(<>
        <Pick id="cmp-now" name="Version" w="w-[120px]"><Dropdown id="cmp-now" value={String(now)} onChange={v => set({ now: v === 'draft' ? null : v })} options={verOpts} /></Pick>
        <Pick id="cmp-with" name="against" w="w-[130px]"><Dropdown id="cmp-with" value={String(against)} onChange={v => set({ with: v || 'none' })} options={[{ value: '', label: 'None' }, ...verOpts.filter(o => o.value !== String(now))]} /></Pick>
        <Pick id="cmp-data" name="on" w="w-[180px]"><Dropdown id="cmp-data" value={data} onChange={v => set({ data: v === 'saved' ? null : v })} options={([['saved', 'Saved cases'], ['recent', 'Recent live calls'], ['vary', 'Vary one field'], ['own', 'Your own values']] as [CompareData, string][]).map(([value, l]) => ({ value, label: l, hint: value === 'saved' ? String(saved.length) : undefined }))} /></Pick>
        {headSlot === undefined && runBtn}
      </>)}
      {headSlot !== undefined && <HeadButton slot={headSlot}>{runBtn}</HeadButton>}
      {data === 'vary' && <div className="flex flex-wrap items-center gap-x-4 gap-y-2 mb-3">
        <Pick id="cmp-axis" name="Field" w="w-[220px]"><Dropdown id="cmp-axis" value={ax} onChange={setAxis} options={fields.map(f => ({ value: f.name, label: label(f.name), hint: label(f.name) !== f.name ? f.name : undefined }))} /></Pick>
        <Pick id="cmp-vals" name="Values" w="w-[260px]"><input id="cmp-vals" className="h-10 w-full px-3 bg-[#f4f4f4] border-b border-[#8d8d8d] text-[14px] tabular-nums outline-none focus:outline focus:outline-2 focus:outline-[#0f62fe] focus:-outline-offset-2" value={values} onChange={e => setValues(e.target.value)} /></Pick>
        <Pick id="cmp-from" name="Start from" w="w-[220px]"><Dropdown id="cmp-from" value={base.id} onChange={setFrom} options={[...saved.map(c => ({ value: c.id, label: c.name || '(no name)' })), { value: 'own', label: 'Your own values' }]} /></Pick>
      </div>}
      {(data === 'own' || (data === 'vary' && base.id === 'own')) && <OwnRow fields={fields} own={own} label={label} />}
      {k.error && <div className="mb-4"><Notice kind="error">{k.error}</Notice></div>}
      {!res && !k.error && <Empty boxed action={!k.running && data === 'saved' && !saved.length && <Btn kind="tertiary" onClick={() => adr.set({ compare: null, case: null })}>Go to cases</Btn>}>{k.running ? 'Running' : data === 'saved' && !saved.length ? 'No cases to run' : 'Not run yet, or something changed since'}</Empty>}
      <NotPerformed of={(res as any)?.r?.notPerformed} />
      {res?.kind === 'cases' && <Rows res={res} live={live} label={label} sel={adr.caseId} onSel={id => adr.set({ case: id })} rows={(res.r?.cases || []).map((c: any, i: number) => ({ ...c, id: res.list[i]?.id || String(i), expect: res.list[i]?.expect || [], status: res.b === 'draft' ? saved.find(x => x.id === res.list[i]?.id)?.status : undefined }))} total={res.r?.total || 0} what="cases" />}
      {res?.kind === 'recent' && (res.r?.total ? <Rows res={res} live={live} label={label} sel={adr.caseId} onSel={id => adr.set({ case: id })} rows={(res.r.samples || []).map((s: any, i: number) => ({ ...s, id: String(s.executionId || i), name: String(s.executionId || i + 1).slice(0, 10), changed: true, expect: [] }))} total={res.r.total} count={res.r.diverged} what="recent live calls" />
        : <Empty boxed>No live calls of this rule yet</Empty>)}
      {res?.kind === 'vary' && <VaryTable res={res} live={live} label={label} />}
    </section>
  );
}

/** One value per input field in a row, for a run on typed values; the same values as "Try your own input". */
function OwnRow({ fields, own, label }: { fields: Field[]; own: TryOwnState; label: Label }) {
  if (!fields.length) return <div className="mb-4"><Empty boxed>The rules read no data yet</Empty></div>;
  return (
    <div className="mb-4 overflow-x-auto border border-[#e0e0e0] bg-white" tabIndex={0} role="group" aria-label="Your own values">
      <table className="border-collapse text-[14px] min-w-full">
        <thead><tr>{fields.map(f => <th key={f.name} className="h-10 px-2 text-left font-semibold whitespace-nowrap" title={f.name}>{label(f.name)}</th>)}</tr></thead>
        <tbody><tr>{fields.map(f => <td key={f.name} className="p-0 border-r border-[#e0e0e0] last:border-r-0">
          <FmtInput className="h-10 w-full min-w-[110px] px-2 bg-transparent text-[14px] text-right tabular-nums outline-none focus:outline focus:outline-2 focus:outline-[#0f62fe] focus:-outline-offset-2" size={1} aria-label={label(f.name)} value={toText(readPath(own.value, f.name))} onChange={t => own.set(setPath(own.value, f.name, t === '' ? undefined : fromText(t, f.type)))} />
        </td>)}</tr></tbody>
      </table>
      {Object.keys(own.value).length > 0 && <button type="button" className="h-8 px-2 text-[14px] text-[#0f62fe] hover:underline" onClick={() => own.set({})}>Clear</button>}
    </div>
  );
}

/** What a run gave, short: the values asked for, else the outcome, else the first few. */
function brief(o: any, label: Label, keys?: string[]) {
  if (!o || typeof o !== 'object') return showValue(o);
  if (keys?.length) return keys.map(x => `${label(x)}: ${showValue(readPath(o, x))}`).join(' · ');
  if (o.outcome !== undefined) return `${label('outcome')}: ${showValue(o.outcome)}`;
  return answerRows(o).slice(0, 6).map(([x, v]) => `${label(x)}: ${showValue(v)}`).join(' · ') || '—';
}

type Row = { id: string; name: string; a: any; b: any; errorA?: string; errorB?: string; changed: boolean; fields?: string[]; input: any; expect: { path: string; value: any }[]; status?: string };
function Rows({ res, live, label, rows, total, count, what, sel, onSel }: { res: any; live?: number; label: Label; rows: Row[]; total: number; count?: number; what: string; sel: string | null; onSel: (id: string | null) => void }) {
  const two = res.a !== ''; const [more, setMore] = useState(false);
  const fieldsOf = (x: Row) => (x.fields || Array.from(new Set([...Object.keys(x.a || {}), ...Object.keys(x.b || {})])).filter(f => JSON.stringify(x.a?.[f]) !== JSON.stringify(x.b?.[f]))).filter(f => !f.startsWith('_'));
  const { changed, same } = changedFirst(rows); const n = count ?? changed.length;
  // nothing to compare with: every case is the answer
  const list = !two ? rows : more ? [...changed, ...same] : changed; const open = rows.find(r => r.id === sel);
  const judged = rows.some(r => r.status && r.status !== 'PENDING'); const keysOf = (x: Row) => (two && x.changed ? fieldsOf(x) : x.expect.length ? x.expect.slice(0, 3).map(e => e.path) : undefined);
  const side = (x: Row, k: 'a' | 'b') => { const e = k === 'a' ? x.errorA : x.errorB; const t = e || brief(x[k], label, keysOf(x)); return <td className={`${cell} tabular-nums ${e ? 'text-[#da1e28]' : ''}`} title={t}>{t}</td>; };
  const diff = open ? fieldsOf(open) : [];
  return (
    <>
      <div className="mb-3 text-[14px] text-[#161616]">{two ? <><span className="font-semibold">{n} of {total} {what} changed</span> between {vName(res.a, live)} and {vName(res.b, live)}{count !== undefined && n > rows.length ? ` · the first ${rows.length} are listed` : ''}</> : `${total} ${what} on ${vName(res.b, live)}`}{judged ? ` · ${rows.filter(r => r.status === 'PASS').length} of ${rows.filter(r => r.status && r.status !== 'PENDING').length} passed on the draft` : ''}</div>
      <WorkArea width={400} asideTitle={open?.name} asideKey={open?.id} onClose={() => onSel(null)} aside={open && <div className="space-y-4">
        {[open.errorA && two ? `${vName(res.a, live)}: ${open.errorA}` : '', open.errorB ? `${vName(res.b, live)}: ${open.errorB}` : ''].filter(Boolean).map(t => <div key={t} className="text-[14px] text-[#da1e28] break-words">{t}</div>)}
        {two && diff.length > 0 && <section><h3 className="m-0 mb-1 text-[14px] font-semibold text-[#161616]">{diff.length} value{diff.length === 1 ? '' : 's'} changed</h3>
          {diff.map(f => <div key={f} className="py-2 border-t border-[#e0e0e0] text-[14px]"><div className="text-[#525252] break-words" title={f}>{label(f)}</div><dl className="m-0 grid grid-cols-[72px_minmax(0,1fr)] tabular-nums"><dt className="text-[#525252]">{vName(res.a, live)}</dt><dd className="m-0 break-words">{showValue(open.a?.[f])}</dd><dt className="text-[#525252]">{vName(res.b, live)}</dt><dd className="m-0 break-words font-semibold">{showValue(open.b?.[f])}</dd></dl></div>)}</section>}
        {two && !open.changed && <div className="text-[14px]">The same answer on both</div>}
        {open.expect.length > 0 && <section><h3 className="m-0 mb-1 text-[14px] font-semibold text-[#161616]">Expected</h3><ValueRows label={label} rows={open.expect.map(e => [strip(e.path), e.value])} /></section>}
        <div><Fold title={`all values on ${vName(res.b, live)}`}><ValueRows label={label} rows={answerRows(open.b)} /></Fold>
          <Fold title="the input"><ValueRows label={label} rows={leafPaths(open.input).map(p => [p, readPath(open.input, p)])} /></Fold></div>
      </div>}>
        <div className="list-box"><TableBox label={what} stack><table className="w-full table-fixed text-[14px]">
          <thead><tr><th className={th} style={{ width: '26%' }}>{what === 'cases' ? 'Case' : 'Call'}</th>{two && <th className={th}>{vName(res.a, live)}</th>}<th className={th}>{vName(res.b, live)}</th>{judged && <th className={th} style={{ width: 96 }}>Result</th>}</tr></thead>
          <tbody>{list.map(x => (
            <tr key={x.id} aria-current={sel === x.id ? 'true' : undefined} onClick={() => onSel(sel === x.id ? null : x.id)} className={`cursor-pointer ${sel === x.id ? 'bg-[#edf5ff]' : 'hover:bg-[#e8e8e8]'}`}>
              <td className="px-4 py-2 h-10 border-b border-[#e0e0e0]"><button type="button" className="block w-full break-words text-left text-[#161616] hover:underline">{x.name}</button></td>
              {two && side(x, 'a')}{side(x, 'b')}
              {judged && <td className={cell}>{x.status === 'PASS' ? <Status tone="pass">Pass</Status> : x.status === 'FAIL' || x.status === 'ERROR' ? <Status tone="fail">Fail</Status> : '—'}</td>}
            </tr>))}
            {two && total > n && <tr><td colSpan={4} className={`${cell} text-[#525252]`}>{total - n} with the same answer{same.length > 0 && <button type="button" aria-expanded={more} className="h-8 ml-2 px-2 text-[#0f62fe] hover:underline" onClick={() => setMore(m => !m)}>{more ? 'Hide' : 'Show'}</button>}</td></tr>}
          </tbody></table></TableBox></div>
      </WorkArea>
    </>
  );
}

function VaryTable({ res, live, label }: { res: any; live?: number; label: Label }) {
  const pts: any[] = res.pb; const pa: any[] | null = res.pa; const all = [...pts, ...(pa || [])];
  // only the results that move across the values (a product run returns every word it worked out)
  const moving = Array.from(new Set(all.flatMap(p => (p.output && typeof p.output === 'object' ? Object.keys(p.output) : [])))).filter(k => !k.startsWith('_') && new Set(all.map(p => toText(p.output?.[k]))).size > 1);
  const show = (p: any) => (!p ? '—' : p.error ? <span className="text-[#da1e28]">{p.error}</span> : brief(p.output, label, moving.length ? moving : undefined));
  return (
    <>
      <div className="mb-3 text-[14px] text-[#161616]">{label(res.axis)} varied from {res.base}{!moving.length && !all.some(p => p.error) ? ' · no result moves' : ''}</div>
      <Table search={false} head={[{ label: label(res.axis), width: '180px' }, ...(pa ? [vName(res.a, live)] : []), vName(res.b, live), ...(pa ? [{ label: 'Result', width: '110px' }] : [])]}>
        {pts.map((p, i) => { const o = pa?.[i]; const changed = o && (toText(o.output) !== toText(p.output) || !!o.error !== !!p.error); return (
          <tr key={i}><Td>{showValue(p.value)}</Td>{pa && <Td className="!whitespace-normal break-words py-2">{show(o)}</Td>}<Td className="!whitespace-normal break-words py-2">{show(p)}</Td>{pa && <Td className={changed ? 'font-semibold' : 'text-[#525252]'}>{changed ? 'Changed' : 'Same'}</Td>}</tr>); })}
      </Table>
    </>
  );
}
