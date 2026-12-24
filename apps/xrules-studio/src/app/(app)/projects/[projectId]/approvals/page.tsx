'use client';
// Approvals: the changes that wait for this person, all that wait, and what was decided. One request opens as a page: what is
// live beside what it becomes, line by line; why, the checks, the talk and the one text box on the right; the decision in the
// head, always in view. A decision opens the next request of the same list. Tab and request live in the address.
import { useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useParams, useRouter, useSearchParams } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, projectsApi, releasesApi, rulesApi } from '@/lib/api';
import { afterGoLive } from '@/lib/after-live';
import { waited } from '@/lib/work-order';
import { casesOf, alsoTaken, approveLabel, approvedWords, dueOf, isVersion, contractRows, limitEvidence, versionRows, withdrawnWords, nextAfter, notYet, rowsOf, sidesOf, tabAddress, tabOf, waitsFor, whenWords, type ReviewTab } from '@/lib/approvals';
import { usePerms, useCan } from '@/lib/perms';
import { inProduct, mayOn } from '@/lib/review-area';
import { useAuth } from '@/lib/store';
import { useTerms } from '@/lib/terms';
import { tenantOfPath } from '@/lib/tenant-path';
import { toastRemoved, toastChanged } from '@/lib/listRemove';
import { GroupedList, type GLColumn } from '@/components/ui/GroupedList';
import { Empty, PassCount, Status, WorkArea } from '@/components/ui/frame';
import { Btn, Notice, PageHead, Table, Td, fmtTime } from '@/components/pipeline/ui';
import { ReleaseChanges } from '../releases/MovePanel';
import { checked } from '../releases/Moves';
import { KeptLive } from '@/components/pipeline/KeptLive';
import { ChangedLines, changesInAll, type ChangedPart } from '@/components/review/ChangedLines';
import { changeOf, listedRows, productChange, rollbackList, type Content } from '@/components/review/changes';
import { useLive } from '@/components/review/useLive';
import { SimResult } from '@/components/topic/TopicSimulate';
import { triedWords } from '@/lib/limits';
import { AttachSim } from '@/components/simulation/AttachSim';

const TYPE: Record<string, string> = { rule: 'Rule', decision_flow: 'Decision flow', api_spec: 'REST API', release: 'Release', rollback: 'Roll back', topic: 'Product',
  param_change: 'Live setting', unit_release: 'Release', unit_activate: 'Put live', unit_rollback: 'Roll back', experiment: 'Champion / challenger', experiment_promote: 'Champion / challenger', model: 'Model', scorecard: 'Scorecard', library: 'Shared rule', fix_session: 'Fix session', split_change: 'Champion / challenger split', trigger: 'Trigger', operation: 'REST API',
  scorecard_version: 'Scorecard version', model_version: 'Model version', adaptive_snapshot: 'Model version', model_change: 'Model change', release_promote: 'Promotion', limit: 'Limit' };
const typeName = (t: string) => TYPE[t] || (t ? (t.replace(/_/g, ' ')[0].toUpperCase() + t.replace(/_/g, ' ').slice(1)) : '—');
const ST: Record<string, [any, string]> = { PENDING: ['attn', 'Waiting'], APPROVED: ['pass', 'Approved'], REJECTED: ['fail', 'Sent back'], WITHDRAWN: ['draft', 'Withdrawn'] };
const stateOf = (r: any): string => (r.status === 'PENDING' && r.signedOffAt ? 'Signed off' : ST[r.status]?.[1] || r.status);
/** Whether cases passed when it was sent; the count of now stands in the request itself. */
const evidenceOf = (r: any): string => { const c = casesOf(r); return c ? `${c.passed} of ${c.total} cases pass` : r.hasEvidence ? 'Attached' : ''; };
const StateOf = ({ r }: { r: any }) => <Status tone={ST[r.status]?.[0] || 'draft'}>{stateOf(r)}</Status>;

