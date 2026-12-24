'use client';
// Champion / challenger for one product: make a challenger from some of its rules, compare both on cases,
// send a share of live calls to it, read the results, and promote or roll back through approval.
import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { NoView, notYours } from '@/components/layout/NoView';
import { Table, Td, Btn, Input, Modal, PageHead, Panel, Notice, fmtTime } from '@/components/pipeline/ui';
import { Empty, Status } from '@/components/ui/frame';
import { Dropdown } from '@/components/pipeline/Dropdown';
import { useCan } from '@/lib/perms';
import { afterGoLive } from '@/lib/after-live';
import { useAuth } from '@/lib/store';
import { namesOf } from '@/lib/pick';
import { useTerms } from '@/lib/terms';
import { amountOf, badColumn, columnsQuery, numberResults } from '@/components/simulation/run-fields';
import { gapOf, numbersKept, points, type Gap } from './figures';

const STATUS: Record<string, string> = { DRAFT: 'Not live', RUNNING: 'Live split', PAUSED: 'Stopped', PROMOTION_PENDING: 'Waiting for approval to promote', PROMOTED: 'Promoted to champion', ROLLED_BACK: 'Rolled back', STOPPED: 'Stopped' };
const TONE: Record<string, 'pass' | 'attn' | 'action' | 'draft'> = { RUNNING: 'action', PROMOTION_PENDING: 'attn', PROMOTED: 'pass' };
const pc = (x?: number | null) => (x == null ? '—' : `${(x * 100).toFixed(1)}%`);
const money = (x?: number | null) => (x == null ? '—' : Math.round(x).toLocaleString('en-US'));

