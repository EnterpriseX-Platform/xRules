'use client';
import { useSearchParams, useRouter } from 'next/navigation';
import { GroupedList } from '@/components/ui/GroupedList';
import { toastRemoved, toastChanged } from '@/lib/listRemove';
import { tenantOfPath } from '@/lib/tenant-path';
import { BulkBar, SelectBox, useSelection, Status, PassCount } from '@/components/ui/frame';
import Link from 'next/link';
// Changes waiting to go live. A reviewer opens one, sees what changes as sentences (live vs draft)
// and the test result, then approves (which puts it live) or sends it back with a reason.
import { useEffect, useState } from 'react';
import { useParams } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { PageHead, Table, Td, Tabs, Notice, fmtTime } from '@/components/pipeline/ui';
import { usePerms, useCan } from '@/lib/perms';
import { mayOn } from '@/lib/review-area';
import { KeptLive } from '@/components/pipeline/KeptLive';
import { useAuth } from '@/lib/store';
import { useTerms } from '@/lib/terms';
import { tableSentences } from '@/components/review/sentences';
import { SimResult } from '@/components/topic/TopicSimulate';
import { rulesApi, projectsApi } from '@/lib/api';
import { AttachSim } from '@/components/simulation/AttachSim';

const TYPE: Record<string, string> = { rule: 'Rule', decision_flow: 'Decision flow', api_spec: 'REST API', release: 'Release', rollback: 'Roll back', topic: 'Topic',
  param_change: 'Live setting', unit_release: 'Release', unit_activate: 'Put live', unit_rollback: 'Roll back', experiment: 'Champion / challenger', experiment_promote: 'Champion / challenger', model: 'Model', scorecard: 'Scorecard', library: 'Shared rule', fix_session: 'Fix session', split_change: 'Champion / challenger split', trigger: 'Trigger', operation: 'REST API' };
const typeName = (t: string) => TYPE[t] || (t ? (t.replace(/_/g, ' ')[0].toUpperCase() + t.replace(/_/g, ' ').slice(1)) : '—');
const ST: Record<string, [any, string]> = { PENDING: ['blue', 'In review'], APPROVED: ['green', 'Approved'], REJECTED: ['red', 'Sent back'], WITHDRAWN: ['gray', 'Withdrawn'] };