export default function ApprovalsPage() {
  const { projectId } = useParams<{ projectId: string }>();
  // the tab and the open request live in the address (?tab=History, ?review=<id>): menu links, reload and shared links open them
  const sp = useSearchParams(); const router = useRouter(); const qc = useQueryClient();
  const tab = tabOf(sp?.get('tab')); const openId = sp?.get('review') || null;
  const org = projectId === '_all';
  const me = useAuth(s => s.user); const mine = me?.email || me?.id;
  const { data: rows = [], isSuccess: listKnown } = useQuery({ queryKey: ['reviews', projectId], queryFn: () => api.get<any[]>(`/platform/reviews?project_id=${projectId}`), meta: { page: true } });
  // the server's own list of what this person may approve: the same feed as the bell and My work
  const { data: home, isFetched: feedKnown } = useQuery({ queryKey: ['home'], queryFn: () => api.get<any>('/platform/home'), retry: false });
  const approveIds = useMemo(() => (home?.toApprove ? new Set<string>((home.toApprove as any[]).map(r => r.id)) : null), [home]);
  const { data: projects = [] } = useQuery({ queryKey: ['projects'], queryFn: projectsApi.list, enabled: org });
  const pname = (id: string) => (projects as any[]).find(p => p.id === id)?.name || '';
  const can = useCan({ projectId });
  const forMe = (r: any) => waitsFor(r, mine, approveIds, can);
  const listOf = (t: ReviewTab) => rowsOf(rows as any[], t, forMe);
  const list = listOf(tab); const counts = { me: listOf('me').length, waiting: listOf('waiting').length };
  const known = listKnown && (tab !== 'me' || feedKnown);
  const open = openId ? (rows as any[]).find(x => x.id === openId) : null;

  // opening goes into the browser history, so Back returns to the list; the row that was open is marked and has the focus again
  const go = (id: string | null, how: 'push' | 'replace') => { const q = new URLSearchParams(sp?.toString() || ''); if (id) q.set('review', id); else q.delete('review'); router[how](`?${q}`, { scroll: false }); };
  const last = useRef<string | null>(null); if (openId) last.current = openId;
  const box = useRef<HTMLDivElement>(null); const wasOpen = useRef(false);
  useEffect(() => { if (open) { wasOpen.current = true; return; } if (!wasOpen.current) return; wasOpen.current = false; const h = setTimeout(() => box.current?.querySelector<HTMLElement>('tbody tr[aria-current="true"]')?.focus(), 60); return () => clearTimeout(h); }, [open]);

  // offered when the person approves in the area of at least one request; the server checks each one
  const bulk = tab !== 'decided' && list.some(r => mayOn(can, r, 'approve'));
  const approveSelected = async (ids: string[]) => {
    let ok = 0; const failed: string[] = [];
    // one that waits for another of them ("approve that one first") is asked for again once the others are through
    for (let todo = ids; todo.length;) {
      const later: [string, string][] = [];
      for (const id of todo) { try { const res = await api.post<any>(`/platform/reviews/${id}/approve`, {}); if (res?.publishError) failed.push(res.publishError); else ok++; } catch (e: any) { const why = e?.message || id; if (/approve (that one|those) first/.test(why)) later.push([id, why]); else failed.push(why); } }
      if (later.length === todo.length) { failed.push(...later.map(([, why]) => why)); break; } todo = later.map(([id]) => id);
    }
    afterGoLive(qc, org ? undefined : projectId);
    toastRemoved(`Approved ${ok} of ${ids.length}${failed.length ? ` · not approved: ${failed.slice(0, 2).join('; ')}` : ''}`);
  };
  if (open) return <div className="page-pad"><Review key={open.id} r={open} project={org ? pname(open.projectId) : ''} onClose={() => go(null, 'replace')} onDone={() => { const n = tab === 'decided' ? null : nextAfter(list, open.id); go(n?.id || null, 'replace'); }} /></div>;

  // Status is given up last: it says whether Validation has signed off, or what was decided
  const change: GLColumn<any> = { header: 'Change', minWidth: 240, value: r => r.title, cell: r => <span title={r.title} className="block py-1.5 whitespace-normal break-words font-semibold text-[#0f62fe]">{r.title}</span> };
  const shared: GLColumn<any>[] = [
    ...(org ? [{ header: 'Project', width: '140px', priority: 5, cell: (r: any) => <span title={r.project}>{r.project}</span> }] : []),
    { header: 'Type', width: '140px', priority: tab === 'decided' ? 5 : 4, value: r => typeName(r.targetType), cell: r => typeName(r.targetType) },
    { header: 'Requested by', minWidth: 190, priority: tab === 'decided' ? 6 : 2, cell: r => <span title={r.submittedBy}>{r.submittedBy}</span> },
  ];
  const columns: GLColumn<any>[] = tab === 'decided' ? [change,
    { header: 'Status', width: '130px', priority: 0, cell: r => <StateOf r={r} /> },
    { header: 'Decided by', width: '170px', priority: 1, value: r => r.reviewedBy, cell: r => <span title={r.reviewedBy || undefined}>{r.reviewedBy || '—'}</span> },
    { header: 'Decided on', width: '170px', priority: 2, type: 'date', value: r => r.decidedAt, cell: r => fmtTime(r.decidedAt) },
    { header: 'Reason', minWidth: 160, priority: 3, value: r => r.decisionNote, cell: r => <span title={r.decisionNote || undefined}>{r.decisionNote || '—'}</span> }, ...shared]
    : [change, ...shared,
      { header: 'Waiting', width: '120px', priority: 1, type: 'number', value: r => (Date.now() - +new Date(r.createdAt)) / 36e5, cell: r => waited(r.createdAt) },
      ...(list.some(r => r.hasEvidence !== undefined) ? [{ header: 'Evidence', width: '170px', priority: 3, value: (r: any) => evidenceOf(r) || 'None', cell: (r: any) => (evidenceOf(r) ? <span title="As it was when it was sent">{evidenceOf(r)}</span> : '—') }] : []),
      ...(list.some(r => r.due || r.dueAt) ? [{ header: 'Due', width: '130px', priority: 1, type: 'date' as const, value: (r: any) => r.due || r.dueAt, cell: (r: any) => { const d = dueOf(r); return !d ? '—' : <span title={fmtTime(r.due || r.dueAt)}>{d.late ? <span className="text-[#a2191f]">{d.words}</span> : d.words}</span>; } }] : []),
      { header: 'Status', width: '130px', priority: 0, cell: r => <StateOf r={r} /> },
      { header: 'When', width: '170px', priority: 7, type: 'date', value: r => r.createdAt, cell: r => fmtTime(r.createdAt) }];
  const setTab = (t: string) => router.replace(`?${tabAddress(sp?.toString() || '', t as ReviewTab)}`, { scroll: false });
  return (
    <div className="page-pad" ref={box}>
      <PageHead title="Approvals" tab={tab} onTab={setTab}
        tabs={[{ key: 'me', label: 'For me', count: listKnown && feedKnown ? counts.me : undefined }, { key: 'waiting', label: 'All waiting', count: listKnown ? counts.waiting : undefined }, { key: 'decided', label: 'Decided' }]} />
      {openId && listKnown && !open && <div className="mb-4"><Notice>This request is not in this list</Notice></div>}
      <GroupedList key={tab} listKey="approvals" defaultSort={tab === 'decided' ? { col: 'Decided on', dir: 'desc' } : { col: 'Waiting', dir: 'desc' }} groupDefault={org && tab !== 'decided' ? 'project' : 'none'} isLoading={!known} activeId={last.current}
        rows={list.map((r: any) => ({ ...r, name: r.title, project: org ? pname(r.projectId) : null, owner: r.submittedBy, updatedAt: r.createdAt, status: stateOf(r) }))}
        emptyText={tab === 'me' ? 'Nothing waits for you' : tab === 'waiting' ? 'No changes waiting' : 'No decisions yet'}
        emptyCta={tab === 'me' && counts.waiting ? <Btn kind="tertiary" onClick={() => setTab('waiting')}>Show all waiting ({counts.waiting})</Btn> : undefined}
        onRowClick={(r: any) => go(r.id, 'push')}
        bulkActions={bulk ? [{ label: 'Approve selected', onClick: (rs: any[]) => approveSelected(rs.map(r => r.id)) }] : []}
        columns={columns} />
    </div>
  );
}