export default function ChallengersPage() {
  const { projectId, topicId } = useParams<{ projectId: string; topicId: string }>();
  const can = useCan({ projectId, topicId }); const qc = useQueryClient();
  const { data: topic, error: tErr } = useQuery({ queryKey: ['topic', topicId], queryFn: () => api.get<any>(`/platform/topics/${topicId}`) });
  const { data: list = [], isFetched } = useQuery({ queryKey: ['experiments', topicId], queryFn: () => api.get<any[]>(`/experiments?topic_id=${topicId}`) });
  const mayEdit = can('products', 'edit', { product: topic?.product }), maySubmit = can('products', 'submit', { product: topic?.product });
  const me = useAuth(s => s.user); const mayApprove = !!topic && can('products', 'approve', { product: topic.product });
  const [sel, setSel] = useState('');
  const id = sel || (list as any[])[0]?.id || '';
  const { data: e } = useQuery({ queryKey: ['experiment', id], queryFn: () => api.get<any>(`/experiments/${id}`), enabled: !!id });
  const { data: res } = useQuery({ queryKey: ['experiment-results', id], queryFn: () => api.get<any>(`/experiments/${id}/results`), enabled: !!id, refetchInterval: 10000 });
  const refresh = () => { qc.invalidateQueries({ queryKey: ['experiments', topicId] }); qc.invalidateQueries({ queryKey: ['experiment', id] }); qc.invalidateQueries({ queryKey: ['experiment-results', id] }); };

  const [name, setName] = useState(''); const [rule, setRule] = useState(''); const [making, setMaking] = useState(false); const make = () => { create.reset(); setMaking(true); };
  // the amount both sides are compared by: the one the product most likely grants, until another is chosen
  const { label } = useTerms(projectId); const numbers = useMemo(() => numberResults(topic), [topic]); const [picked, setPicked] = useState(''); const amount = picked || amountOf(numbers);
  const create = useMutation({ mutationFn: () => api.post<any>('/experiments', { topicId, name: name || 'Challenger', ruleIds: rule ? [rule] : [], settings: amount ? { line: amount } : undefined }), onSuccess: (x: any) => { setSel(x.id); setName(''); setRule(''); setPicked(''); setMaking(false); refresh(); } });
  const addRule = useMutation({ mutationFn: (ruleId: string) => api.post(`/experiments/${id}/change`, { ruleId }), onSuccess: refresh });
  const save = useMutation({ mutationFn: (b: any) => api.post(`/experiments/${id}/change`, b), onSuccess: refresh });
  const [n, setN] = useState('1000');
  const bt = useMutation({ mutationFn: (source: string) => api.post<any>(`/experiments/${id}/backtest`, { source, n: Number(n) || 1000 }), onSuccess: refresh });
  const [percent, setPercent] = useState(''); const [sticky, setSticky] = useState('');
  const ask = useMutation({ mutationFn: (b: any) => api.post(`/experiments/${id}/request`, b), onSuccess: refresh });
  const decide = useMutation({ mutationFn: (b: { review: string; decision: string }) => api.post(`/experiments/reviews/${b.review}/decide`, { decision: b.decision }), onSuccess: () => { refresh(); afterGoLive(qc, projectId); } });

  // who turned bad: a data set with the key of each decision and a flag
  const [from, setFrom] = useState(''); const [keyCol, setKeyCol] = useState(''); const [badCol, setBadCol] = useState('');
  const { data: sets } = useQuery(namesOf('dataset', projectId)); const seen = (sets || []).filter(d => d.canView);
  const { data: cols, error: colsError } = useQuery(columnsQuery(projectId, seen.find(d => d.id === from)));
  useEffect(() => { setKeyCol((cols || []).find(c => c.name === e?.stickyBy)?.name || ''); setBadCol(badColumn(cols || [])); }, [cols, id, e?.stickyBy]);
  const { data: known, error: knownError } = useQuery({ queryKey: ['experiment-outcomes', id, from, keyCol, badCol], enabled: !!id && !!from && !!keyCol && !!badCol, retry: false,
    queryFn: () => api.get<any>(`/experiments/${id}/results?dataset=${encodeURIComponent(from)}&key=${encodeURIComponent(keyCol)}&bad=${encodeURIComponent(badCol)}`) });
  const noOutcomes = (colsError || knownError) as any; const colPick = (cols || []).map(c => ({ value: c.name, label: c.name }));

  const decisions: any[] = topic?.decisions || [];
  const changes = Object.entries<any>(e?.changes || {});
  const b = e?.lastBacktest;
  const pending = (e?.reviews || []).find((r: any) => r.status === 'PENDING');
  const err = (save.error || bt.error || decide.error || addRule.error) as any; const asked = ask.error as any; const running = e?.status === 'RUNNING';
  // shown under the buttons that ask, which are far below the head
  const askError = (split: boolean) => (asked && (ask.variables?.action === 'split' || ask.variables?.action === 'pause') === split ? <div className="mt-3" role="alert"><Notice kind="error">{String(asked.message || asked)}</Notice></div> : null);

  if (notYours(tErr)) return <NoView says={notYours(tErr)!} />;
  return (
    <div className="page-pad">
      <PageHead title="Champion and challenger" status={<Link href={`/p/${projectId}/topics/${topicId}`} className="text-[14px] text-[#0f62fe] hover:underline">{topic?.name || 'Product'}</Link>}
        primary={mayEdit && <Btn onClick={make}>New challenger</Btn>} />
      {making && <Modal title="New challenger" onClose={() => setMaking(false)} onSubmit={() => create.mutate()} submitLabel="Create challenger" submitDisabled={!rule || create.isPending} error={create.error ? String((create.error as any).message) : null}>
        <Input id="ch-name" label="Name" value={name} onChange={setName} placeholder="Higher line multiplier" />
        <div><label htmlFor="ch-rule" className="block text-[12px] text-[#525252] mb-1.5">Rule to change</label><Dropdown id="ch-rule" value={rule} onChange={setRule} placeholder="Choose a rule" options={decisions.map((d: any) => ({ value: d.id, label: d.name }))} /></div>
        {numbers.length > 0 && <div><label htmlFor="ch-line" className="block text-[12px] text-[#525252] mb-1.5">Credit line in the answer</label><Dropdown id="ch-line" value={amount} onChange={setPicked} placeholder="Choose a result" options={numbers.map(x => (x.label === x.value ? { ...x, label: label(x.value) } : x))} /></div>}
      </Modal>}
      {err && <div className="mb-4"><Notice kind="error">{String(err.message || err)}</Notice></div>}

      {isFetched && !(list as any[]).length ? <Empty boxed>No challengers yet</Empty>
      : <div className="grid gap-4 lg:grid-cols-[260px_minmax(0,1fr)] items-start">
        <nav aria-label="Challengers" className="list-box overflow-hidden">
          {(list as any[]).map((x: any) => (
            <button key={x.id} type="button" onClick={() => setSel(x.id)} aria-current={x.id === id ? 'true' : undefined} className={`block w-full text-left px-4 py-3 ${x.id === id ? 'bg-[#edf5ff]' : 'hover:bg-[#f4f4f4]'}`}>
              <div className="text-[14px]">{x.name}</div><div className="text-[12px] text-[#525252]">{STATUS[x.status] || x.status}{x.status === 'RUNNING' ? ` · ${x.percent}% of calls` : ''}</div>
            </button>
          ))}
        </nav>

        {e && <div className="min-w-0 space-y-4">
          <Panel title={e.name} actions={<Status tone={TONE[e.status] || 'draft'}>{STATUS[e.status] || e.status}</Status>}>
            <div className="text-[14px] text-[#525252] mb-3">Made by {e.createdBy} on {fmtTime(e.createdAt)}{e.approvedBy ? ` · approved by ${e.approvedBy}` : ''}{e.promotedAt ? ` · promoted ${fmtTime(e.promotedAt)}` : ''}</div>
            {changes.map(([rid, c]) => <RuleEdit key={rid} c={c} canEdit={mayEdit && ['DRAFT', 'PAUSED'].includes(e.status)} onSave={(definition: any) => save.mutate({ ruleId: rid, definition })} onRemove={() => save.mutate({ ruleId: rid, remove: true })} />)}
            {mayEdit && e.status === 'RUNNING' && <div className="text-[14px] text-[#525252] mt-3">It is answering live calls. To change it, ask approval to stop the split first.</div>}
            {mayEdit && ['DRAFT', 'PAUSED'].includes(e.status) && <div className="w-80 max-w-full mt-3"><label htmlFor="ch-add" className="block text-[12px] text-[#525252] mb-1.5">Add another rule</label>
              <Dropdown id="ch-add" placeholder="Choose a rule" value="" onChange={v => addRule.mutate(v)} options={decisions.filter((d: any) => !e.changes?.[d.id]).map((d: any) => ({ value: d.id, label: d.name }))} /></div>}
          </Panel>

          <Panel title="Compare on cases">
            <div className="flex flex-wrap items-end gap-3">
              <Btn kind="tertiary" onClick={() => bt.mutate('cases')} disabled={bt.isPending}>Run on the product's cases</Btn>
              <Input id="bt-n" label="Made-up cases" mono value={n} onChange={setN} className="w-32" />
              <Btn kind="tertiary" onClick={() => bt.mutate('synthetic')} disabled={bt.isPending}>Run on made-up cases</Btn>
              {bt.isPending && <span className="text-[14px] text-[#525252]">Running</span>}
            </div>
            {b && <Backtest b={b} />}
          </Panel>

          <Panel title="Live split">
            <div className="text-[14px] mb-3">{e.status === 'RUNNING' ? `${e.percent}% of calls go to the challenger, ${100 - e.percent}% to the champion.` : 'No calls go to the challenger.'} {e.stickyBy ? `The same ${e.stickyBy} always gets the same side.` : 'The same request data always gets the same side.'}</div>
            {maySubmit && ['DRAFT', 'PAUSED', 'RUNNING'].includes(e.status) && <div className="flex flex-wrap items-end gap-3">
              <Input id="sp-p" label="Challenger share (%)" mono value={percent} onChange={setPercent} placeholder={String(e.percent)} className="w-40" />
              <Input id="sp-k" label="Same side for" mono value={running ? '' : sticky} onChange={setSticky} disabled={running} placeholder={e.stickyBy || 'applicant number'} className="w-72" />
              <Btn kind="tertiary" onClick={() => ask.mutate({ action: 'split', percent: Number(percent || e.percent), stickyBy: (!running && sticky) || e.stickyBy })}>{running ? 'Ask approval to change the share' : 'Ask approval to start'}</Btn>
              {e.status === 'RUNNING' && <Btn kind="ghost" onClick={() => ask.mutate({ action: 'pause' })}>Ask approval to stop</Btn>}
            </div>}
            {askError(true)}
            {res && <>
              <div className="flex flex-wrap items-end gap-3 mt-4">
                <div className="w-72 max-w-full"><label htmlFor="oc-set" className="block text-[12px] text-[#525252] mb-1.5">Outcomes from</label>
                  <Dropdown id="oc-set" value={from} onChange={setFrom} placeholder="None" options={[{ value: '', label: 'None' }, ...seen.map(d => ({ value: d.id, label: d.name }))]} /></div>
                {from && !!cols?.length && <>
                  <div className="w-56 max-w-full"><label htmlFor="oc-key" className="block text-[12px] text-[#525252] mb-1.5">Key column</label><Dropdown id="oc-key" value={keyCol} onChange={setKeyCol} placeholder="Choose" options={colPick} /></div>
                  <div className="w-56 max-w-full"><label htmlFor="oc-bad" className="block text-[12px] text-[#525252] mb-1.5">Bad flag column</label><Dropdown id="oc-bad" value={badCol} onChange={setBadCol} placeholder="Choose" options={colPick} /></div>
                </>}
              </div>
              {from && cols && !cols.length && <div className="mt-3 text-[14px] text-[#525252]">No columns in this data set</div>}
              {from && noOutcomes && <div className="mt-3" role="alert"><Notice kind="error">{String(noOutcomes.message || noOutcomes)}</Notice></div>}
              <Results r={res} outcomes={from && known ? known.outcomes : undefined} />
            </>}
          </Panel>

          <Panel title="Promotion and requests">
            <div className="flex flex-wrap gap-3 items-center mb-4 empty:hidden">
              {maySubmit && ['DRAFT', 'RUNNING', 'PAUSED'].includes(e.status) && <Btn kind="tertiary" onClick={() => ask.mutate({ action: 'promote' })}>Ask approval to promote</Btn>}
              {maySubmit && e.status === 'PROMOTED' && <Btn kind="tertiary" onClick={() => ask.mutate({ action: 'rollback' })}>Ask approval to roll back</Btn>}
            </div>
            {askError(false) && <div className="mb-4">{askError(false)}</div>}
            <Table head={['Request', 'Asked by', 'When', 'Result', '']} empty={(e.reviews || []).length ? undefined : <Empty>No requests yet</Empty>}>
              {(e.reviews || []).map((r: any) => (
                <tr key={r.id}><Td className="!whitespace-normal py-2 break-words">{r.title}</Td><Td>{r.submittedBy}</Td><Td>{fmtTime(r.createdAt)}</Td>
                  <Td>{r.status === 'PENDING' ? 'Waiting' : r.status === 'APPROVED' ? `Approved by ${r.reviewedBy}` : r.status === 'REJECTED' ? `Rejected by ${r.reviewedBy}` : 'Replaced'}</Td>
                  <Td>{r.status !== 'PENDING' || r.id !== pending?.id ? null : !mayApprove || r.submittedBy === (me?.email || me?.id) ? <Link href={`/p/${projectId}/approvals?review=${r.id}`} className="text-[#0f62fe] hover:underline">Open request</Link> : <span className="flex gap-2"><Btn kind="ghost" onClick={() => decide.mutate({ review: r.id, decision: 'APPROVED' })}>Approve</Btn><Btn kind="ghost" onClick={() => decide.mutate({ review: r.id, decision: 'REJECTED' })}>Reject</Btn></span>}</Td></tr>
              ))}
            </Table>
          </Panel>
        </div>}
      </div>}
    </div>
  );
}

