'use client';
// The Approval step: what is sent, line by line against live (the same table the approver reads), whether the cases pass, why,
// and what still stops it. Sending is always the whole product; the button stays in view under the page head. Once it is sent
// the same lines stay, and the button leads whoever decides to the request. What it reaches and what did not change are folded
// under the lines, past requests under those.
import { useMemo, useState } from 'react';
import Link from 'next/link';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { useTerms } from '@/lib/terms';
import { kindName } from '@/lib/kinds';
import { unseen } from '@/lib/rule-lines';
import { moreHidden } from '@/lib/pick';
import { toastChanged } from '@/lib/listRemove';
import { Empty, PassCount, Status, WorkArea } from '@/components/ui/frame';
import { Btn, Notice, fmtTime } from '@/components/pipeline/ui';
import { ChangedLines, changesInAll, type ChangedPart } from '@/components/review/ChangedLines';
import { changeOf, type Content } from '@/components/review/changes';
import { useLive } from '@/components/review/useLive';
import { Chip } from '@/components/links/Links';
import { waitsOnKey, type WaitsOn } from '@/components/PendingLock';
import { useCan } from '@/lib/perms';
import type { Journey } from './TopicJourney';

const ST: Record<string, [any, string]> = { PENDING: ['attn', 'In review'], APPROVED: ['pass', 'Approved'], REJECTED: ['fail', 'Sent back'], WITHDRAWN: ['draft', 'Withdrawn'] };
const H3 = ({ children }: { children: React.ReactNode }) => <h3 className="m-0 mb-1 text-[14px] font-semibold text-[#161616]">{children}</h3>;
const link = 'text-[#0f62fe] hover:underline';
// what was typed is still there after a look at the cases
const kept = (id: string) => `xrules:why:${id}`;
const readWhy = (id: string) => { try { return sessionStorage.getItem(kept(id)) || ''; } catch { return ''; } };
const keepWhy = (id: string, v: string) => { try { if (v) sessionStorage.setItem(kept(id), v); else sessionStorage.removeItem(kept(id)); } catch {} };