export default function ApprovalsPage() {
  const { projectId } = useParams<{ projectId: string }>();
  // the tab and the open request live in the address (?tab=History, ?review=<id>): menu links, reload and shared links open them
  const sp2 = useSearchParams(); const router2 = useRouter();
  const go = (k: string, v: string | null) => { const q = new URLSearchParams(sp2?.toString() || ''); if (v) q.set(k, v); else q.delete(k); router2.replace(`?${q}`, { scroll: false }); };
  const tab = /^history$/i.test(sp2?.get('tab') || '') ? 'History' : 'In review';
  const setTab = (t: string) => go('tab', t === 'History' ? t : null);
  const openId = sp2?.get('review') || null;
  const setOpen = (r: any) => go('review', r?.id || null);
  const { data: rows = [], isFetched: fetched } = useQuery({ queryKey: ['reviews', projectId], queryFn: () => api.get<any[]>(`/platform/reviews?project_id=${projectId}`) });
  const org = projectId === '_all';
  const { data: projects = [] } = useQuery({ queryKey: ['projects'], queryFn: projectsApi.list, enabled: org });
  const pname = (id: string) => (projects as any[]).find(p => p.id === id)?.name || '';
  // one row per request: asking again for the same change replaces the older request in the list
  const seen = new Set<string>();
  const open = openId ? (rows as any[]).find(x => x.id === openId) : null;
  const list = (rows as any[]).filter(r => tab === 'In review' ? r.status === 'PENDING' : r.status !== 'PENDING')
    .filter(r => { const k = `${r.status === 'PENDING' ? 'p' : r.id}:${r.targetType}:${r.targetId}`; if (seen.has(k)) return false; seen.add(k); return true; });
  const qc = useQueryClient();
  const can = useCan({ projectId });
  const pick = useSelection<string>();
  // offered when the person approves in the area of at least one request; the server checks each one
  const bulk = tab === 'In review' && list.some(r => mayOn(can, r, 'approve'));
  const approveSelected = async (given?: string[]) => {
    const ids = given || Array.from(pick.sel); let ok = 0; const failed: string[] = [];
    for (const id of ids) { try { await api.post(`/platform/reviews/${id}/approve`, {}); ok++; } catch (e: any) { failed.push(e?.message || id); } }
    pick.clear(); qc.invalidateQueries({ queryKey: ['reviews'] });
    toastRemoved(`Approved ${ok} of ${ids.length}${failed.length ? ` · not approved: ${failed.slice(0, 2).join('; ')}` : ''}`);
  };
  // after a decision the next change waiting opens (Next item), until the inbox is empty
  const nextAfter = (id: string) => { const i = list.findIndex(x => x.id === id); return tab === 'In review' ? (list[i + 1] || list.find(x => x.id !== id) || null) : null; };
  if (open) return <div className="page-pad"><Review key={open.id} r={open} onClose={() => setOpen(null)} onDone={() => setOpen(nextAfter(open.id))} /></div>;
  return (
    <div className="page-pad">
      <PageHead title={org ? 'Approvals inbox' : 'Approvals'} />
      <Tabs tabs={['In review', 'History']} value={tab} onChange={setTab} />
      {openId && fetched && !open && <div className="mb-4"><Notice>This request is not in this list</Notice></div>}
      <GroupedList listKey="approvals" defaultSort={{ col: 'When', dir: 'asc' }} groupDefault={org ? 'project' : 'none'} isLoading={!fetched}
        rows={list.map((r: any) => ({ ...r, name: r.title, project: org ? pname(r.projectId) : null, owner: r.submittedBy, updatedAt: r.createdAt, status: r.status === 'PENDING' ? (r.signedOffAt ? 'Signed off' : 'Waiting') : ST[r.status]?.[1] || r.status }))}
        emptyText={tab === 'In review' ? 'No changes waiting' : 'No decisions yet'}
        onRowClick={(r: any) => setOpen(r)}
        bulkActions={bulk ? [{ label: 'Approve selected', onClick: (rs: any[]) => approveSelected(rs.map(r => r.id)) }] : []}
        columns={[
          { header: 'Change', cell: (r: any) => <span className="font-semibold text-[#0f62fe]">{r.title}</span> },
          ...(org ? [{ header: 'Project', cell: (r: any) => r.project }] : []),
          { header: 'Type', cell: (r: any) => typeName(r.targetType) },
          { header: 'Requested by', cell: (r: any) => <span title={r.submittedBy}>{r.submittedBy}</span> },
          { header: 'When', cell: (r: any) => fmtTime(r.createdAt), value: (r: any) => r.createdAt, type: 'date' },
          { header: 'Age', width: '90px', cell: (r: any) => { const h = Math.round((Date.now() - +new Date(r.createdAt)) / 36e5); return h < 24 ? `${h} h` : `${Math.round(h / 24)} d`; }, value: (r: any) => (Date.now() - +new Date(r.createdAt)) / 36e5, type: 'number' },
          { header: 'Status', cell: (r: any) => <Status tone={r.status === 'REJECTED' ? 'fail' : r.status === 'APPROVED' ? 'pass' : r.status === 'PENDING' ? 'attn' : 'draft'}>{r.status === 'PENDING' ? (r.signedOffAt ? 'Signed off · waiting approval' : 'Waiting') : ST[r.status]?.[1] || r.status}</Status> },
        ]} />
    </div>
  );
}