/** One changed rule: formula lines or table cells, each editable, with the champion's value beside it. */
function RuleEdit({ c, canEdit, onSave, onRemove }: { c: any; canEdit: boolean; onSave: (d: any) => void; onRemove: () => void }) {
  const [d, setD] = useState<any>(c.challenger); const champ = c.champion || {};
  const next = numbersKept(d, c.challenger, c.champion); const dirty = JSON.stringify(next) !== JSON.stringify(c.challenger);
  return (
    <div className="border-t border-[#e0e0e0] py-3">
      <div className="flex items-center justify-between mb-2"><div className="text-[16px]">{c.name}</div>
        {canEdit && <div className="flex gap-2">{dirty && <Btn kind="tertiary" onClick={() => onSave(next)}>Save challenger</Btn>}<Btn kind="ghost" onClick={onRemove}>Take out</Btn></div>}</div>
      {Array.isArray(d?.lines) ? (
        <Table head={['Result', 'Champion', 'Challenger']}>
          {d.lines.map((l: any, i: number) => { const was = champ.lines?.[i]?.expr; return (
            <tr key={i}><Td mono>{l.name}</Td><Td mono className="!whitespace-normal break-all text-[13px] w-[40%]">{was}</Td>
              <Td className="w-[45%] !whitespace-normal break-all">{canEdit ? <input aria-label={`${l.name} challenger`} className={`w-full h-9 px-2 font-mono text-[13px] border-b ${was !== l.expr ? 'border-[#0f62fe] bg-[#edf5ff]' : 'border-[#8d8d8d] bg-[#f4f4f4]'}`} value={l.expr}
                onChange={ev => setD({ ...d, lines: d.lines.map((x: any, j: number) => (j === i ? { ...x, expr: ev.target.value } : x)) })} /> : <span className="font-mono text-[13px]">{l.expr}</span>}</Td></tr>); })}
        </Table>
      ) : Array.isArray(d?.rules) ? (
        <Table head={['Line', 'When', 'Then']}>
          {d.rules.map((row: any, i: number) => (
            <tr key={row.id || i}><Td mono>{i + 1}</Td>
              <Td>{(row.inputs || []).map((v: any, k: number) => canEdit ? <input key={k} aria-label={`line ${i + 1} condition ${k + 1}`} className="h-9 px-2 mr-1 w-32 font-mono text-[13px] border-b border-[#8d8d8d] bg-[#f4f4f4]" value={v ?? ''} onChange={ev => setD({ ...d, rules: d.rules.map((x: any, j: number) => (j === i ? { ...x, inputs: x.inputs.map((y: any, q: number) => (q === k ? ev.target.value : y)) } : x)) })} /> : <span key={k} className="font-mono mr-2">{v}</span>)}</Td>
              <Td>{(row.outputs || []).map((v: any, k: number) => canEdit ? <input key={k} aria-label={`line ${i + 1} result ${k + 1}`} className="h-9 px-2 mr-1 w-32 font-mono text-[13px] border-b border-[#8d8d8d] bg-[#f4f4f4]" value={v ?? ''} onChange={ev => setD({ ...d, rules: d.rules.map((x: any, j: number) => (j === i ? { ...x, outputs: x.outputs.map((y: any, q: number) => (q === k ? ev.target.value : y)) } : x)) })} /> : <span key={k} className="font-mono mr-2">{v}</span>)}{(row.reasons || []).join(', ')}</Td></tr>
          ))}
        </Table>
      ) : <div className="text-[14px] text-[#525252]">{c.canView === false ? 'Your team cannot view this rule.' : 'This kind of rule is changed in its own editor.'}</div>}
    </div>
  );
}