/** Everything the request changes, as parts of one table. null: it keeps nothing that could be shown. */
function useParts(r: any, label: (p: string) => string): { parts: ChangedPart[] | null; ready: boolean } {
  const snap = r.snapshot || {}; const t = r.targetType; const isFlow = t === 'decision_flow';
  // an older request of a flow does not hold what was live; while it waits, what is live now is the same thing
  const asks = isFlow && !('live' in snap) && r.status === 'PENDING';
  const { live, ready } = useLive([{ id: r.targetId, kind: 'flow', stamp: r.id }], asks);
  const parts = useMemo<ChangedPart[] | null>(() => {
    const one = (change: ChangedPart['change'], o: Partial<ChangedPart> = {}): ChangedPart[] => [{ key: 'one', change, ...o }];
    if (t === 'rule' && snap.definition) {
      const pick = (x: any): Partial<Content> => (x && 'ruleVariables' in x ? { ruleVariables: x.ruleVariables, inputSchema: x.inputSchema, outputSchema: x.outputSchema } : {});
      return one(changeOf(snap.type, snap.live ? { definition: snap.live, ...pick(snap.liveExtras) } : 'live' in snap ? null : undefined, { definition: snap.definition, ...pick(snap) }, label), { lineHref: no => `/p/${r.projectId}/rules/${r.targetId}?line=${no}` });
    }
    if (isFlow && snap.graph) return one(changeOf('FLOW', 'live' in snap ? (snap.live ? { graph: snap.live } : null) : live?.[r.targetId]?.live, { graph: snap.graph }, label));
    if (t === 'api_spec' && snap.operations) return one(changeOf('API', 'live' in snap ? (snap.live ? { operations: snap.live } : null) : undefined, { operations: snap.operations }, label));
    if (t === 'topic') return productChange(snap)?.details ?? null;
    if (t === 'scorecard_version' && snap.definition) {
      const gives = contractRows(r); const points = one(changeOf(snap.type, snap.live ? { definition: snap.live } : null, { definition: snap.definition }, label));
      return gives.length ? [{ key: 'gives', title: 'What it gives', change: { state: 'compared', rows: listedRows(gives, label) } }, { ...points[0], title: 'Points and formulas' }] : points;
    }
    const figures = versionRows(r); if (figures) return one({ state: 'compared', rows: listedRows(figures, label) });
    if (t === 'split_change' && snap.lines) { const of = (x: any): Content => ({ definition: { lines: Object.entries(x || {}).map(([name, table]) => ({ name, table })) } }); return one(changeOf('FORMULA', of(snap.before), of(snap.lines), label)); }
    if (/^experiment/.test(t) && snap.changes) return Object.entries<any>(snap.changes).map(([id, c]) => ({ key: id, title: c?.name || 'Rule', href: `/p/${r.projectId}/rules/${id}`, change: changeOf(c?.type, c?.champion ? { definition: c.champion } : null, { definition: c?.challenger }, label) }));
    // releases, roll backs and live settings carry the list of what changed
    const ev = r.evidence || {}; const rows = (x: any) => (Array.isArray(x) && x.every(y => y && typeof y === 'object') ? x : null); // sentences are shown on their own (notYet)
    const listed = rows(ev.diff) || rows(ev.changes) || rows(snap.changes) || rollbackList(snap.changes);
    return listed ? one({ state: 'compared', rows: listedRows(listed, label) }) : null;
  }, [r, label, live]); // eslint-disable-line react-hooks/exhaustive-deps
  return { parts, ready };
}