function Review({ r, onClose, onDone }: { r: any; onClose: () => void; onDone?: () => void }) {
  const qc = useQueryClient();
  const perms = usePerms();
  const me = useAuth(s => s.user);
  const [note, setNote] = useState('');
  const { label } = useTerms(r.projectId);
  const snap = r.snapshot || {};
  const isTable = r.targetType === 'rule' && String(snap.type || '').toUpperCase() === 'DECISION_TABLE';
  // from the snapshot frozen at submit, each line once
  const after = isTable ? Array.from(new Set(tableSentences(snap.definition, label))) : [];
  const before = isTable && snap.live ? Array.from(new Set(tableSentences(snap.live, label))) : [];
  const { data: cases = [] } = useQuery({ queryKey: ['test-sheet', r.targetType, r.targetId], queryFn: () => api.get<any[]>(`/platform/tests/target/${r.targetType}/${r.targetId}`), enabled: r.targetType !== 'api_spec' });
  // the result shown must be for the change under review, not an older run
  const [fresh, setFresh] = useState(r.targetType === 'api_spec' || r.status !== 'PENDING');
  useEffect(() => {
    if (fresh) return;
    api.post(`/platform/tests/target/${r.targetType}/${r.targetId}/run`, {}).catch(() => {}).finally(() => { qc.invalidateQueries({ queryKey: ['test-sheet', r.targetType, r.targetId] }); setFresh(true); });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const passed = (cases as any[]).filter(c => c.lastStatus === 'PASS').length;
  const own = r.submittedBy === (me?.email || me?.id);
  const decide = useMutation({ meta: { silent: true }, mutationFn: (ok: boolean) => api.post<any>(`/platform/reviews/${r.id}/${ok ? 'approve' : 'reject'}`, { note }),
    onSuccess: (res: any, ok: boolean) => {
      qc.invalidateQueries({ queryKey: ['reviews'] });
      const tp = `/${tenantOfPath(window.location.pathname) || ''}`.replace(/\/$/, '');
      const href = r.targetType === 'rule' ? `${tp}/p/${r.projectId}/rules/${r.targetId}` : r.targetType === 'topic' ? `${tp}/p/${r.projectId}/topics/${r.targetId}` : r.targetType === 'decision_flow' ? `${tp}/p/${r.projectId}/flows/${r.targetId}` : `${tp}/p/${r.projectId}/approvals`;
      if (!res?.publishError) toastChanged(ok ? `Approved ${r.title} · it is live now` : `Sent back ${r.title} to ${r.submittedBy}`, { href, label: 'Open' });
      if (!res?.publishError) (onDone || onClose)();
    } });
  const pending = r.status === 'PENDING';
  // testing mode (QA): a tenant admin may decide their own request; the audit trail marks it "self-approved in testing mode"
  const { data: testing } = useQuery({ queryKey: ['tenant-testing'], queryFn: () => api.get<any>('/tenant/testing').catch(() => null), staleTime: 60_000 });
  const selfOk = !!testing?.testingMode && !!perms.admin;
  // the area of the request decides who approves and who signs off: its rule or flow, and the product that holds it
  const can = useCan({ projectId: r.projectId });
  const isRule = ['rule', 'split_change'].includes(r.targetType); const isFlow = r.targetType === 'decision_flow';
  const { data: item0, isFetched: itemKnown } = useQuery<any>({ queryKey: isFlow ? ['flow', r.targetId] : ['rule', r.targetId], enabled: isRule || isFlow, retry: false, queryFn: () => isFlow ? api.get<any>(`/flows/${r.targetId}`) : rulesApi.get(r.targetId) });
  const topicId = r.targetType === 'topic' ? r.targetId : item0?.topicId;
  const { data: topic, isFetched: topicKnown } = useQuery<any>({ queryKey: ['topic', topicId], enabled: !!topicId, retry: false, queryFn: () => api.get<any>(`/platform/topics/${topicId}`) });
  const item = { type: item0?.type, kind: item0?.kind, tags: item0?.tags, topicId, topic }; const known = (!(isRule || isFlow) || itemKnown) && (!topicId || topicKnown);
  // the server's own reasons it would refuse (tests, sign-off, self-approval, changed since submit)
  const { data: gate } = useQuery({ queryKey: ['review-gate', r.id, fresh], queryFn: () => api.get<any>(`/platform/reviews/${r.id}/gate`), enabled: pending && fresh });
  const blocks: string[] = gate?.blocks || [];
  const mayApprove = gate ? !blocks.some(b => /not an approver/.test(b)) : known && mayOn(can, r, 'approve', item);
  const canDecide = pending && (mayApprove || selfOk) && (!own || selfOk);
  // Validation signs off on the evidence; the approver approves after (separate steps, separate people)
  const withdraw = useMutation({ meta: { silent: true }, mutationFn: () => api.post<any>(`/platform/reviews/${r.id}/withdraw`, { note }),
    onSuccess: () => { toastRemoved(`Withdrew ${r.title} · it is a draft again`); qc.invalidateQueries({ queryKey: ['reviews'] }); onClose(); } });
  // asked for only where a team signs off that area
  const wantsSignOff = pending && !r.signedOffAt && blocks.some(b => /signed off/i.test(b));
  const canSignOff = wantsSignOff && !own && known && mayOn(can, r, 'validate', item);
  const signOff = useMutation({ meta: { silent: true }, mutationFn: () => api.post<any>(`/platform/reviews/${r.id}/signoff`, { note }),
    onSuccess: () => { toastRemoved(`Signed off ${r.title} · now waiting on the approver`); qc.invalidateQueries({ queryKey: ['reviews'] }); (onDone || onClose)(); } });

  const removed = before.filter(t => !after.includes(t)); const added = after.filter(t => !before.includes(t));
  const same = after.length - added.length;
  const sim = r.evidence?.simulation;
  // releases, putting a release live and live settings carry what changed and the cases in their evidence
  const evDiff: any[] | null = Array.isArray(r.evidence?.diff) ? r.evidence.diff : Array.isArray(r.evidence?.changes) ? r.evidence.changes : null;
  const evCases: any[] | null = Array.isArray(r.evidence?.cases) ? r.evidence.cases : Array.isArray(r.evidence?.topics) ? r.evidence.topics : null;
  const btn = 'h-10 pl-4 pr-8 text-[14px] disabled:opacity-40';
  const err = decide.error ? String((decide.error as any).message) : (decide.data as any)?.publishError ? `Approved, but it could not go live: ${(decide.data as any).publishError}` : null;
  return (
    <div className="max-w-[1100px]">
      <div className="text-[13px] mb-1"><button className="text-[#0f62fe] hover:underline" onClick={onClose}>Approvals</button></div>
      <div className="flex flex-wrap items-start gap-4">
        <div className="flex-1 min-w-[260px]">
          <h1 className="text-[28px] leading-9 text-[#161616]">{r.title}</h1>
          <div className="text-[14px] text-[#525252] mt-1">Requested by {r.submittedBy} · {fmtTime(r.createdAt)}{pending ? ' · goes live on approval' : ''}{snap.liveVersion ? ` · live now v${snap.liveVersion}` : ''}</div>
        </div>
        {pending && (own || perms.admin) && <button type="button" className={`${btn} text-[#0f62fe] hover:bg-[#e8e8e8]`} disabled={withdraw.isPending} onClick={() => withdraw.mutate()}>Withdraw</button>}
        {canSignOff && <div className="flex gap-2">
          <button type="button" className={`${btn} bg-[#0f62fe] text-white hover:bg-[#0353e9]`} disabled={signOff.isPending} onClick={() => signOff.mutate()}>Sign off</button>
        </div>}
        {canDecide && <div className="flex gap-2">
          <button type="button" className={`${btn} border border-[#da1e28] text-[#da1e28] hover:bg-[#fff1f1]`} disabled={decide.isPending} onClick={() => decide.mutate(false)}>Send back</button>
          {!canSignOff && <button type="button" className={`${btn} bg-[#0f62fe] text-white hover:bg-[#0353e9]`} disabled={decide.isPending || !gate || blocks.length > 0} onClick={() => decide.mutate(true)}>Approve and go live</button>}
        </div>}
      </div>
      {pending && (mayApprove || selfOk) && blocks.length > 0 && <div data-testid="approve-blocked" className="mt-2 text-[14px] text-[#da1e28]">Cannot approve: {blocks.join(' · ')}</div>}
      {pending && (r.signedOffAt || wantsSignOff) && <div className="mt-2 text-[14px]">{r.signedOffAt ? <span className="st st-pass"><span aria-hidden className="st-mark" />Signed off by {r.signedOffBy}{r.signOffNote ? ` · ${r.signOffNote}` : ''}</span> : <span className="st st-attn"><span aria-hidden className="st-mark" />Not signed off by Validation yet</span>}</div>}
      {(err || signOff.error || withdraw.error) && <div className="mt-4"><Notice kind="error">{err || String(((signOff.error || withdraw.error) as any).message)}</Notice></div>}

      <div className="grid gap-8 mt-6 lg:grid-cols-[minmax(0,1fr)_300px]">
        <div className="min-w-0 space-y-6">
          {isTable ? (
            <div className="grid gap-px bg-[#e0e0e0] border border-[#e0e0e0] md:grid-cols-2">
              <div className="bg-white p-4"><div className="text-[14px] font-semibold text-[#161616] mb-2">{before.length ? 'Live now' : 'Not live yet'}</div>
                {removed.map((t, i) => <div key={i} className="text-[14px] leading-7 bg-[#fff1f1] text-[#a2191f] line-through px-1">{before.indexOf(t) + 1} · {t}</div>)}
                {!removed.length && <div className="text-[14px] text-[#6f6f6f]">Nothing removed or changed</div>}
              </div>
              <div className="bg-white p-4"><div className="text-[14px] font-semibold text-[#161616] mb-2">After approval</div>
                {added.map((t, i) => <div key={i} className="text-[14px] leading-7 bg-[#defbe6] text-[#044317] px-1">{r.targetType === 'rule' ? <Link href={`/p/${r.projectId}/rules/${r.targetId}?line=${after.indexOf(t) + 1}`} className="text-[#044317] underline">{after.indexOf(t) + 1}</Link> : after.indexOf(t) + 1} · {t}</div>)}
                {!added.length && <div className="text-[14px] text-[#6f6f6f]">No new lines</div>}
              </div>
              {same > 0 && <div className="bg-[#f4f4f4] px-4 py-2 text-[13px] text-[#525252] md:col-span-2">{same.toLocaleString()} line{same === 1 ? '' : 's'} unchanged, not shown</div>}
            </div>
          ) : (
            evDiff || evCases ? <EvidenceView diff={evDiff} cases={evCases} />
            : <div className="text-[14px] text-[#525252]">{r.targetType === 'api_spec' ? `${(snap.operations || []).length} operation${(snap.operations || []).length === 1 ? '' : 's'} in this change` : snap.graph ? `${(snap.graph.nodes || []).length} steps in this change` : `${(snap.definition?.lines || snap.definition?.rules || []).length} lines in this version`}</div>
          )}
          <KeptLive items={snap.keptLive || r.evidence?.keptLive} />
          {r.targetType === 'rule' && <Impact r={r} />}
          {sim && <div><div className="text-[14px] font-semibold text-[#161616] mb-2">Tried on real data · {fmtTime(sim.at)}{sim.dataset ? ` · ${sim.dataset}` : ''}</div><SimResult r={sim} label={label} /></div>}
        </div>
        <aside className="space-y-5 text-[14px] lg:border-l lg:border-[#e0e0e0] lg:pl-6">
          {r.targetType !== 'api_spec' && <div><div className="text-[14px] font-semibold text-[#161616] mb-2">Checked</div>
            {!cases.length && evCases?.some((c: any) => c.total != null) ? (() => { const t = evCases.reduce((n: number, c: any) => n + (c.total || 0), 0); const ok = evCases.reduce((n: number, c: any) => n + (c.passed ?? c.passedAfter ?? 0), 0); return <div className={ok === t ? 'text-[#198038]' : 'text-[#da1e28]'}>{ok} of {t} product cases pass</div>; })()
            : <div className="text-[#525252]">{!fresh ? 'Running test cases on this change' : !cases.length ? 'No test cases' : <PassCount pass={passed} total={cases.length} suffix="test cases pass" />}</div>}
            {fresh && passed < cases.length && <div className="mt-1 text-[13px] text-[#da1e28]">{(cases as any[]).filter(c => c.lastStatus !== 'PASS').map(c => c.name).join(', ')}</div>}</div>}
          {r.targetType === 'rule' && <div><div className="text-[14px] font-semibold text-[#161616] mb-2">Evidence</div>
            <Link href={`/p/${r.projectId}/rules/${r.targetId}/tests?compare=live`} className="text-[#0f62fe] hover:underline">Draft against Live, case by case</Link></div>}
          <AttachSim review={r} />
          <ReviewComments id={r.id} />
          {pending && (own && !selfOk ? <div className="text-[#525252]">You requested this change, so someone else approves it.</div>
            : !mayApprove && !selfOk && !canSignOff ? <div className="text-[#525252]">Only approvers can decide.</div>
            : <div><label htmlFor="rv-note" className="block text-[14px] font-semibold text-[#161616] mb-2">Reason, sent with your decision</label>
                <textarea id="rv-note" rows={4} className="w-full px-3 py-2 bg-[#f4f4f4] border-b border-[#8d8d8d] text-[14px] outline-none focus:outline focus:outline-2 focus:outline-[#0f62fe]" value={note} onChange={e => setNote(e.target.value)} /></div>)}
          {!pending && <div>{ST[r.status]?.[1]} by {r.reviewedBy || '—'}{r.decisionNote ? ` · ${r.decisionNote}` : ''}</div>}
        </aside>
      </div>
    </div>
  );
}

/** Who else the change reaches: the cases of every product decision that runs this rule (its own topic, and the topics
 *  that take the same library item), and what in its own topic is not part of the change. */
function Impact({ r }: { r: any }) {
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
  const H = ({ children }: { children: React.ReactNode }) => <div className="text-[14px] font-semibold text-[#161616] mb-2">{children}</div>;
  return (
    <div className="space-y-6">
      <div><H>Cases per product</H>
        <div className="bg-white border border-[#e0e0e0]">
          {reach.map(t => { const s = sum(t); const sim = t.lastSimulation; return (
            <div key={t.id} className="flex flex-wrap items-center gap-x-6 px-4 min-h-10 py-2 border-b border-[#e0e0e0] last:border-b-0 text-[14px]">
              <span className="flex-1 min-w-[200px]">{t.product || 'No product'} <span className="text-[#6f6f6f]">· {t.name}</span></span>
              <span className="tabular-nums"><PassCount pass={s.pass} total={s.total} suffix="cases pass" /></span>
              <span className="text-[13px] text-[#525252] w-[200px]">{sim?.at ? `Tried on real data · ${fmtTime(sim.at)}` : 'Not tried on real data'}</span>
            </div>); })}
          {!reach.length && <div className="px-4 py-3 text-[14px] text-[#6f6f6f]">No product decision runs this rule</div>}
        </div></div>
      {own && <div><H>Not changed in {own.name} · {notChanged.length}</H>
        {notChanged.length ? <ul className="m-0 p-0 list-none grid sm:grid-cols-2 gap-x-6 text-[14px] text-[#161616]">{notChanged.map((d: any) => <li key={d.id} className="py-1 border-b border-[#e0e0e0]">{d.name}</li>)}</ul> : <div className="text-[14px]">Nothing else in this decision</div>}</div>}
    </div>
  );
}

const showVal = (v: any) => (v === undefined || v === null || v === '' ? '—' : typeof v === 'object' ? JSON.stringify(v) : String(v));
/** What a release / live change holds: each change in words and every product's cases before and after. */
function EvidenceView({ diff, cases }: { diff: any[] | null; cases: any[] | null }) {
  const H = ({ children }: { children: React.ReactNode }) => <div className="text-[14px] font-semibold text-[#161616] mb-2">{children}</div>;
  return (
    <div className="space-y-5 text-[14px]">
      {diff && <div><H>What changes · {diff.length}</H>
        {!diff.length ? <div className="text-[#525252]">Nothing against what is live</div> : diff.map((d: any, i: number) => (
          <div key={i} className="py-1 border-b border-[#e0e0e0]">
            <div>{d.object ? `${d.object} ${d.name}${d.line ? `, line ${d.line}` : ''}: ${d.change}` : d.name ? `${d.name}${d.product ? ` · ${d.product}` : ''}: ${showVal(d.from)} → ${showVal(d.to)}` : showVal(d)}</div>
            {d.object && d.from !== undefined && <div className="text-[12px] text-[#525252] break-all">{showVal(d.from)} → {showVal(d.to)}</div>}
          </div>))}
      </div>}
      {cases && <div><H>Product cases</H>
        {!cases.length ? <div className="text-[#525252]">No product cases</div> : cases.map((c: any, i: number) => (
          <div key={i} className="mb-2">
            <div>{c.topic || c.product || c.name}{c.total != null ? `: ${c.passed ?? c.passedAfter} of ${c.total} pass${c.passedBefore != null ? ` (before ${c.passedBefore})` : ''} · ${(c.changed || []).length} changed result` : ''}</div>
            {(c.changed || []).slice(0, 20).map((x: any, j: number) => <div key={j} className="text-[12px] text-[#525252]">{x.name}: {showVal(x.was ?? x.resultBefore)} → {showVal(x.result ?? x.resultAfter)}</div>)}
          </div>))}
      </div>}
    </div>
  );
}

/** The approval's comment thread: anyone who can see the project; kept in the audit log. */
function ReviewComments({ id }: { id: string }) {
  const qc = useQueryClient();
  const { data: list = [] } = useQuery({ queryKey: ['review-comments', id], queryFn: () => api.get<any[]>(`/platform/reviews/${id}/comments`) });
  const [text, setText] = useState('');
  const post = useMutation({ meta: { silent: true }, mutationFn: () => api.post<any[]>(`/platform/reviews/${id}/comments`, { text }), onSuccess: (l: any) => { setText(''); qc.setQueryData(['review-comments', id], l); } });
  return (
    <div>
      <div className="text-[14px] font-semibold text-[#161616] mb-2">Comments{(list as any[]).length ? ` · ${(list as any[]).length}` : ''}</div>
      <div className="space-y-2 mb-2">{(list as any[]).map(c => <div key={c.id} className="text-[13px]"><span className="text-[#525252]">{c.by} · {fmtTime(c.at)}</span><div className="text-[14px] text-[#161616] whitespace-pre-wrap">{c.text}</div></div>)}</div>
      <textarea aria-label="Add a comment" rows={2} value={text} onChange={e => setText(e.target.value)} className="w-full px-3 py-2 bg-[#f4f4f4] border-b border-[#8d8d8d] text-[14px] outline-none focus:outline focus:outline-2 focus:outline-[#0f62fe]" />
      <button type="button" disabled={!text.trim() || post.isPending} onClick={() => post.mutate()} className="mt-1 h-8 px-3 text-[14px] text-[#0f62fe] hover:bg-[#e8e8e8] disabled:opacity-40">Comment</button>
    </div>
  );
}