const whyOf = (x: any) => x.why.map((w: any) => `${w.step}: ${w.words.slice(0, 3).map((y: any) => `${y.word} ${y.champion ?? '—'} to ${y.challenger ?? '—'}`).join(', ')}`).join(' · ');
function Backtest({ b }: { b: any }) {
  const rows: [string, (m: any) => string][] = [['Cases', m => String(m.cases)], ['Approved', m => String(m.approved)], ['Approval rate', m => pc(m.approvalRate)], ['Average credit line (approved)', m => money(m.avgLine)], ['Total credit line', m => money(m.totalLine)]];
  return (
    <div className="mt-4">
      <div className="text-[14px] text-[#525252] mb-2">{b.source === 'synthetic' ? 'Made-up' : 'Product'} cases, run {fmtTime(b.at)} by {b.by} · {b.differing} of {b.cases} cases answered differently</div>
      <Table head={['', { label: 'Champion', right: true }, { label: 'Challenger', right: true }]}>{rows.map(([k, f]) => <tr key={k}><Td>{k}</Td><Td className="text-right">{f(b.champion)}</Td><Td className="text-right">{f(b.challenger)}</Td></tr>)}</Table>
      {Object.keys(b.outcomeChanges || {}).length > 0 && <div className="text-[14px] mt-3">Decisions that change: {Object.entries(b.outcomeChanges).map(([k, v]) => `${k} ${v}`).join(' · ')}</div>}
      {b.examples?.length > 0 && <div className="mt-3"><Table head={['Case', 'Champion', 'Challenger', 'Why']}>
        {b.examples.slice(0, 50).map((x: any) => (
          <tr key={x.case}><Td>{x.case}</Td><Td mono>{x.champion.outcome} {money(x.champion.line)}</Td><Td mono>{x.challenger.outcome} {money(x.challenger.line)}</Td>
            <Td className="!whitespace-normal py-2 break-words text-[13px]">{whyOf(x)}</Td></tr>
        ))}
      </Table></div>}
    </div>
  );
}