export function TopicRipple({ projectId, topic, onCases, onGoLive, journey }: { projectId: string; topic: any; onCases?: () => void; onGoLive?: () => void; journey?: Journey }) {
  const maySubmit = useCan({ projectId })('products', 'submit', { product: topic.product, topicId: topic.id });
  const qc = useQueryClient(); const { label } = useTerms(projectId);
  const ds: any[] = topic.decisions || [];
  const changed = ds.filter(d => d.status !== 'published' && d.reviewState !== 'PENDING');
  const waiting = ds.filter(d => d.reviewState === 'PENDING');
  const kindOf = (d: any): 'flow' | 'rule' => (d.kind === 'flow' ? 'flow' : 'rule'); const hrefOf = (d: any) => `/p/${projectId}/${d.kind === 'flow' ? 'flows' : 'rules'}/${d.id}`;
  const asked = topic.approval?.review; const stamp = [topic.updatedAt, asked?.id, ...(topic.approval?.changes || []), ...ds.map(d => `${d.id}${d.updatedAt}${d.reviewState}`)].join();

  const { data: ready } = useQuery({ queryKey: ['topic-ready', topic.id, stamp], queryFn: () => api.get<any>(`/platform/topics/${topic.id}/readiness`) });
  // the product itself (its steps, settings, reasons and lists) waits for approval as one item; changed after it was asked for, it is sent again
  const itself: boolean = ready?.product ? !!ready.product.changed : !!topic.approval?.changed && !asked;
  // something is left to send; else what was sent is shown for as long as it waits
  const sending = changed.length > 0 || itself; const subject = sending ? changed : waiting;
  const ownChanges: string[] = itself || (!sending && asked) ? ready?.product?.changes || topic.approval?.changes || [] : [];
  // a changed rule this team may not view is named, its lines are not
  const seen = subject.filter(d => !unseen(d)); const notSeen = subject.filter(unseen);
  const { live, ready: liveKnown } = useLive(seen.map(d => ({ id: d.id, kind: kindOf(d), stamp: String(d.updatedAt) })));
  const parts = useMemo<ChangedPart[]>(() => seen.map(d => { const l = live?.[d.id]; const now: Content = l?.now || (d.kind === 'flow' ? { graph: d.graph || {} } : { definition: d.definition });
    return { key: d.id, title: d.name, href: hrefOf(d), change: changeOf(d.type, l?.live, now, label), ...(d.kind !== 'flow' && { lineHref: (no: string) => `${hrefOf(d)}?line=${no}` }) }; }), [stamp, live, label, sending]); // eslint-disable-line react-hooks/exhaustive-deps
  const { data: links } = useQuery({ queryKey: ['ripple', topic.id, ds.map(d => d.id + d.updatedAt).join()],
    queryFn: async () => Object.fromEntries(await Promise.all(ds.map(async d => [d.id, await api.get<any>(`/platform/links/${kindOf(d)}/${d.id}`).catch(() => null)] as const))) as Record<string, any> });
  // a system can call the product by its id, without a published API: only its calls tell
  const { data: traffic } = useQuery({ queryKey: ['traffic', projectId, 168], queryFn: () => api.get<any>(`/platform/monitor/traffic?project_id=${projectId}&hours=168`).catch(() => null) });
  const direct: number = (traffic?.direct || []).find((x: any) => x.id === topic.id)?.calls || 0;
  const { data: reviews = [] } = useQuery({ queryKey: ['reviews', projectId], queryFn: () => api.get<any[]>(`/platform/reviews?project_id=${projectId}`) });
  const mine = (reviews as any[]).filter(r => ds.some(d => d.id === r.targetId) || (r.targetType === 'topic' && r.targetId === topic.id)); const open = mine.filter(r => r.status === 'PENDING'); const past = mine.filter(r => r.status !== 'PENDING');

  // the last answer was no: what has to change before it is sent again is the first thing to read
  const last = sending ? past.reduce<any>((a, r) => (!a || String(r.createdAt) > String(a.createdAt) ? r : a), null) : null; const sentBack = last?.status === 'REJECTED' ? last : null;
  // who decides now, and in which request
  const { data: waits } = useQuery({ queryKey: waitsOnKey('topic', topic.id), queryFn: () => api.get<WaitsOn>(`/platform/waiting/topic/${topic.id}`), enabled: !!asked });
  const toDecide = sending ? undefined : asked ? (waits && !waits.changed && waits.waitingOn === 'you' ? waits.id : undefined) : journey?.steps.approval.waitingOn === 'you' ? open[0]?.id : undefined;
  const ids = new Set(subject.map(d => d.id));
  // words the changed boxes work out (results, calculation lines): a box reading one of them changes too
  const madeWords = new Set<string>(subject.flatMap(d => [...(d.definition?.outputs || []).map((x: any) => x?.name), ...(d.type === 'FORMULA' ? (d.definition?.lines || []).map((x: any) => x?.name) : [])]).filter(Boolean));
  const affected = ds.filter(d => !ids.has(d.id) && (links?.[d.id]?.uses || []).some((u: any) => ids.has(u.id) || (u.kind === 'word' && madeWords.has(u.id))));
  const reach = new Map<string, any>();
  [...subject, ...affected].forEach(d => (links?.[d.id]?.usedBy || []).forEach((u: any) => { if (!ds.some(x => x.id === u.id)) reach.set(u.id, u); }));
  const reachHidden = [...subject, ...affected].reduce((n, d) => n + (links?.[d.id]?.usedByHidden || 0), 0);
  const untouched = ds.filter(d => !ids.has(d.id) && !affected.includes(d));
  const tests = ready?.tests || { total: 0, pass: 0 };
  const sim = topic.lastSimulation;
  const item = (d: any) => ({ kind: d.kind === 'flow' ? 'strategy' : d.question === 'amount' ? 'amount' : 'qualify', id: d.id, name: d.name, href: unseen(d) ? undefined : hrefOf(d) });

  const [why, setWhyState] = useState(() => readWhy(topic.id)); const setWhy = (v: string) => { setWhyState(v); keepWhy(topic.id, v); };
  // what was sent stays sent until the product says something new, so a second press cannot send it again
  const [sent, setSent] = useState('');
  // the server decides whether it can be submitted: steps present and not empty, product cases exist and pass
  const blocks: string[] = ready?.blocks || [];
  const send = useMutation({ meta: { silent: true }, mutationFn: () => api.post<any>(`/platform/topics/${topic.id}/submit`, why.trim() ? { note: why.trim() } : {}),
    onSuccess: (r: any) => { setSent(stamp); setWhy('');
      toastChanged(`Sent ${topic.name} for approval`, r?.reviews?.[0] ? { href: `/p/${projectId}/approvals?review=${r.reviews[0]}`, label: 'Open' } : undefined);
      qc.invalidateQueries({ queryKey: ['topic', topic.id] }); qc.invalidateQueries({ queryKey: ['reviews'] }); qc.invalidateQueries({ queryKey: ['topic-ready', topic.id] }); qc.invalidateQueries({ queryKey: ['journey'] }); qc.invalidateQueries({ queryKey: ['home'] }); } });

  const requests = (rs: any[]) => (
    <div className="bg-white border border-[#e0e0e0]">
      {rs.map(r => (
        <Link key={r.id} href={`/p/${projectId}/approvals?review=${r.id}`} className="flex flex-wrap items-center gap-x-4 px-4 min-h-10 py-2 border-b border-[#e0e0e0] last:border-b-0 text-[14px] hover:bg-[#e8e8e8] hover:no-underline">
          <span className="flex-1 min-w-[200px] text-[#0f62fe]">{r.title}</span>
          <span className="text-[#525252]">{r.submittedBy}</span>
          <span className="w-[100px]"><Status tone={ST[r.status]?.[0] || 'draft'}>{ST[r.status]?.[1] || r.status}</Status></span>
          <span className="text-[#525252] w-[160px]">{fmtTime(r.createdAt)}</span>
        </Link>))}
    </div>
  );
  const history = past.length ? requests(past) : undefined; const historyLabel = `Past requests (${past.length})`;
  const waitN = waiting.length + (asked ? 1 : 0);
  const waitingBlock = waitN > 0 && <section><h2 className="m-0 mb-2 text-[16px] text-[#161616]">{/* a product that waits says so, and who has to act, under the tabs */}{asked ? 'Requests' : 'Waiting for approval'} · {waitN}{!asked && journey?.steps.approval.waitingOn && <span className="text-[14px] text-[#525252]"> · waiting on {journey.steps.approval.waitingOn}</span>}</h2>
    {open.length ? requests(open) : <div className="bg-white border border-[#e0e0e0] px-4 py-3 text-[14px]">{[...(asked ? ['The product itself'] : []), ...waiting.map(d => d.name)].join(', ')}</div>}</section>;

  if (!sending && !waitN) return (
    <WorkArea history={history} historyLabel={historyLabel}>
      <Empty boxed action={ds.length > 0 && onGoLive && <Btn kind="tertiary" onClick={onGoLive}>Open Go live</Btn>}>{!ds.length ? 'Nothing to approve: this product has no rules yet'
        : `Everything in this product is approved${journey?.state.key === 'live' ? ' and live' : ''}`}</Empty>
    </WorkArea>
  );

  const flowsN = subject.filter(d => d.kind === 'flow').length; const rulesN = subject.length - flowsN;
  const sends = [rulesN && `${rulesN} changed rule${rulesN === 1 ? '' : 's'}`, flowsN && `${flowsN} changed flow${flowsN === 1 ? '' : 's'}`,
    (itself || (!sending && asked)) && `${ownChanges.length || ''} change${ownChanges.length === 1 ? '' : 's'} of the product itself`.trim()].filter(Boolean).join(' and ');
  const total = changesInAll(parts); const casesBlock = blocks.some(b => /case/.test(b));
  const side = (
    <div className="space-y-5 text-[14px]">
      <div><label htmlFor="ap-why" className="block mb-1 font-semibold text-[#161616]">Why</label>
        {maySubmit ? <textarea id="ap-why" rows={4} value={why} onChange={e => setWhy(e.target.value)} className="block w-full px-3 py-2 bg-[#f4f4f4] border-b border-[#8d8d8d] text-[14px] outline-none focus:outline focus:outline-2 focus:outline-[#0f62fe] focus:-outline-offset-2" />
          : <div className="text-[#525252]">Written by the person who sends it</div>}</div>
      <section><H3>Who decides</H3><div>{journey?.approvers ? journey.approvers[0].toUpperCase() + journey.approvers.slice(1) : '—'}</div></section>
      {sim && <section><H3>Last simulation</H3>
          <div className="text-[#525252]">Tried{sim.dataset ? ` on ${sim.dataset}` : ''}{sim.at ? ` · ${fmtTime(sim.at)}` : ''}{sim.draft?.picked != null ? ` · ${sim.draft.picked} picked` : ''}{sim.draft?.dropped != null ? ` · ${sim.draft.dropped} not` : ''}</div></section>}
    </div>
  );
  return (
    <>
      {/* under the page head: what is sent, whether the cases pass, what still stops it and the one button, in view beside every line */}
      <div className="sticky top-[var(--head-h,0px)] z-10 min-h-12 mb-2 py-1 flex flex-wrap items-center gap-x-4 gap-y-1 bg-[#fff]">
        <div className="flex-1 min-w-[200px] text-[14px] leading-5 text-[#525252]"><h2 className="m-0 text-[16px] leading-6 text-[#161616]">{sending ? 'What you send' : 'What was sent'}</h2>{sending && 'The whole product: '}{sends}{total && ` · lines: ${total}`}
          {ready && <div className="py-0.5">{tests.total ? <PassCount pass={tests.pass} total={tests.total} suffix="test cases pass" /> : 'No test cases yet'}{onCases && (casesBlock || (!sending && tests.total > 0)) && <button type="button" className={`ml-3 ${link}`} onClick={onCases}>Open cases</button>}</div>}
          {sending && blocks.length > 0 && <div id="ap-blocks" data-testid="submit-blocked" className="text-[#da1e28]">{`Cannot be sent yet: ${blocks.join(' · ')}`}</div>}
          {!blocks.length && ready?.left?.length > 0 && <div data-testid="left-out">Not sent, no step runs {ready.left.length === 1 ? 'it' : 'them'}: {ready.left.map((d: any) => d.name).join(', ')}</div>}
          {sending && !blocks.length && ready?.again && <div data-testid="runs-again">{`Sending runs ${ready.again.cases} test case${ready.again.cases === 1 ? '' : 's'} once more ${ready.again.without}: they write to or call another system`}</div>}</div>
        {sending && !maySubmit && journey && <span className="text-[14px] text-[#525252]">Waiting on <b className="font-semibold text-[#161616]">{journey.steps.approval.waitingOn}</b> to send it</span>}
        {toDecide && <Link href={`/p/${projectId}/approvals?review=${toDecide}`} data-kind="primary" className="h-9 rounded px-3.5 inline-flex items-center text-[13px] bg-[#0f62fe] text-white hover:bg-[#0353e9] hover:text-white hover:no-underline">Review and decide</Link>}
        {sending && maySubmit && <button type="button" data-kind="primary" className="h-9 rounded px-3.5 text-[13px] bg-[#0f62fe] text-white hover:bg-[#0353e9] disabled:opacity-40" disabled={send.isPending || sent === stamp || !ready?.canSubmit}
          aria-describedby={blocks.length ? 'ap-blocks' : undefined} title={blocks.length ? blocks.join(' · ') : undefined} onClick={() => send.mutate()}>{send.isPending ? 'Sending' : 'Send for approval'}</button>}
      </div>
      {send.error && <div className="mb-4" role="alert"><Notice kind="error">{String((send.error as any).message)}</Notice></div>}
      {sentBack && <div className="mb-4" data-testid="sent-back"><Notice kind="warning">Sent back{sentBack.reviewedBy ? ` by ${sentBack.reviewedBy}` : ''}{sentBack.decidedAt ? `, ${fmtTime(sentBack.decidedAt)}` : ''}{sentBack.decisionNote ? `: ${sentBack.decisionNote}` : ''} <Link href={`/p/${projectId}/approvals?review=${sentBack.id}`} className={`ml-2 ${link}`}>Open request</Link></Notice></div>}
      <WorkArea width={320} asideTitle="Before you send" closable="submit" aside={sending && side} history={history} historyLabel={historyLabel}>
        <div className="space-y-6" style={{ ['--bar-h' as any]: '48px' }}>
          {ownChanges.length > 0 && <OwnChanges changes={ownChanges} />}
          {notSeen.length > 0 && <div data-testid="changed-unseen" className="bg-white border border-[#e0e0e0] px-4 py-3 text-[14px]">Also changed, but your team cannot view the lines: {notSeen.map(d => d.name).join(', ')}</div>}
          {seen.length > 0 && (liveKnown ? <ChangedLines parts={parts} /> : <div className="h-40 bg-white border border-[#e0e0e0]" aria-busy="true" />)}
          {waitingBlock}
          {subject.length > 0 && <div className="text-[14px]">
            <Fold title={`What else changes with it (${affected.length})`} empty="Nothing else in this product uses it" count={affected.length}>
              {affected.map(d => <li key={d.id}><Chip item={item(d)} /> <span className="text-[#525252]">{kindName(d.type)}{d.reviewState === 'PENDING' ? ' · already waiting for approval' : ''}</span></li>)}</Fold>
            {direct > 0 && <div className="py-2 border-t border-[#e0e0e0]">Systems call this product directly: {direct.toLocaleString()} call{direct === 1 ? '' : 's'} in 7 days</div>}
            <Fold title={`What it reaches (${reach.size + reachHidden})`} empty="No API or flow uses it" count={reach.size + reachHidden}>
              {Array.from(reach.values()).map(u => <li key={u.id}><Chip item={u} /> <span className="text-[#525252]">{u.kind === 'api' ? `API${u.note ? ` · ${u.note}` : ''}` : 'Flow'}</span></li>)}{reachHidden > 0 && <li className="text-[#525252]">{moreHidden(reachHidden, reach.size)}</li>}</Fold>
            <Fold title={`Not changed (${untouched.length})`} empty="Everything else in this product is part of the change" count={untouched.length}>
              {untouched.map(d => <li key={d.id}><Chip item={item(d)} /></li>)}</Fold>
          </div>}
        </div>
      </WorkArea>
    </>
  );
}