const H2 = ({ children }: { children: React.ReactNode }) => <h2 className="m-0 mb-2 text-[16px] text-[#161616]">{children}</h2>;
const H3 = ({ children }: { children: React.ReactNode }) => <h3 className="m-0 mb-1 text-[14px] font-semibold text-[#161616]">{children}</h3>;
const Sentences = ({ of }: { of: string[] }) => <ul className="m-0 p-0 list-none bg-white border border-[#e0e0e0] text-[14px] text-[#161616]">{of.map((s, i) => <li key={i} className="px-4 py-2 border-b border-[#e0e0e0] last:border-b-0 break-words">{s}</li>)}</ul>;
const link = 'text-[#0f62fe] hover:underline';
const msg = (e: unknown) => String((e as any)?.message || e);

function Review({ r, project, onClose, onDone }: { r: any; project: string; onClose: () => void; onDone: () => void }) {
  const qc = useQueryClient();
  const perms = usePerms();
  const me = useAuth(s => s.user);
  const [note, setNote] = useState('');
  // undefined: as this person left it on the last request
  const [panelOpen, setPanelOpen] = useState<boolean | undefined>(undefined);
  const askReason = () => { setPanelOpen(true); requestAnimationFrame(() => document.getElementById('rv-note')?.focus()); };
  const { label } = useTerms(r.projectId);
  const snap = r.snapshot || {}; const pending = r.status === 'PENDING';
  const { parts, ready } = useParts(r, label);
  // the request opens at its top, with the focus on the way back
  const back = useRef<HTMLButtonElement>(null);
  useEffect(() => { back.current?.closest('main')?.scrollTo({ top: 0 }); back.current?.focus({ preventScroll: true }); }, []);

  const hasCases = r.targetType !== 'api_spec' && r.targetType !== 'release_promote' && r.targetType !== 'model_change' && r.targetType !== 'limit' && !isVersion(r.targetType);
  const { data: cases = [] } = useQuery({ queryKey: ['test-sheet', r.targetType, r.targetId], queryFn: () => api.get<any[]>(`/platform/tests/target/${r.targetType}/${r.targetId}`), enabled: hasCases });
  // the result shown must be for the change under review, not an older run. Opening starts no run that writes to or calls another system: the server
  // answers that it asks for a person (held, by what it runs), who has a button for it. The cases are judged on what goes live with the request
  const [fresh, setFresh] = useState(!hasCases || !pending); const [held, setHeld] = useState<Record<string, boolean>>({});
  const runCases = async (of: string, unasked: boolean) => { const x = await api.post<any>(`/platform/tests/target/${of}/run`, { ...(unasked && { unasked }), ...(pending && { request: r.id }) }); if (x?.asks) setHeld(h => ({ ...h, [of]: !!x.mayRun })); };
  useEffect(() => {
    if (fresh) return;
    runCases(`${r.targetType}/${r.targetId}`, true).catch(() => {}).finally(() => { qc.invalidateQueries({ queryKey: ['test-sheet', r.targetType, r.targetId] }); setFresh(true); });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const own = r.submittedBy === (me?.email || me?.id);
  const again = () => afterGoLive(qc, r.projectId);
  const decide = useMutation({ meta: { silent: true }, mutationFn: (ok: boolean) => api.post<any>(`/platform/reviews/${r.id}/${ok ? 'approve' : 'reject'}`, { note }),
    onSuccess: (res: any, ok: boolean) => {
      again(); if (res?.publishError) return;
      const tp = `/${tenantOfPath(window.location.pathname) || ''}`.replace(/\/$/, '');
      const href = r.targetType === 'rule' ? `${tp}/p/${r.projectId}/rules/${r.targetId}` : r.targetType === 'topic' ? `${tp}/p/${r.projectId}/topics/${r.targetId}` : r.targetType === 'decision_flow' ? `${tp}/p/${r.projectId}/flows/${r.targetId}` : `${tp}/p/${r.projectId}/approvals?review=${r.id}`;
      toastChanged(ok ? approvedWords(r, fmtTime, Date.now(), atOnce) : `Sent back ${r.title} to ${r.submittedBy}`, { href, label: 'Open' }); onDone();
    } });
  // testing mode (QA): a tenant admin may decide their own request; the audit trail marks it "self-approved in testing mode"
  const { data: testing } = useQuery({ queryKey: ['tenant-testing'], queryFn: () => api.get<any>('/tenant/testing').catch(() => null), staleTime: 60_000 });
  const selfOk = !!testing?.testingMode && !!perms.admin;
  // the area of the request decides who approves and who signs off: its rule or flow, and the product that holds it
  const can = useCan({ projectId: r.projectId });
  const isRule = ['rule', 'split_change'].includes(r.targetType); const isFlow = r.targetType === 'decision_flow';
  const { data: item0, isFetched: itemKnown } = useQuery<any>({ queryKey: isFlow ? ['flow', r.targetId] : ['rule', r.targetId], enabled: isRule || isFlow, retry: false, queryFn: () => isFlow ? api.get<any>(`/flows/${r.targetId}`) : rulesApi.get(r.targetId) });
  const topicId = r.targetType === 'topic' ? r.targetId : item0?.topicId;
  // the rule or the flow says which product it is in: an approver of scorecards decides without opening the product
  const { data: product0, isFetched: productKnown } = useQuery<any>({ queryKey: ['topic', topicId], enabled: r.targetType === 'topic', retry: false, queryFn: () => api.get<any>(`/platform/topics/${topicId}`) });
  const topic = r.targetType === 'topic' ? product0 : inProduct(item0);
  const item = { type: item0?.type, kind: item0?.kind, tags: item0?.tags, topicId, topic }; const known = (!(isRule || isFlow) || itemKnown) && (r.targetType !== 'topic' || productKnown);
  // does approving reach callers at once? In a product its journey says so; a rule or flow by itself answers with its last approved version
  const { data: way } = useQuery<any>({ queryKey: ['journey', topicId, 'approve'], enabled: pending && !!topicId, retry: false, queryFn: () => api.get<any>(`/platform/journey/${topicId}`) });
  const atOnce: boolean | undefined = topicId ? way?.served && way.served.by === 'approval' : (isFlow || r.targetType === 'rule') && item0 && !item0.library ? true : undefined;
  // the server's own reasons it would refuse (tests, sign-off, self-approval, changed since submit)
  const { data: gate, isError: gateFailed } = useQuery({ queryKey: ['review-gate', r.id, fresh], queryFn: () => api.get<any>(`/platform/reviews/${r.id}/gate`), enabled: pending && fresh, refetchInterval: q => (q.state.data?.tests?.running ? 2000 : false) });
  const blocks: string[] = gate?.blocks || [];
  // the server names the cases that fail where they ran on something else than the working copy (a draft of a colleague is no part of the request)
  const failing = !pending || (!gate && !gateFailed) ? [] : (cases as any[]).filter(c => (gate?.tests?.fails ? gate.tests.fails.includes(c.id) : c.lastStatus !== 'PASS'));
  // a step without cases of its own is tested by the cases of its product. Cases run once more when what they ran on changed after, or was not kept
  // of a decided request: the count it was approved on, since the cases may come out in another way by now
  const count = pending ? gate?.tests : r.evidence?.counted; const stands: { id: string } | undefined = count?.of; const old: number = gate?.tests?.old || 0;
  const runs = stands ? `topic/${stands.id}` : `${r.targetType}/${r.targetId}`; const allPass = !!count?.total && count.passed === count.total;
  const rerun = useMutation({ meta: { silent: true }, mutationFn: (unasked: boolean) => runCases(runs, unasked), onSettled: () => Promise.all([['review-gate', r.id], ['test-sheet', r.targetType, r.targetId]].map(queryKey => qc.invalidateQueries({ queryKey }))) });
  const due = old > 0 && !(runs in held) && rerun.isIdle; useEffect(() => { if (due) rerun.mutate(true); }, [due]); // eslint-disable-line react-hooks/exhaustive-deps
  const going = !!count?.running, went = useRef(false); useEffect(() => { if (went.current && !going) qc.invalidateQueries({ queryKey: ['test-sheet', r.targetType, r.targetId] }); went.current = going; }, [going]); // eslint-disable-line react-hooks/exhaustive-deps
  const running = due || rerun.isPending || going; const mayRun = pending && !!gate && !!held[runs] && !running && !allPass;
  const mayApprove = gate ? !blocks.some(b => /not an approver/.test(b)) : known && mayOn(can, r, 'approve', item);
  const canDecide = pending && (mayApprove || selfOk) && (!own || selfOk);
  // Validation signs off on the evidence; the approver approves after (separate steps, separate people)
  const withdraw = useMutation({ meta: { silent: true }, mutationFn: () => api.post<any>(`/platform/reviews/${r.id}/withdraw`, { note: note.trim() || undefined }),
    onSuccess: () => { toastRemoved(withdrawnWords(r)); again(); onClose(); } });
  // asked for only where a team signs off that area
  const wantsSignOff = pending && !r.signedOffAt && blocks.some(b => /signed off/i.test(b));
  const canSignOff = wantsSignOff && !own && known && mayOn(can, r, 'validate', item);
  const signOff = useMutation({ meta: { silent: true }, mutationFn: () => api.post<any>(`/platform/reviews/${r.id}/signoff`, { note }),
    onSuccess: () => { toastRemoved(`Signed off ${r.title} · now waiting on the approver`); again(); onDone(); } });
  // whose turn it is stands under Comment; here only what is wrong with the change itself, unless this person decides
  const wrong = (mayApprove || selfOk ? blocks : blocks.filter(b => !/not an approver|^you /.test(b))).filter(b => !running || !/were not run on this change yet$|have to be run once more|^they are running now$/.test(b));
  const mayWithdraw = pending && (own || perms.admin); const alone = !canDecide && !canSignOff;
  // the talk: anyone who can see the project; kept in the audit log
  const { data: talk = [] } = useQuery({ queryKey: ['review-comments', r.id], queryFn: () => api.get<any[]>(`/platform/reviews/${r.id}/comments`) });
  const say = useMutation({ meta: { silent: true }, mutationFn: () => api.post<any[]>(`/platform/reviews/${r.id}/comments`, { text: note }), onSuccess: (l: any) => { setNote(''); qc.setQueryData(['review-comments', r.id], l); } });

  const sim = r.evidence?.simulation; const evCases: any[] | null = Array.isArray(r.evidence?.cases) ? r.evidence.cases : Array.isArray(r.evidence?.topics) ? r.evidence.topics : null;
  // what the stage asked for and how it stood when the request was made, in the words the move has afterwards
  const passed = checked(r.evidence?.checks);
  const effect = r.evidence?.error || r.evidence?.cases?.error;
  const failed = (decide.data as any)?.publishError; const busy = decide.isPending || signOff.isPending || withdraw.isPending;
  const err = decide.error ? msg(decide.error) : failed ? `Approved, but it did not take effect: ${failed}` : signOff.error || withdraw.error ? msg(signOff.error || withdraw.error) : null;
  const product = r.targetType === 'topic' ? productChange(snap) : null;
  const counted = limitEvidence(r); const waitsStill = notYet(r); const taken = alsoTaken(r);
  // the page of the version itself: its trials, its history
  const versionHref = r.targetType === 'scorecard_version' && snap.ruleId ? `/p/${r.projectId}/scorecards?id=${snap.ruleId}` : r.targetType === 'model_change' && snap.after?.offers ? `/p/${r.projectId}/offers?id=${r.targetId}` : (isVersion(r.targetType) || r.targetType === 'model_change') && snap.modelId ? `/p/${r.projectId}/models/${snap.modelId}` : null;
  const total = product ? `${product.sentences.length} change${product.sentences.length === 1 ? '' : 's'}` : parts ? changesInAll(parts) : ''; const casesHref = r.targetType === 'rule' ? `/p/${r.projectId}/rules/${r.targetId}/tests` : r.targetType === 'topic' ? `/p/${r.projectId}/topics/${r.targetId}?step=cases` : isFlow ? `/p/${r.projectId}/flows/${r.targetId}` : null;
  const facts = [`Requested by ${r.submittedBy}`, fmtTime(r.createdAt), project, whenWords(r, fmtTime), snap.liveVersion && `live now v${snap.liveVersion}`].filter(Boolean).join(' · ');

  const panel = (
    <div className="text-[14px]">
      <div className="p-4 space-y-5">
        {!pending && <section><H3>{stateOf(r)}{r.reviewedBy ? ` by ${r.reviewedBy}` : ''}</H3><div className="text-[#525252]">{fmtTime(r.decidedAt)}</div>{r.decisionNote && <div className="mt-1 whitespace-pre-wrap break-words">{r.decisionNote}</div>}</section>}
        <section><H3>Why</H3>{r.note ? <div className="whitespace-pre-wrap break-words">{r.note}</div> : <div className="text-[#525252]">No reason was given</div>}</section>
        <section><H3>Checks</H3>
          <div className="space-y-2">
            {passed && <div data-testid="go-live-checks" className="break-words">{passed}<div className="text-[#525252]">{fmtTime(r.evidence.checks.at || r.createdAt)}</div></div>}
            {stands ? <>
              <div className="text-[#525252]">{running ? 'Running the test cases of the product on this change' : <PassCount pass={count.passed} total={count.total} suffix="test cases of the product pass" />}</div>
              {!running && count.passed < count.total && <div><Link href={`/p/${r.projectId}/topics/${stands.id}?step=cases`} className={link}>Open the test cases</Link></div>}
            </> : hasCases && (!cases.length && evCases?.some((c: any) => c.total != null)
              ? (() => { const t = evCases.reduce((k: number, c: any) => k + (c.total || 0), 0); const ok = evCases.reduce((k: number, c: any) => k + (c.passed ?? c.passedAfter ?? 0), 0); return <div><PassCount pass={ok} total={t} suffix="product cases pass" /></div>; })()
              : <div className="text-[#525252]">{!fresh || running || (pending && !gate && !gateFailed) ? 'Running test cases on this change' : count?.total ? <PassCount pass={count.passed} total={count.total} suffix="test cases pass" /> : !cases.length ? 'No test cases' : pending ? <PassCount pass={cases.length - failing.length} total={cases.length} suffix="test cases pass" /> : 'No test results were kept'}</div>)}
            {mayRun && <Btn kind="tertiary" className="!h-auto min-h-9 py-1.5 !whitespace-normal text-left" onClick={() => rerun.mutate(false)}>Run the test cases{stands ? ' of the product' : ''}, which write to or call another system</Btn>}
            {rerun.error && <div className="text-[#da1e28] break-words">They could not be run: {msg(rerun.error)}</div>}
            {fresh && !running && !allPass && !old && failing.length > 0 && <ul className="m-0 p-0 list-none">{failing.slice(0, 20).map(c => <li key={c.id} className="break-words">{casesHref ? <Link href={casesHref} className={link}>{c.name}</Link> : c.name}</li>)}{failing.length > 20 && <li className="text-[#525252]">and {failing.length - 20} more</li>}</ul>}
            {counted && <div>{triedWords(counted.of, counted.effect)}</div>}
            {(r.signedOffAt || wantsSignOff) && <div>{r.signedOffAt ? <><Status tone="pass">Signed off</Status><div className="text-[#525252] break-words">{r.signedOffBy} · {fmtTime(r.signedOffAt)}{r.signOffNote ? ` · ${r.signOffNote}` : ''}</div></> : <Status tone="attn">Not signed off by Validation yet</Status>}</div>}
            {r.targetType === 'rule' && <div><Link href={`/p/${r.projectId}/rules/${r.targetId}/tests?compare=live`} className={link}>Draft against Live, case by case</Link></div>}
            {versionHref && <div><Link href={versionHref} className={link}>Open the {r.targetType === 'scorecard_version' ? 'scorecard' : snap.after?.offers ? 'offer set' : 'model'}</Link></div>}
            {effect && <div className="text-[#da1e28] break-words">The effect on the cases could not be worked out: {String(effect)}</div>}
          </div></section>
        <AttachSim review={r} />
        <section><H3>Discussion{(talk as any[]).length ? ` · ${(talk as any[]).length}` : ''}</H3>
          {(talk as any[]).length ? <ul className="m-0 p-0 list-none space-y-2">{(talk as any[]).map(c => <li key={c.id}><div className="text-[13px] text-[#525252] break-words">{c.by} · {fmtTime(c.at)}</div><div className="whitespace-pre-wrap break-words">{c.text}</div></li>)}</ul> : <div className="text-[#525252]">No comments yet</div>}</section>
      </div>
      {/* the one text box stays at the foot of the panel, whatever stands above it */}
      <div className="sticky bottom-0 bg-white border-t border-[#e0e0e0] p-4">
        {pending && alone && gate && <div className="mb-2 text-[#525252]">{own ? 'You requested this change, so someone else approves it.' : 'Only approvers can decide.'}</div>}
        <label htmlFor="rv-note" className="block text-[14px] font-semibold text-[#161616] mb-1">{alone ? 'Comment' : 'Reason or comment'}</label>
        <textarea id="rv-note" rows={3} className="block w-full px-3 py-2 bg-[#f4f4f4] border-b border-[#8d8d8d] text-[14px] outline-none focus:outline focus:outline-2 focus:outline-[#0f62fe] focus:-outline-offset-2" value={note} onChange={e => setNote(e.target.value)} />
        <div className="mt-1 flex items-center gap-2"><button type="button" disabled={!note.trim() || say.isPending} onClick={() => say.mutate()} className="h-8 px-3 -ml-3 text-[14px] text-[#0f62fe] hover:bg-[#e8e8e8] disabled:opacity-40">Comment</button>
          {say.error && <span className="text-[13px] text-[#da1e28]">{msg(say.error)}</span>}</div>
      </div>
    </div>
  );
  return (
    <>
      <PageHead title={<span title={r.title} className={r.title?.length > 70 ? 'line-clamp-2 text-[20px] leading-7' : undefined}>{r.title}</span>} status={<StateOf r={r} />}
        sub={<><button ref={back} type="button" className={link} onClick={onClose}>All approvals</button> · {facts}
          {pending && wrong.length > 0 && <div id="rv-blocks" data-testid="approve-blocked" className="mt-1 text-[#da1e28]">{`Cannot be approved yet: ${wrong.join(' · ')}`}</div>}</>}
        more={!alone && mayWithdraw ? [{ label: 'Withdraw', disabled: busy, onClick: () => withdraw.mutate() }] : undefined}
        actions={<>
          {alone && mayWithdraw && <Btn kind="ghost" disabled={busy} onClick={() => withdraw.mutate()}>Withdraw</Btn>}
          {canDecide && <Btn kind="tertiary" disabled={busy} title={note.trim() ? undefined : 'Write the reason first'} onClick={() => (note.trim() ? decide.mutate(false) : askReason())}>Send back</Btn>}
        </>}
        primary={canSignOff ? <Btn disabled={busy} onClick={() => signOff.mutate()}>Sign off</Btn>
          : canDecide ? <Btn disabled={busy || !gate || blocks.length > 0} aria-describedby={blocks.length ? 'rv-blocks' : undefined} title={blocks.length ? blocks.join(' · ') : undefined} onClick={() => decide.mutate(true)}>{approveLabel(r, fmtTime, Date.now(), atOnce)}</Btn> : undefined} />
      {err && <div className="mb-4" role="alert"><Notice kind="error">{err}</Notice></div>}
      <WorkArea width={320} asideTitle="Checks and discussion" closable="review" open={panelOpen} onOpenChange={setPanelOpen} asideFlush aside={panel}>
        <div className="space-y-8">
          <section><H2>What changes{total && <span className="text-[14px] text-[#525252]"> · {total}</span>}</H2>
            {!ready ? <div className="h-40 bg-white border border-[#e0e0e0]" aria-busy="true" />
              : r.targetType === 'release_promote' ? <PromotedRelease r={r} />
              : product ? <div className="space-y-4"><Sentences of={product.sentences} />
                {product.details.length > 0 && <ChangedLines parts={product.details} sides={sidesOf(r)} />}</div>
              : parts ? <ChangedLines parts={parts} sides={sidesOf(r)} />
              : <Empty boxed action={/rollback|^unit_|^release$/.test(r.targetType) && <Link href={`/p/${r.projectId}/releases`} className={link}>Open releases</Link>}>This request does not hold what it changes</Empty>}
          </section>
          <KeptLive items={snap.keptLive || r.evidence?.keptLive} />
          {taken.length > 0 && <section><H2>Also taken along</H2><Sentences of={taken} /></section>}
          {waitsStill.length > 0 && <section><H2>Changes callers do not get yet</H2><Sentences of={waitsStill} /></section>}
          {evCases && <ProductCases cases={evCases} sides={sidesOf(r)} />}
          {r.targetType === 'rule' && <Impact r={r} />}
          {sim && <section><H2>Tried on real data · {fmtTime(sim.at)}{sim.dataset ? ` · ${sim.dataset}` : ''}</H2><SimResult r={sim} label={label} /></section>}
        </div>
      </WorkArea>
    </>
  );
}

/** A release that asks to go to a stage: what changes there against the release that runs in it. */
function PromotedRelease({ r }: { r: any }) {
  const { data: rels } = useQuery({ queryKey: ['releases', r.projectId], queryFn: () => releasesApi.list(r.projectId) });
  const by = (id?: string | null) => (rels as any[] | undefined)?.find(x => x.id === id); const to = by(r.targetId); const s = r.snapshot || {}; const t = r.evidence?.tests;
  return <div className="bg-white border border-[#e0e0e0] p-4 text-[14px] space-y-4">
    <div>{s.release || 'The release'} goes to {s.stage || 'the next stage'}{s.fromName ? ` in place of ${s.fromName}` : ''}.{t && !r.evidence.checks && <span className="text-[#525252]"> {t.passed} of {t.total} test cases passed when it was asked.</span>}</div>
    {to ? <ReleaseChanges title={`What changes in ${s.stage || 'the stage'}`} from={by(s.from)} to={to} none="The first release there" /> : rels ? <div className="text-[#525252]">The release cannot be found any more</div> : <div className="h-8 bg-[#f4f4f4]" aria-busy="true" />}
  </div>;
}

/** Who else the change reaches: the cases of every product decision that runs this rule (its own topic, and the topics
 *  that take the same library item), and what in its own topic is not part of the change. */
function Impact({ r }: { r: any }) {
  const [others, setOthers] = useState(false);
  const { data: rule } = useQuery({ queryKey: ['rule', r.targetId], queryFn: () => rulesApi.get(r.targetId) });
  const { data: topics = [] } = useQuery({ queryKey: ['topics', r.projectId], queryFn: () => api.get<any[]>(`/platform/topics?project_id=${r.projectId}`) });
  const itemId = rule?.library ? rule.id : rule?.libraryRef?.itemId;
  const { data: full = [] } = useQuery({ queryKey: ['impact-topics', r.projectId, (topics as any[]).map(t => t.id).join()], enabled: !!rule && (topics as any[]).length > 0,
    queryFn: () => Promise.all((topics as any[]).map(t => api.get<any>(`/platform/topics/${t.id}`).catch(() => null))) });
  if (!rule) return null;
  const reach = (full as any[]).filter(Boolean).filter(t => (t.decisions || []).some((d: any) => d.id === rule.id || (itemId && (d.libraryRef?.itemId === itemId || d.id === itemId))));
  const own = (full as any[]).find(t => t?.id === rule.topicId);
  const notChanged = (own?.decisions || []).filter((d: any) => d.id !== rule.id);
  const sum = (t: any) => (topics as any[]).find(x => x.id === t.id)?.tests || { pass: 0, total: 0 };
  return (
    <>
      <section><H2>Cases per product</H2>
        <div className="bg-white border border-[#e0e0e0]">
          {reach.map(t => { const s = sum(t); const sim = t.lastSimulation; return (
            <div key={t.id} className="flex flex-wrap items-center gap-x-6 px-4 min-h-10 py-2 border-b border-[#e0e0e0] last:border-b-0 text-[14px]">
              <span className="flex-1 min-w-[200px]">{t.product || 'No product'} <span className="text-[#6f6f6f]">· {t.name}</span></span>
              <span className="tabular-nums"><PassCount pass={s.pass} total={s.total} suffix="cases pass" /></span>
              <span className="text-[13px] text-[#525252] w-[200px]">{sim?.at ? `Tried on real data · ${fmtTime(sim.at)}` : 'Not tried on real data'}</span>
            </div>); })}
          {!reach.length && <Empty>No product runs this rule</Empty>}
        </div></section>
      {own && notChanged.length > 0 && <section>
        <button type="button" aria-expanded={others} className="h-10 text-[14px] text-[#0f62fe] hover:underline" onClick={() => setOthers(o => !o)}>{others ? 'Hide' : 'Show'} what is not part of this change in {own.name} ({notChanged.length})</button>
        {others && <ul className="m-0 p-0 list-none grid sm:grid-cols-2 gap-x-6 text-[14px] text-[#161616]">{notChanged.map((d: any) => <li key={d.id} className="py-1 border-b border-[#e0e0e0]">{d.name}</li>)}</ul>}</section>}
    </>
  );
}

const showVal = (v: any) => (v === undefined || v === null || v === '' ? '—' : typeof v === 'object' ? JSON.stringify(v) : String(v));
/** The cases of each product in a release or a live setting: how many pass, and each result that changes, old beside new. */
function ProductCases({ cases, sides }: { cases: any[]; sides: [string, string] }) {
  const cell = '!whitespace-normal break-words py-2';
  if (!cases.length) return <section><H2>Product cases</H2><Empty boxed>No product cases</Empty></section>;
  return (
    <section><H2>Product cases</H2>
      <div className="space-y-6">
        {cases.map((c: any, i: number) => { const changed: any[] = c.changed || []; return (
          <div key={i}>
            <div className="mb-2 text-[14px] break-words"><span className="font-semibold">{c.topic || c.product || c.name}</span>{c.total != null && <span className="text-[#525252]"> · {c.passed ?? c.passedAfter} of {c.total} pass{c.passedBefore != null ? ` (before ${c.passedBefore})` : ''} · {changed.length || 'no'} changed result{changed.length === 1 ? '' : 's'}</span>}</div>
            {changed.length > 0 && <Table head={['Case', { label: sides[0], width: '30%' }, { label: sides[1], width: '30%' }]}>
              {changed.map((x: any, j: number) => <tr key={j}><Td className={cell}>{x.name}</Td><Td className={cell}>{showVal(x.was ?? x.resultBefore)}</Td><Td className={cell}>{showVal(x.result ?? x.resultAfter)}</Td></tr>)}
            </Table>}
          </div>); })}
      </div>
    </section>
  );
}