/** How far the challenger is from the champion, with the range that holds it in 95 of 100 cases. */
const Apart = ({ gap }: { gap: Gap | null }) => (gap ? <>{points(gap.by)} pts<div className="text-[12px] leading-4 text-[#6f6f6f]">95% range {points(gap.low)} to {points(gap.high)}</div></> : null);
function Results({ r, outcomes }: { r: any; outcomes?: any[] }) {
  const by = (arm: string) => ({ ...(r.arms.find((a: any) => a.arm === arm) || {}), ...((outcomes || []).find((a: any) => a.arm === arm) || {}) });
  const c = by('champion'), x = by('challenger');
  const rows: [string, (a: any) => string, (Gap | null)?][] = [['Decisions', a => (a.decisions ?? 0).toLocaleString()], ['Share of calls', a => pc(a.share)],
    ['Approval rate', a => pc(a.approvalRate), gapOf({ hits: c.approved, n: c.decisions }, { hits: x.approved, n: x.decisions })], ['Average credit line (approved)', a => money(a.avgLine)],
    ...(outcomes ? [['Approved with a known outcome', (a: any) => (a.known ?? 0).toLocaleString()], ['Bad rate', (a: any) => pc(a.badRate), gapOf({ hits: c.bads, n: c.known }, { hits: x.bads, n: x.known })]] as [string, (a: any) => string, (Gap | null)?][] : []),
    ['Errors', a => String(a.errors ?? 0)]];
  const hours = Array.from(new Set(r.series.map((s: any) => s.at))) as string[];
  return (
    <div className="mt-4">
      <div className="text-[14px] text-[#525252] mb-2">{r.total.toLocaleString()} live decisions so far</div>
      <Table search={false} head={['', { label: 'Champion', right: true }, { label: 'Challenger', right: true }, { label: 'Difference', right: true }]}>
        {rows.map(([k, f, gap]) => <tr key={k}><Td>{k}</Td><Td className="text-right">{f(c)}</Td><Td className="text-right">{f(x)}</Td><Td className="text-right py-1.5"><Apart gap={gap ?? null} /></Td></tr>)}
      </Table>
      {hours.length > 0 && <div className="mt-3"><Table head={['Hour', ...['Champion decisions', 'Champion approval', 'Challenger decisions', 'Challenger approval', 'Challenger average line'].map(label => ({ label, right: true }))]}>
        {hours.slice(-24).map(h => { const c = r.series.find((s: any) => s.at === h && s.arm === 'champion') || {}; const x = r.series.find((s: any) => s.at === h && s.arm === 'challenger') || {};
          return <tr key={h}><Td>{fmtTime(h)}</Td>{[c.decisions ?? 0, pc(c.approvalRate), x.decisions ?? 0, pc(x.approvalRate), money(x.avgLine)].map((n, i) => <Td key={i} className="text-right">{n}</Td>)}</tr>; })}
      </Table></div>}
    </div>
  );
}