/** What changed in the product's steps, settings, reasons and lists, one line each. */
function OwnChanges({ changes }: { changes: string[] }) {
  const [all, setAll] = useState(false); const shown = all ? changes : changes.slice(0, 20);
  return (
    <section><h3 className="m-0 mb-2 text-[14px] font-semibold text-[#161616]">The product itself</h3>
      <ul className="m-0 p-0 list-none bg-white border border-[#e0e0e0] text-[14px]">{shown.map((c, i) => <li key={i} className="px-4 py-2 border-b border-[#e0e0e0] last:border-b-0 break-words">{c}</li>)}
        {shown.length < changes.length && <li className="px-4"><button type="button" className={`h-10 ${link}`} onClick={() => setAll(true)}>Show all {changes.length}</button></li>}</ul></section>
  );
}

/** One line with its count; its list on demand. */
function Fold({ title, count, empty, children }: { title: string; count: number; empty: string; children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="border-t border-[#e0e0e0] last:border-b">
      {count ? <button type="button" aria-expanded={open} className={`h-10 w-full text-left ${link}`} onClick={() => setOpen(o => !o)}>{open ? 'Hide' : 'Show'}: {title}</button> : <div className="h-10 flex items-center text-[#525252]">{empty}</div>}
      {open && count > 0 && <ul className="m-0 mb-2 p-0 list-none space-y-1">{children}</ul>}
    </div>
  );
}
